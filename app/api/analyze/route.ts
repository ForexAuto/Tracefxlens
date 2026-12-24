import { createCloudflareVisionStream, hasCloudflareCredentials } from '@/lib/cloudflare-ai';
import { createXkiroChatStream, hasXkiroApiKey, XKIRO_QWEN_MAX_MODEL } from '@/lib/xkiro';
import {
  createOpenAIResponseStream,
  hasOpenAIApiKey,
  OPENAI_SOL_MODEL,
  OPENAI_ASTRA_MODEL,
} from '@/lib/openai';
import {
  createGeminiFallbackStream,
  createGeminiHydrogenStream,
  GEMINI_HYDROGEN_MODEL,
  GEMINI_FALLBACK_MODEL,
  hasGeminiApiKey,
} from '@/lib/gemini';
import { NextRequest, NextResponse } from 'next/server';
import {
  type AnalysisMode,
  type AnalyzeStreamEvent,
  DEFAULT_TOP_DOWN_PAIR_ID,
  type KeyPriceLevel,
  type OhlcVerificationMode,
  resolveTopDownTimeframePair,
  type SignalType,
  type TradingSignalResponse,
  type VisionEnhancementPayload,
  type VisionVerificationMeta,
  type ZoneRole,
} from '@/lib/trading-data';
import {
  fetchHybridOhlcContext,
  fetchTopDownCrtOhlcContext,
} from '@/lib/live-ohlc';
import {
  buildMacroCorrelationContext,
  fetchMacroCorrelationFeed,
} from '@/lib/macro-correlation';
import {
  enforceTopDownCrtDominance,
  normalizeAndValidateOrderType,
  normalizeKeyLevelRole,
  normalizeSignalType,
  parseNumPrice,
  sanitizeCrtContext,
} from '@/lib/signal-sanitizer';

interface ModelCandidate {
  provider: 'openai' | 'gemini' | 'gemini-hydrogen' | 'cloudflare' | 'xkiro';
  model: string;
  label: string;
  firstChunkTimeoutMs: number;
  stallTimeoutMs: number;
}

function buildModelCandidates(selectedModel: 'FB' | 'GS' | 'GA' | 'HY' | 'GM' | 'QW' | 'XK'): ModelCandidate[] {
  if (selectedModel === 'XK') return hasXkiroApiKey() ? [{ provider: 'xkiro', model: XKIRO_QWEN_MAX_MODEL, label: 'Qwen3.8 Max (XK · xKiro)', firstChunkTimeoutMs: 360000, stallTimeoutMs: 360000 }] : [];
  if (selectedModel === 'GM' || selectedModel === 'QW') {
    const isGemma = selectedModel === 'GM';
    return hasCloudflareCredentials() ? [{
      provider: 'cloudflare',
      model: isGemma ? '@cf/google/gemma-4-26b-a4b-it' : '@cf/qwen/qwen3.8-27b',
      label: isGemma ? 'Gemma 4 26B A4B (GM · Cloudflare Workers AI)' : 'Qwen 3.8 27B (QW · Cloudflare Workers AI)',
      firstChunkTimeoutMs: 360000, stallTimeoutMs: 360000,
    }] : [];
  }
  // Resolve exactly one provider for this analysis. Provider failures are surfaced;
  // this function deliberately does not build a fallback chain.
  if (selectedModel === 'FB') {
    return hasGeminiApiKey() ? [{
      provider: 'gemini',
      model: GEMINI_FALLBACK_MODEL,
      label: 'Gemini 3.1 Flash Lite (FB · Google AI Studio)',
      firstChunkTimeoutMs: 360000,
      stallTimeoutMs: 360000,
    }] : [];
  }

  if (selectedModel === 'HY') {
    return hasGeminiApiKey() ? [{
      provider: 'gemini-hydrogen',
      model: GEMINI_HYDROGEN_MODEL,
      label: 'Gemini 4 Hydrogen (HY · Google AI Studio)',
      firstChunkTimeoutMs: 360000,
      stallTimeoutMs: 360000,
    }] : [];
  }

  if (selectedModel === 'GA' || selectedModel === 'GS') {
    const isAstra = selectedModel === 'GA';
    return hasOpenAIApiKey() ? [{
      provider: 'openai',
      model: isAstra ? OPENAI_ASTRA_MODEL : OPENAI_SOL_MODEL,
      label: isAstra ? 'GPT 6.3 Astra (GA · OpenAI)' : 'GPT 6.1 Sol (GS · OpenAI)',
      firstChunkTimeoutMs: 360000,
      stallTimeoutMs: 360000,
    }] : [];
  }
  return [];
}

function isRetryableModelError(err: unknown): boolean {
  const raw = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  const upper = raw.toUpperCase();
  // Treat malformed or interrupted provider streams as retryable only if an
  // additional candidate is deliberately configured. Current routing selects one.
  if (err instanceof SyntaxError && /JSON|POSITION|UNTERMINATED|UNEXPECTED TOKEN/i.test(raw)) {
    return true;
  }
  if (upper.includes('NOT CONFIGURED')) {
    return false;
  }
  return (
    upper.includes('MODEL_TIMEOUT') ||
    upper.includes('TRUNCATED') ||
    upper.includes('404') ||
    upper.includes('ABORT') ||
    upper.includes('TIMEOUT') ||
    upper.includes('UPSTREAM') ||
    upper.includes('408') ||
    upper.includes('503') ||
    upper.includes('429') ||
    upper.includes('500') ||
    upper.includes('502') ||
    upper.includes('504') ||
    upper.includes('UNAVAILABLE') ||
    upper.includes('HIGH DEMAND') ||
    upper.includes('OVERLOADED') ||
    upper.includes('RESOURCE_EXHAUSTED') ||
    upper.includes('QUOTA') ||
    upper.includes('INTERNAL') ||
    upper.includes('FETCH FAILED') ||
    upper.includes('ENDED EARLY') ||
    upper.includes('EMPTY STREAMING')
  );
}

/**
 * Unwraps nested JSON error payloads thrown by @google/genai into clean,
 * plain-English human sentences with zero raw JSON braces.
 */
function formatCleanErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  // Preserve the upstream provider's actual message and status. Only redact
  // credential-shaped strings in case an upstream error echoes request headers.
  return (raw.trim() || 'Provider returned an empty error message.')
    .replace(/Bearer\\s+[A-Za-z0-9._~+\\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/(sk-or-v1-|sk-)[A-Za-z0-9_-]{12,}/gi, '[REDACTED_API_KEY]');
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Extracts standalone JSON objects from an arbitrary line or chunk fragment.
 * Isolates balanced `{ ... }` blocks safely so markdown fences or trailing text
 * never prevent Step 1 approval or subsequent steps from parsing.
 */
function parseJsonObjectsFromChunk(input: string): Record<string, unknown>[] {
  const results: Record<string, unknown>[] = [];
  const cleaned = input
    .replace(/```json/gi, '')
    .replace(/```/g, '')
    .trim();

  if (!cleaned) return results;

  // Fast path: direct single-line JSON object
  if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
    try {
      const direct = JSON.parse(cleaned) as Record<string, unknown>;
      if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
        return [direct];
      }
    } catch {
      // Fall through to balanced brace scanner (e.g. multiple objects concatenated on one line)
    }
  }

  let depth = 0;
  let inString = false;
  let escape = false;
  let startIdx = -1;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];

    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{') {
      if (depth === 0) {
        startIdx = i;
      }
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && startIdx !== -1) {
          const slice = cleaned.slice(startIdx, i + 1);
          try {
            const parsed = JSON.parse(slice) as Record<string, unknown>;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              results.push(parsed);
            }
          } catch {
            // Ignore malformed fragment
          }
          startIdx = -1;
        }
      }
    }
  }

  return results;
}

/**
 * Stateful balanced-brace stream scanner that extracts complete `{ ... }` JSON objects
 * across BOTH single-line NDJSON and multi-line pretty-printed streams (including ```json fences),
 * returning any unfinished trailing `{ ...` fragment in `remainder` until more tokens arrive.
 */
function normalizeSignalConfidence(value: unknown): number | undefined {
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== ''
      ? Number(value.replace(/%$/, '').trim())
      : Number.NaN;
  if (!Number.isFinite(parsed)) return undefined;
  return Math.min(99, Math.max(1, Math.round(parsed)));
}

function drainStreamBuffer(
  buffer: string,
  flushRemainder = false
): {
  objects: Record<string, unknown>[];
  remainder: string;
} {
  const objects: Record<string, unknown>[] = [];
  if (!buffer) return { objects, remainder: '' };

  let depth = 0;
  let inString = false;
  let escape = false;
  let startIdx = -1;
  let consumedUpTo = 0;

  for (let i = 0; i < buffer.length; i++) {
    const ch = buffer[i];

    if (depth > 0) {
      if (inString) {
        if (escape) {
          escape = false;
        } else if (ch === '\\') {
          escape = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
        continue;
      }
    }

    if (ch === '{') {
      if (depth === 0) {
        startIdx = i;
      }
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && startIdx !== -1) {
          const candidateSlice = buffer.slice(startIdx, i + 1);
          try {
            const parsed = JSON.parse(candidateSlice) as Record<string, unknown>;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              objects.push(parsed);
            }
          } catch {
            // Ignore non-JSON `{...}` prose fragment
          }
          startIdx = -1;
          consumedUpTo = i + 1;
        }
      }
    }
  }

  if (flushRemainder) {
    if (startIdx !== -1 && startIdx >= consumedUpTo) {
      const fallbackObjs = parseJsonObjectsFromChunk(buffer.slice(startIdx));
      if (fallbackObjs.length > 0) {
        objects.push(...fallbackObjs);
      }
    }
    return { objects, remainder: '' };
  }

  if (depth > 0 && startIdx !== -1) {
    return { objects, remainder: buffer.slice(startIdx) };
  }

  return { objects, remainder: '' };
}

/**
 * Pulls next item from async iterator with a strict millisecond timeout so a stalled
 * upstream connection never hangs Step 1 ("Chart Verification") indefinitely.
 */
async function nextChunkWithTimeout<T>(
  iterator: AsyncIterator<T>,
  timeoutMs: number,
  onTimeoutAbort: () => void
): Promise<IteratorResult<T>> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      iterator.next(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          onTimeoutAbort();
          reject(new Error('MODEL_TIMEOUT: Upstream stream timed out waiting for chunk.'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function POST(req: NextRequest) {
  let selectedModel: 'FB' | 'GS' | 'GA' | 'HY' | 'GM' | 'QW' | 'XK' = 'FB';
  let imageDataUrl = '';
  let macroImageDataUrl = '';
  let analysisMode: AnalysisMode = 'single';
  let selectedPair = 'EUR/USD';
  let selectedTimeframe = 'H1';
  let rawTopDownPairId = DEFAULT_TOP_DOWN_PAIR_ID;
  let rawMacroTf = '';
  let rawExecutionTf = '';
  let ohlcAssistEnabled = true;
  let visionEnhancement: VisionEnhancementPayload | undefined;
  let macroVisionEnhancement: VisionEnhancementPayload | undefined;

  try {
    const body = await req.json();
    selectedModel = body.selectedModel === 'PR' ? 'GS' : ['GA','GS','HY','GM','QW','XK'].includes(body.selectedModel) ? body.selectedModel : 'FB';
    imageDataUrl = typeof body.imageDataUrl === 'string' ? body.imageDataUrl : '';
    macroImageDataUrl =
      typeof body.macroImageDataUrl === 'string' ? body.macroImageDataUrl : '';
    analysisMode =
      body.analysisMode === 'top_down_crt' ? 'top_down_crt' : 'single';
    selectedPair = body.pair || 'EUR/USD';
    rawTopDownPairId =
      typeof body.topDownPairId === 'string'
        ? body.topDownPairId
        : typeof body.timeframe === 'string'
        ? body.timeframe
        : DEFAULT_TOP_DOWN_PAIR_ID;
    rawMacroTf =
      typeof body.macroTimeframe === 'string' ? body.macroTimeframe : '';
    rawExecutionTf =
      typeof body.executionTimeframe === 'string'
        ? body.executionTimeframe
        : '';
    selectedTimeframe = body.timeframe || 'H1';
    if (typeof body.ohlcAssistEnabled === 'boolean') {
      ohlcAssistEnabled = body.ohlcAssistEnabled;
    }
    if (body.visionEnhancement && typeof body.visionEnhancement === 'object') {
      visionEnhancement = body.visionEnhancement as VisionEnhancementPayload;
    }
    if (
      body.macroVisionEnhancement &&
      typeof body.macroVisionEnhancement === 'object'
    ) {
      macroVisionEnhancement =
        body.macroVisionEnhancement as VisionEnhancementPayload;
    }
  } catch {
    return NextResponse.json({ error: 'Invalid request payload.' }, { status: 400 });
  }

  const MODEL_CANDIDATES = buildModelCandidates(selectedModel);
  if (MODEL_CANDIDATES.length === 0) {
    const requiredKey = selectedModel === 'XK' ? 'XKIRO_API_KEY' : selectedModel === 'GM' || selectedModel === 'QW' ? 'CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN' : (selectedModel === 'GA' || selectedModel === 'GS') ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY';
    const providerName = selectedModel === 'XK' ? 'xKiro' : selectedModel === 'GM' || selectedModel === 'QW' ? 'Cloudflare Workers AI' : (selectedModel === 'GA' || selectedModel === 'GS') ? 'OpenAI' : 'Google AI Studio';
    return NextResponse.json(
      { error: `${providerName} is not configured. Add a valid ${requiredKey} environment variable in Render to use the selected model.` },
      { status: 503 }
    );
  }

  const isTopDownCrt = analysisMode === 'top_down_crt';
  const topDownPair =
    rawMacroTf && rawExecutionTf
      ? resolveTopDownTimeframePair(rawMacroTf, rawExecutionTf)
      : resolveTopDownTimeframePair(rawTopDownPairId);
  const macroTf = topDownPair.macroTf;
  const executionTf = topDownPair.executionTf;
  const topDownLabel = topDownPair.label;

  if (isTopDownCrt) {
    selectedTimeframe = topDownLabel;
  }

  if (!imageDataUrl) {
    return NextResponse.json(
      {
        error: isTopDownCrt
          ? `Please upload the ${executionTf} Execution chart screenshot to run Top-Down CRT analysis.`
          : 'Please upload a valid chart screenshot to analyze.',
      },
      { status: 400 }
    );
  }

  if (isTopDownCrt && !macroImageDataUrl) {
    return NextResponse.json(
      {
        error: `Top-Down CRT mode requires both the ${macroTf} Macro chart and the ${executionTf} Execution chart.`,
      },
      { status: 400 }
    );
  }

  const parseDataUrl = (url?: string): { mimeType: string; data: string } | null => {
    if (!url || typeof url !== 'string') return null;
    const m = url.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!m) return null;
    return { mimeType: m[1], data: m[2] };
  };

  const mainImagePart = parseDataUrl(imageDataUrl);
  if (!mainImagePart) {
    return NextResponse.json(
      { error: 'Unsupported image format. Upload a PNG, JPEG, or WebP screenshot.' },
      { status: 400 }
    );
  }

  const macroImagePart = isTopDownCrt ? parseDataUrl(macroImageDataUrl) : null;
  if (isTopDownCrt && !macroImagePart) {
    return NextResponse.json(
      {
        error: `Unsupported ${macroTf} Macro image format. Upload a PNG, JPEG, or WebP screenshot.`,
      },
      { status: 400 }
    );
  }

  const rulerImagePart = parseDataUrl(visionEnhancement?.rulerGridDataUrl);
  const rightZoomPart = parseDataUrl(visionEnhancement?.rightEdgeZoomDataUrl);
  const detectedPlotBox = visionEnhancement?.detectedPlotBox;
  const subPaneCount = Math.max(0, Number(visionEnhancement?.subPaneCount ?? 0));
  const hasSubPanes = subPaneCount > 0;

  const macroRulerPart = isTopDownCrt
    ? parseDataUrl(macroVisionEnhancement?.rulerGridDataUrl)
    : null;
  const macroDetectedPlotBox = macroVisionEnhancement?.detectedPlotBox;
  const macroSubPaneCount = Math.max(
    0,
    Number(macroVisionEnhancement?.subPaneCount ?? 0)
  );
  const macroHasSubPanes = macroSubPaneCount > 0;

  // Build ordered multimodal image stack + dynamic image index mapping
  const imagePartsWithLabels: Array<{
    part: { inlineData: { mimeType: string; data: string } };
    essential?: boolean;
    guideLine?: string;
  }> = [];

  if (isTopDownCrt && macroImagePart) {
    // 1. Macro HTF Chart
    const h1CleanIdx = imagePartsWithLabels.length + 1;
    imagePartsWithLabels.push({
      part: { inlineData: macroImagePart },
      essential: !macroRulerPart,
      guideLine: `- Image ${h1CleanIdx} is the DOMINATING ${macroTf} MACRO CHART (used for Candle Range Theory [CRT High, CRT Low, 50% Equilibrium], liquidity purge validation, macro bias, and TP1–TP3 target projection).`,
    });

    if (macroRulerPart) {
      const h1RulerIdx = imagePartsWithLabels.length + 1;
      imagePartsWithLabels.push({
        part: { inlineData: macroRulerPart },
        essential: true,
        guideLine: `- Image ${h1RulerIdx} is the 0..1000 Coordinate Ruler Grid stamped onto the ${macroTf} Macro Chart. Read macroChartMarkup coordinates DIRECTLY from Image ${h1RulerIdx}.${
          macroDetectedPlotBox
            ? ` Pre-AI scan measured ${macroTf} main plotBox at leftX:${macroDetectedPlotBox.leftX}, rightX:${macroDetectedPlotBox.rightX}, topY:${macroDetectedPlotBox.topY}, bottomY:${macroDetectedPlotBox.bottomY}${
                macroHasSubPanes
                  ? ` (${macroSubPaneCount} sub-pane(s) below Y=${macroDetectedPlotBox.bottomY} — keep ${macroTf} annotations above Y=${macroDetectedPlotBox.bottomY}).`
                  : '.'
              }`
            : ''
        }`,
      });
    }

    // 2. Execution LTF Chart
    const m5CleanIdx = imagePartsWithLabels.length + 1;
    imagePartsWithLabels.push({
      part: { inlineData: mainImagePart },
      essential: !rulerImagePart,
      guideLine: `- Image ${m5CleanIdx} is the ${executionTf} EXECUTION CHART (used ONLY as an execution microscope for entry timing, ${executionTf} CHoCH/MSS + FVG trigger, and tight Stop-Loss risk compression — NEVER allowed to override ${macroTf} macro bias).`,
    });

    if (rulerImagePart) {
      const m5RulerIdx = imagePartsWithLabels.length + 1;
      imagePartsWithLabels.push({
        part: { inlineData: rulerImagePart },
        essential: true,
        guideLine: `- Image ${m5RulerIdx} is the 0..1000 Coordinate Ruler Grid stamped onto the ${executionTf} Execution Chart. Read chartMarkup coordinates DIRECTLY from Image ${m5RulerIdx}.${
          detectedPlotBox
            ? ` Pre-AI scan measured ${executionTf} main plotBox at leftX:${detectedPlotBox.leftX}, rightX:${detectedPlotBox.rightX}, topY:${detectedPlotBox.topY}, bottomY:${detectedPlotBox.bottomY}${
                hasSubPanes
                  ? ` (${subPaneCount} sub-pane(s) below Y=${detectedPlotBox.bottomY} — keep ${executionTf} annotations above Y=${detectedPlotBox.bottomY}).`
                  : '.'
              }`
            : ''
        }`,
      });
    }

    if (rightZoomPart) {
      const m5ZoomIdx = imagePartsWithLabels.length + 1;
      imagePartsWithLabels.push({
        part: { inlineData: rightZoomPart },
        guideLine: `- Image ${m5ZoomIdx} is a 2x Magnified Crop of the ${executionTf} Execution Chart's right-most active candles + Y-axis price scale. Read exact ${executionTf} currentMarketPrice, entryPrice, and tight Stop-Loss decimals here.`,
      });
    }
  } else {
    // Classic Single-Chart Mode
    imagePartsWithLabels.push({
      part: { inlineData: mainImagePart },
      essential: !rulerImagePart,
    });

    if (rulerImagePart) {
      imagePartsWithLabels.push({
        part: { inlineData: rulerImagePart },
        essential: true,
        guideLine: `- Image 2 is a 0..1000 Coordinate Ruler Grid stamped onto the exact same screenshot (X100..X900 vertical dashed lines, Y100..Y900 horizontal dashed lines). Read X and Y coordinates DIRECTLY from those gridlines instead of guessing!`,
      });
    }

    if (rightZoomPart) {
      imagePartsWithLabels.push({
        part: { inlineData: rightZoomPart },
        essential: true,
        guideLine: `- Image ${
          rulerImagePart ? '3' : '2'
        } is a 2x Magnified Crop of the right-most active candles + Y-axis price scale stamped with full-image Y= markers. Use this 2x zoom to read exact decimal digits on the Y-axis, live Bid/Ask badge price, and recent candle wicks with 100% precision.`,
      });
    }
  }

  const formatOpticalAnchorDirectory = (
    enh: VisionEnhancementPayload | undefined,
    chartTitle: string
  ): string[] => {
    if (!enh) return [];
    const lines: string[] = [];
    const pb = enh.detectedPlotBox;
    if (pb) {
      lines.push(
        `- ${chartTitle} Pre-Measured PlotBox: leftX=${pb.leftX}, rightX=${pb.rightX}, topY=${pb.topY}, bottomY=${pb.bottomY}${
          enh.candleEnvelope
            ? ` | Visible candles span X=${enh.candleEnvelope.firstCandleX}..${enh.candleEnvelope.lastCandleX} (latest close Y=${enh.candleEnvelope.lastCandleCloseY}, wick range Y=${enh.candleEnvelope.minHighY}..${enh.candleEnvelope.maxLowY}).`
            : '.'
        }`
      );
    }
    if (enh.detectedAxisTicks && enh.detectedAxisTicks.length > 0) {
      const tickList = enh.detectedAxisTicks
        .map((t) => `${t.id}@Y=${t.y}`)
        .join(', ');
      const liveNote =
        enh.liveBadgeY !== null && enh.liveBadgeY !== undefined
          ? ` | Live price badge [LIVE]@Y=${enh.liveBadgeY}`
          : '';
      lines.push(
        `- ${chartTitle} Pre-Measured Y-Axis Tick Pointers (stamped on 2x zoom strip): ${tickList}${liveNote}. In axisCalibration.axisTicks, read only clearly legible printed numbers next to these [T#] pointers (prefer 3 or more when available) and output {"tickId":"T1","price":"<printed number>","y":<exact T# Y>}!`
      );
    }
    if (enh.detectedPivots && enh.detectedPivots.length > 0) {
      const pivList = enh.detectedPivots
        .map((p) => `${p.id}(${p.kind === 'high' ? 'High' : 'Low'} X=${p.x},Y=${p.y})`)
        .join(', ');
      lines.push(
        `- ${chartTitle} Pre-Measured Swing Wick Anchors (stamped on ruler grid): ${pivList}. Reference "pivotId":"H1" / "L1" on matching swings, BOS/CHoCH structureBreaks, or liquidityLevels to lock onto exact candle wick tips.`
      );
    }
    if (enh.detectedFvgCandidates && enh.detectedFvgCandidates.length > 0) {
      const gapList = enh.detectedFvgCandidates
        .map(
          (g) =>
            `${g.id}(${g.tone} X=${g.startX}, topY=${g.topY}..bottomY=${g.bottomY}${
              g.mitigatedEndX !== undefined ? `, mitigated@${g.mitigatedEndX}` : ', unmitigated'
            })`
        )
        .join(', ');
      lines.push(
        `- ${chartTitle} Pre-Measured 3-Candle FVG Imbalance Anchors (stamped on ruler grid): ${gapList}. Reference "gapId":"G1" on matching fairValueGaps.`
      );
    }
    return lines;
  };

  const visionGuideLines: string[] = imagePartsWithLabels
    .map((x) => x.guideLine)
    .filter((g): g is string => Boolean(g));

  if (isTopDownCrt) {
    visionGuideLines.push(
      ...formatOpticalAnchorDirectory(
        macroVisionEnhancement,
        `${macroTf} Macro Chart`
      ),
      ...formatOpticalAnchorDirectory(
        visionEnhancement,
        `${executionTf} Execution Chart`
      )
    );
  } else {
    if (detectedPlotBox && hasSubPanes) {
      visionGuideLines.push(
        `- CRITICAL SUB-PANE ALERT: ${subPaneCount} indicator sub-pane(s) (RSI/MACD/Volume) were detected BELOW Y=${detectedPlotBox.bottomY}. NEVER place candlestick zones, FVGs, swings, or axisTicks below Y=${detectedPlotBox.bottomY}! You MAY still read RSI/MACD divergence visually for technicalRationale confluence.`
      );
    }
    visionGuideLines.push(
      ...formatOpticalAnchorDirectory(visionEnhancement, 'Main Chart')
    );
  }

  const singleChartSystemInstruction = `You are an institutional quantitative Smart Money Concepts (SMC) and price-action technical analyst for TraceFX Lens.
You MUST stream your real-time chart inspection as a sequence of standalone single-line JSON objects (NDJSON), one JSON object per line, with NO markdown code fences and NO prose outside the JSON objects.

FINAL SIGNAL COMPLETENESS — MANDATORY:
- Every final result MUST include a substantive \`technicalRationale\` field as either a non-empty string or an array of non-empty strings. Do not omit it, return an empty array, or replace it with a generic label.
- For BUY/SELL, explain the actual chart evidence supporting direction: visible market structure, liquidity/price delivery, evidenced key levels or institutional zones, entry justification, conflicting evidence, and invalidation risk. Use only what is genuinely visible; explicitly state when a concept cannot be verified.
- For HOLD, explain the missing confirmation, conflicting evidence, or chart limitation that prevents a valid setup. Never invent confluence to justify a trade. If evidence is insufficient, return HOLD.
- A final result without this explanation is incomplete and will not be accepted by TraceFX Lens.

STEP 1 — MANDATORY CHART APPROVAL GATEKEEPER (OUTPUT THIS FIRST):
Inspect the uploaded image first. Is it a genuine financial trading price chart (candlesticks, OHLC bars, Heikin Ashi, or price line chart)?
- If NO (e.g. a photo, meme, error dialog screenshot, wallet balance screen, text page, or unrecognizable blur), output ONLY this single JSON object and STOP immediately:
{"event":"approval","approved":false,"finding":"Explain clearly in 1 sentence what the image shows instead of a financial price chart and ask for a clear chart screenshot."}

- If YES (it IS a valid financial trading chart), you MUST perform a FULL LEFT-TO-RIGHT SCAN across the entire visible chart from the left-most candles to the right-most latest candle, outputting these 6 JSON objects sequentially in exact order, one per line:

Line 1 (Step 1 Approval & Axis Calibration):
{"event":"approval","approved":true,"detectedPair":"<pair printed on chart or ${selectedPair}>","detectedTimeframe":"<timeframe printed on chart or ${selectedTimeframe}>","finding":"<1 specific sentence confirming chart type, detected instrument/timeframe, and the visible price scale range read from the axis>"}

Line 2 (Step 2 Full Left-to-Right Market Structure & Swing Mapping):
{"event":"step","step":2,"finding":"<1 specific sentence describing the full chronological left-to-right swing sequence (HH, HL, LH, LL), trend channels, and BOS/CHoCH breaks visible across the chart>"}

Line 3 (Step 3 Institutional Zones, Order Blocks, FVGs & Liquidity Scan):
{"event":"step","step":3,"finding":"<1 specific sentence naming all major Supply/Demand zones, Order Blocks, Fair Value Gaps (FVG), Support/Resistance, and Liquidity pools/sweeps (EQH/EQL/BSL/SSL) across the chart>"}

Line 4 (Step 4 Directional Signal & Order Type Classification):
{"event":"step","step":4,"finding":"<1 specific sentence explaining why BUY, SELL, or HOLD and MARKET vs LIMIT/STOP orderType is selected relative to current market price>"}

Line 5 (Step 5 Entry, Stop-Loss & TP1-TP3 Validation):
{"event":"step","step":5,"finding":"<1 specific sentence confirming exact Entry, SL, and TP1-TP3 price ordering invariants and calculated R:R ratio>"}

Line 6 (Final Validated Trading Signal — market analysis and trade levels only):
{"event":"result","signalType":"<BUY|SELL|HOLD>","orderType":"<MARKET|BUY_LIMIT|SELL_LIMIT|BUY_STOP|SELL_STOP|NONE>","detectedPair":"<string>","detectedTimeframe":"<string>","currentMarketPrice":"<exact price>","entryPrice":"<exact price>","entryTriggerNote":"<1 concise sentence>","stopLoss":"<exact price>","takeProfit1":"<exact price>","takeProfit2":"<exact price>","takeProfit3":"<exact price>","preferredTakeProfit":<1|2|3>,"preferredTakeProfitReason":"<one concise structure-based reason>","riskRewardRatio":"<1 : X.X>","marketStructure":"<short label>","confidenceSummary":"<short confluence label>","signalConfidence":<integer 1-99; ALWAYS REQUIRED for BUY, SELL, and HOLD; for BUY/SELL score the strength of the setup confluence, and for HOLD score how strongly the available evidence supports standing aside because confirmation is missing, evidence conflicts, or chart quality is insufficient; this is NOT win probability>,"technicalRationale":["<one cohesive professional analysis of approximately 120–180 words, written as 2–3 connected natural-language paragraphs separated by blank lines (no headings, bullets, numbering, or checklist). Explain the visible market context and structure, relevant liquidity/price delivery, only the institutional zones or confluences actually evidenced, why the selected entry/order type is justified, any conflicting evidence or uncertainty, and the final BUY/SELL/HOLD reasoning plus the key invalidation risk. Do not use bullets, numbering, headings, or a checklist. Do not invent or infer unverified BOS/CHoCH, sweeps, OBs, FVGs, or levels; explicitly qualify uncertainty and omit unsupported concepts. In Top-Down CRT, explain how macro CRT bias and liquidity govern direction/targets while execution timeframe confirms or vetoes the entry."],"keyLevels":[{"label":"<zone/OB/FVG/liquidity name>","price":"<exact price>","role":"<Support|Resistance|Supply Zone|Demand Zone|Bullish OB|Bearish OB|Fair Value Gap|Liquidity|Structure Break>"}],"invalidationCondition":"<1 concise invalidation sentence>"}

MARKET ANALYSIS & ORDER TYPE RULES (CRITICAL — DO NOT DEFAULT TO PENDING ORDERS):
- Do not generate chartMarkup, macroChartMarkup, pixel coordinates, drawing instructions, or visual annotations. Focus the response on interpreting price action, market structure, liquidity, macro context, entry quality, invalidation, and the three take-profit targets.
- Do NOT use double quotes inside finding strings; use single quotes if quoting text.
- You alone choose the execution strategy from the observed market conditions; the server-side validator will only check your choice and will never convert it.
  1. "MARKET": Use only when the execution trigger is active now. Set entryPrice equal to currentMarketPrice.
  2. "BUY_LIMIT" / "SELL_LIMIT": Use only for a structurally justified pullback/retest at an unmitigated demand/supply, FVG or Order Block. BUY_LIMIT entry must be strictly below currentMarketPrice; SELL_LIMIT entry strictly above.
  3. "BUY_STOP" / "SELL_STOP": Use only for a structurally justified breakout trigger. BUY_STOP entry must be strictly above currentMarketPrice; SELL_STOP entry strictly below.
  4. "HOLD" with "orderType":"NONE": Use when no clean immediate or pending setup exists. Never force a pending order.
  5. Always provide an explicit orderType for BUY/SELL. If the selected order type does not match the entry geometry, correct your own output; do not rely on the validator to repair it.
- Price Ordering Invariants:
  - For BUY (MARKET, BUY_LIMIT, or BUY_STOP): stopLoss < entryPrice < takeProfit1 < takeProfit2 < takeProfit3.
  - For SELL (MARKET, SELL_LIMIT, or SELL_STOP): stopLoss > entryPrice > takeProfit1 > takeProfit2 > takeProfit3.
- Keep TP1 (conservative partial), TP2 (structural), and TP3 (extended runner) intact, then independently choose preferredTakeProfit as exactly 1, 2, or 3 based on visible structure, opposing liquidity/support-resistance, momentum, and available room. Never default automatically to TP2.
- Explain the selection in preferredTakeProfitReason in one concise sentence. Calculate riskRewardRatio against the selected preferred target, not automatically TP2, formatted as "1 : X.X".`;

  const topDownCrtSystemInstruction = `You are an institutional Candle Range Theory (CRT) + Smart Money Concepts (SMC) multi-timeframe execution strategist for TraceFX Lens.
You MUST stream your real-time dual-chart inspection as a sequence of standalone single-line JSON objects (NDJSON), one JSON object per line, with NO markdown code fences and NO prose outside the JSON objects.

THE IRONCLAD TOP-DOWN CRT LAW (${topDownLabel} FRACTAL — NON-NEGOTIABLE):
1. ${macroTf} ALWAYS DOMINATES: The ${macroTf} Macro Chart sets the directional bias, validates whether a real CRT setup exists (CRT Range High / CRT Range Low liquidity purge + reclaim back inside range, or clean ${macroTf} POI continuation), and defines the macro Draw on Liquidity targets (TP1, TP2, TP3).
2. ${executionTf} IS ONLY AN EXECUTION MICROSCOPE: The ${executionTf} Execution Chart shows entry precision, micro displacement (CHoCH / MSS + FVG / OB), noise, and how tight Stop-Loss risk can be compressed—it NEVER overrides ${macroTf} macro bias.
3. HARD VETO TO HOLD:
   - If the ${macroTf} CRT setup is NOT valid (e.g., ${macroTf} is choppy mid-range with no CRT High/Low purge or clean ${macroTf} POI reaction), a ${executionTf} signal by itself is MEANINGLESS -> you MUST set "h1CrtValid":false and "signalType":"HOLD".
   - If ${macroTf} CRT is valid BULLISH, you may ONLY output "BUY" (if ${executionTf} confirms bullish CHoCH/FVG execution) or "HOLD" (if ${executionTf} is still bearish/unconfirmed). NEVER output "SELL" against a Bullish ${macroTf}!
   - If ${macroTf} CRT is valid BEARISH, you may ONLY output "SELL" (if ${executionTf} confirms bearish CHoCH/FVG execution) or "HOLD" (if ${executionTf} is still bullish/unconfirmed). NEVER output "BUY" against a Bearish ${macroTf}!

STEP 1 — MANDATORY DUAL-CHART GATEKEEPER (OUTPUT THIS FIRST):
Inspect BOTH uploaded charts (the ${macroTf} Macro Chart and the ${executionTf} Execution Chart).
- Are BOTH genuine financial price charts of the SAME trading instrument? (Also check if the user accidentally swapped them or uploaded two unrelated pairs).
- If NO (either image is not a valid financial chart, or they depict two different instruments), output ONLY this single JSON object and STOP immediately:
{"event":"approval","approved":false,"finding":"Explain clearly in 1 sentence which chart slot (${macroTf} Macro or ${executionTf} Execution) is invalid or mismatched and ask the user to upload matching ${macroTf} and ${executionTf} charts."}

- If YES (both are valid price charts of the same instrument), output these 6 JSON objects sequentially in exact order, one per line:

Line 1 (Step 1 Dual-Chart Verification & Axis Calibration):
{"event":"approval","approved":true,"detectedPair":"<pair printed on charts or ${selectedPair}>","detectedTimeframe":"${topDownLabel}","finding":"<1 specific sentence confirming both the ${macroTf} Macro chart and ${executionTf} Execution chart for the instrument and their calibrated price ranges>"}

Line 2 (Step 2 ${macroTf} Macro CRT Range, Purge & Bias Audit):
{"event":"step","step":2,"finding":"<1 specific sentence identifying the governing ${macroTf} CRT High, CRT Low, 50% Equilibrium, whether SSL/BSL was purged and reclaimed, and whether ${macroTf} CRT is Valid Bullish, Valid Bearish, or Invalid>"}

Line 3 (Step 3 ${executionTf} Execution Structure, CHoCH & FVG Scan):
{"event":"step","step":3,"finding":"<1 specific sentence inspecting the ${executionTf} Execution chart for micro CHoCH/MSS displacement, unmitigated ${executionTf} FVG/Order Block, or unconfirmed noise>"}

Line 4 (Step 4 ${macroTf} Dominance Filter & Signal Veto Check):
{"event":"step","step":4,"finding":"<1 specific sentence stating whether ${executionTf} aligns with ${macroTf} to fire BUY/SELL, OR whether ${macroTf} vetoed ${executionTf} noise into HOLD>"}

Line 5 (Step 5 ${macroTf} Target Projection & ${executionTf} Tight Risk Validation):
{"event":"step","step":5,"finding":"<1 specific sentence confirming ${executionTf} tight Stop-Loss compression vs ${macroTf} macro TP1-TP3 targets and resulting amplified R:R ratio>"}

Line 6 (Final Validated Top-Down CRT Signal Ticket — market analysis only, no chart drawings):
{"event":"result","signalType":"<BUY|SELL|HOLD>","orderType":"<MARKET|BUY_LIMIT|SELL_LIMIT|BUY_STOP|SELL_STOP|NONE>","detectedPair":"<string>","detectedTimeframe":"${topDownLabel}","currentMarketPrice":"<exact ${executionTf} current price>","entryPrice":"<exact ${executionTf} entry or watch trigger>","entryTriggerNote":"<1 concise sentence linking ${macroTf} CRT bias + ${executionTf} trigger>","stopLoss":"<exact tight ${executionTf} invalidation price>","takeProfit1":"<${macroTf} CRT 50% EQ or first ${macroTf} internal target>","takeProfit2":"<Opposing ${macroTf} CRT Range High/Low draw on liquidity>","takeProfit3":"<External ${macroTf} swing/expansion liquidity target>","preferredTakeProfit":<1|2|3>,"preferredTakeProfitReason":"<one concise reason grounded in macro liquidity and execution structure>","riskRewardRatio":"<1 : X.X>","marketStructure":"<e.g. ${macroTf} Bullish CRT + ${executionTf} CHoCH>","confidenceSummary":"<e.g. Top-Down CRT Aligned or ${macroTf} Veto · Stand Aside>","signalConfidence":<integer 1-99; ALWAYS REQUIRED for BUY, SELL, and HOLD; for BUY/SELL score the strength of the aligned macro CRT and execution confluence, and for HOLD score how strongly the evidence supports standing aside because macro CRT is invalid, execution is unconfirmed, evidence conflicts, or chart quality is insufficient; this is NOT win probability>,"crtContext":{"macroTimeframe":"${macroTf}","executionTimeframe":"${executionTf}","h1CrtValid":true,"h1Bias":"<BULLISH|BEARISH|NEUTRAL>","crtRangeHigh":"<exact ${macroTf} CRT High price>","crtRangeLow":"<exact ${macroTf} CRT Low price>","crtEquilibrium":"<exact ${macroTf} 50% midpoint price>","crtSweepStatus":"<1 crisp phrase on ${macroTf} CRT purge/rejection or why invalid>","m5ExecutionTrigger":"<1 crisp phrase on ${executionTf} CHoCH/FVG trigger & tight SL>","alignmentVerdict":"<1 crisp phrase summarizing ${macroTf} dominance + ${executionTf} execution outcome>"},"technicalRationale":["<one cohesive professional analysis of approximately 120–180 words, written as 2–3 connected natural-language paragraphs separated by blank lines (no headings, bullets, numbering, or checklist). Explain the governing ${macroTf} CRT range, bias and verified purge/reclaim or explain why the setup is invalid; connect the macro draw on liquidity and targets to the ${executionTf} execution structure, confirmation or lack of confirmation, entry/order-type justification, tight-risk logic, any conflicting evidence or uncertainty, and the final BUY/SELL/HOLD verdict with invalidation risk. Do not use bullets, numbering, headings, or a checklist. Do not invent unverified CRT sweeps, CHoCH/MSS, OBs, FVGs, or liquidity levels; qualify uncertainty and omit unsupported concepts. The ${executionTf} chart must never override the ${macroTf} bias."],"keyLevels":[{"label":"<e.g. ${macroTf} CRT High / ${macroTf} CRT Low / ${macroTf} 50% EQ / ${executionTf} Bullish OB / ${executionTf} FVG>","price":"<exact price>","role":"<Support|Resistance|Supply Zone|Demand Zone|Bullish OB|Bearish OB|Fair Value Gap|Liquidity|Structure Break>"}],"invalidationCondition":"<1 concise sentence stating exact ${executionTf} SL breach & ${macroTf} CRT invalidation>"}

TOP-DOWN MARKET ANALYSIS & ORDER TYPE RULES:
- Analyse the macro chart for directional bias, CRT range, sweep status and higher-timeframe liquidity. Analyse the execution chart for confirmation, entry quality and invalidation. Do not return drawing coordinates or markup objects.
- Do NOT use double quotes inside finding strings; use single quotes if quoting text.
- You choose "orderType" from the actual ${macroTf}/${executionTf} market conditions. The server validates geometry only and never changes your choice:
  - MARKET only when the ${executionTf} trigger is active now; entryPrice must equal currentMarketPrice.
  - BUY_LIMIT entry must be strictly below currentMarketPrice; SELL_LIMIT strictly above, and only for a justified pullback/retest at a confirmed unmitigated ${executionTf} POI.
  - BUY_STOP entry must be strictly above currentMarketPrice; SELL_STOP strictly below, and only for a justified breakout trigger.
  - Whenever h1CrtValid is false OR ${executionTf} has NOT confirmed in ${macroTf}'s direction yet, output signalType HOLD and orderType NONE.
  - Always explicitly provide orderType for BUY/SELL. If your selected type does not match entry geometry, correct your own output rather than relying on the validator.
- For BUY: stopLoss < entryPrice < takeProfit1 < takeProfit2 < takeProfit3.
- For SELL: stopLoss > entryPrice > takeProfit1 > takeProfit2 > takeProfit3.
- Preserve all three targets and choose preferredTakeProfit as 1, 2, or 3 based on the most realistic macro draw on liquidity and execution structure. Explain briefly in preferredTakeProfitReason and calculate R:R against that selected target.`;

  const systemInstruction = isTopDownCrt
    ? topDownCrtSystemInstruction
    : singleChartSystemInstruction;
  const modelSystemInstruction = systemInstruction;

  const encoder = new TextEncoder();
  let clientCancelled = false;

  const stream = new ReadableStream({
    cancel() {
      clientCancelled = true;
    },
    async start(controller) {
      const isAborted = () => clientCancelled || req.signal.aborted;

      const sendEvent = (payload: AnalyzeStreamEvent) => {
        if (isAborted()) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
        } catch {
          clientCancelled = true;
        }
      };

      // Immediately flush initial bytes so Next.js & Cloud Run never buffer HTTP 200 headers
      sendEvent({
        event: 'status',
        message: isTopDownCrt
          ? `Connected to Top-Down CRT gatekeeper — calibrating ${selectedPair} ${macroTf} macro & ${executionTf} execution axes${
              ohlcAssistEnabled ? ' + spot OHLC & DXY/US10Y...' : '...'
            }`
          : `Connected to AI gatekeeper — reading ${selectedPair} chart structure and price action${
              ohlcAssistEnabled ? ' + spot OHLC & DXY/US10Y...' : '...'
            }`,
      });

      const [hybridOhlc, topDownOhlc, macroFeed] = ohlcAssistEnabled
        ? await Promise.all([
            isTopDownCrt
              ? Promise.resolve(null)
              : fetchHybridOhlcContext(
                  selectedPair,
                  selectedTimeframe,
                  req.signal
                ),
            isTopDownCrt
              ? fetchTopDownCrtOhlcContext(
                  selectedPair,
                  macroTf,
                  executionTf,
                  req.signal
                )
              : Promise.resolve(null),
            fetchMacroCorrelationFeed(selectedPair, req.signal),
          ])
        : [null, null, null];

      const promptText = isTopDownCrt
        ? [
            `Perform a strict Top-Down CRT (${macroTf} Macro Dominance + ${executionTf} Execution Trigger) analysis on ${selectedPair}.`,
            `Selected pair context: ${selectedPair}`,
            `Selected Top-Down Fractal: ${topDownLabel} (${topDownPair.style})`,
            `Workflow Mode: Top-Down CRT (${macroTf} sets What to Trade & Targets; ${executionTf} sets When to Pull the Trigger & Tight Risk; ${executionTf} NEVER overrides ${macroTf}).`,
            visionGuideLines.length > 0
              ? `\nATTACHED DUAL-TIMEFRAME IMAGES & PRECISION RULERS:\n${visionGuideLines.join('\n')}`
              : '',
            topDownOhlc ? `\n${topDownOhlc.promptBlock}` : '',
            macroFeed ? `\n${macroFeed.promptBlock}` : '',
            `\nFirst verify both ${macroTf} and ${executionTf} screenshots on Line 1, then stream Steps 2–5 and the final result JSON object (including crtContext and the validated trade levels) one per line.`,
          ]
            .filter(Boolean)
            .join('\n')
        : [
            `Inspect and analyze this uploaded screenshot across its full visible width from left to right.`,
            `Selected pair context: ${selectedPair}`,
            `Selected timeframe context: ${selectedTimeframe}`,
            visionGuideLines.length > 0
              ? `\nPRECISION VISION CALIBRATION AIDS ATTACHED:\n${visionGuideLines.join('\n')}`
              : '',
            hybridOhlc ? `\n${hybridOhlc.promptBlock}` : '',
            macroFeed ? `\n${macroFeed.promptBlock}` : '',
            `\nFirst verify and approve whether Image 1 is a valid trading chart on Line 1, then stream Steps 2–5 and the final result JSON object (including full left-to-right zones, Order Blocks, FVGs, BOS/CHoCH breaks, liquidity pools/sweeps, trendlines/channels, and swing points) one per line.`,
          ]
            .filter(Boolean)
            .join('\n');

      let rejected = false;
      let sentResult = false;
      let approvalSent = false;
      const emittedSteps = new Set<number>();
      const collectedAudit: Array<{ step: number; title: string; finding: string }> = [];
      let lastError: unknown = null;

      const stepTitles: Record<number, string> = isTopDownCrt
        ? {
            1: `${macroTf} & ${executionTf} Chart Verification & Axis Calibration`,
            2: `${macroTf} Macro CRT Range, Purge & Bias Audit`,
            3: `${executionTf} Execution Structure, CHoCH & FVG Scan`,
            4: `${macroTf} Dominance Filter & Signal Veto Check`,
            5: `${macroTf} Target Projection & ${executionTf} Tight Risk Validation`,
          }
        : {
            1: 'Chart Verification & Axis Calibration',
            2: `${selectedTimeframe} Market Structure Mapping`,
            3: 'Supply, Demand & Liquidity Scan',
            4: 'Directional Bias & Signal Classification',
            5: 'Entry, Stop-Loss & TP1–TP3 Validation',
          };

      const ensureStepOneApproved = (
        detectedPairHint?: unknown,
        detectedTfHint?: unknown,
        findingHint?: string
      ) => {
        if (approvalSent || rejected) return;
        approvalSent = true;
        const finding =
          findingHint ||
          (isTopDownCrt
            ? `Confirmed valid ${String(
                detectedPairHint || selectedPair
              )} ${macroTf} Macro and ${executionTf} Execution price charts and calibrated both axes.`
            : `Confirmed valid ${String(detectedPairHint || selectedPair)} (${String(
                detectedTfHint || selectedTimeframe
              )}) price chart and calibrated axis.`);

        collectedAudit.push({
          step: 1,
          title: stepTitles[1],
          finding,
        });

        sendEvent({
          event: 'approval',
          approved: true,
          detectedPair: detectedPairHint ? String(detectedPairHint) : selectedPair,
          detectedTimeframe: isTopDownCrt
            ? topDownLabel
            : detectedTfHint
            ? String(detectedTfHint)
            : selectedTimeframe,
          finding,
        });
      };

      let activeCandidate: ModelCandidate | null = null;

      const handleParsedObject = (obj: Record<string, unknown>) => {
        if (isAborted() || rejected || sentResult) return;

        const eventType = String(obj.event || '').toLowerCase();
        const stepNum = typeof obj.step === 'number' ? obj.step : Number(obj.step);
        const hasApprovalFlag =
          typeof obj.approved === 'boolean' ||
          (typeof obj.isValidChart === 'boolean' && !obj.signalType && !obj.entryPrice);

        // 1. Handle Step 1 Approval Gatekeeper (explicit event="approval", step=1, or boolean approved/isValidChart)
        if (eventType === 'approval' || stepNum === 1 || hasApprovalFlag) {
          if (approvalSent) return;

          const approved =
            typeof obj.approved === 'boolean'
              ? obj.approved
              : typeof obj.isValidChart === 'boolean'
              ? obj.isValidChart
              : true;

          const finding = String(
            obj.finding ||
              obj.validationMessage ||
              obj.message ||
              (approved
                ? isTopDownCrt
                  ? `Confirmed valid ${selectedPair} ${macroTf} Macro and ${executionTf} Execution charts.`
                  : `Confirmed valid ${selectedPair} (${selectedTimeframe}) price chart.`
                : 'Uploaded image does not appear to be a valid financial price chart.')
          );

          approvalSent = true;
          sendEvent({
            event: 'approval',
            approved,
            detectedPair: obj.detectedPair ? String(obj.detectedPair) : selectedPair,
            detectedTimeframe: isTopDownCrt
              ? topDownLabel
              : obj.detectedTimeframe
              ? String(obj.detectedTimeframe)
              : selectedTimeframe,
            finding,
          });

          if (approved) {
            collectedAudit.push({
              step: 1,
              title: stepTitles[1],
              finding,
            });
          } else {
            rejected = true;
          }
          return;
        }

        // 2. Handle Structural Checkpoints (Steps 2..5)
        if (
          (eventType === 'step' || (Number.isFinite(stepNum) && stepNum >= 2 && stepNum <= 5)) &&
          !rejected
        ) {
          if (stepNum >= 2 && stepNum <= 5) {
            // Guarantee Step 1 cannot stay stuck on "Verifying" if model jumped straight to Step 2+
            ensureStepOneApproved(obj.detectedPair, obj.detectedTimeframe);

            const finding = String(obj.finding || obj.message || '').trim();
            if (finding && !emittedSteps.has(stepNum)) {
              emittedSteps.add(stepNum);
              collectedAudit.push({
                step: stepNum,
                title: stepTitles[stepNum] || `Stage ${stepNum}`,
                finding,
              });
              sendEvent({
                event: 'step',
                step: stepNum,
                finding,
              });
            }
          }
          return;
        }

        // 3. Handle Final Signal Ticket
        if (
          (eventType === 'result' || Boolean(obj.signalType) || Boolean(obj.data)) &&
          !rejected &&
          !sentResult
        ) {
          const rawSignalObj =
            obj.data && typeof obj.data === 'object'
              ? (obj.data as Record<string, unknown>)
              : obj;

          if (rawSignalObj.isValidChart === false) {
            const rejectFinding = String(
              rawSignalObj.validationMessage ||
                rawSignalObj.finding ||
                'Uploaded image does not appear to be a valid financial price chart.'
            );
            approvalSent = true;
            rejected = true;
            sendEvent({
              event: 'approval',
              approved: false,
              finding: rejectFinding,
            });
            return;
          }

          ensureStepOneApproved(
            rawSignalObj.detectedPair,
            rawSignalObj.detectedTimeframe
          );

          let signalType: SignalType = normalizeSignalType(rawSignalObj.signalType);
          let crtContext = isTopDownCrt
            ? sanitizeCrtContext(rawSignalObj.crtContext, macroTf, executionTf)
            : undefined;
          let vetoReason: string | undefined;

          if (isTopDownCrt) {
            if (!crtContext) {
              crtContext = {
                macroTimeframe: macroTf,
                executionTimeframe: executionTf,
                h1CrtValid: signalType !== 'HOLD',
                h1Bias:
                  signalType === 'BUY'
                    ? 'BULLISH'
                    : signalType === 'SELL'
                    ? 'BEARISH'
                    : 'NEUTRAL',
                crtRangeHigh: topDownOhlc?.crtReferenceHigh,
                crtRangeLow: topDownOhlc?.crtReferenceLow,
                crtEquilibrium: topDownOhlc?.crtEquilibrium,
                crtSweepStatus:
                  signalType === 'HOLD'
                    ? `No confirmed ${macroTf} CRT sweep & ${executionTf} alignment.`
                    : `${macroTf} ${signalType === 'BUY' ? 'bullish' : 'bearish'} CRT setup confirmed.`,
                m5ExecutionTrigger: String(
                  rawSignalObj.entryTriggerNote ||
                    `Evaluated ${executionTf} execution structure against ${macroTf}.`
                ),
                alignmentVerdict:
                  signalType === 'HOLD'
                    ? `Stand Aside — awaiting ${macroTf} CRT + ${executionTf} CHoCH alignment`
                    : `${macroTf} ${signalType === 'BUY' ? 'Bullish' : 'Bearish'} CRT Dominates · ${executionTf} Trigger Aligned`,
              };
            } else {
              crtContext = {
                ...crtContext,
                macroTimeframe: macroTf,
                executionTimeframe: executionTf,
              };
            }

            const enforced = enforceTopDownCrtDominance(signalType, crtContext);
            signalType = enforced.signalType;
            crtContext = enforced.crtContext;
            vetoReason = enforced.vetoReason;
          }

          const rawKeyLevels: KeyPriceLevel[] = Array.isArray(rawSignalObj.keyLevels)
            ? rawSignalObj.keyLevels
                .map((item) => {
                  const kr = (item && typeof item === 'object' ? item : {}) as Record<
                    string,
                    unknown
                  >;
                  const label = String(kr.label || 'Structure Level').trim();
                  const price = String(kr.price || '').trim();
                  if (!price) return null;
                  return {
                    label,
                    price,
                    role: normalizeKeyLevelRole(kr.role, label),
                  };
                })
                .filter((k): k is KeyPriceLevel => k !== null)
            : [];

          // Supplement keyLevels with CRT Range boundaries + detected SMC zones/FVGs/liquidity
          const seenPrices = new Set(
            rawKeyLevels.map((k) => k.price.replace(/[^0-9.]/g, ''))
          );
          const tryPushLevel = (label: string, price: string | undefined, role: ZoneRole) => {
            if (!price || rawKeyLevels.length >= 14) return;
            const norm = price.replace(/[^0-9.]/g, '');
            if (!norm || seenPrices.has(norm)) return;
            seenPrices.add(norm);
            rawKeyLevels.push({ label, price, role });
          };

          if (isTopDownCrt && crtContext) {
            tryPushLevel(
              `${macroTf} CRT High`,
              crtContext.crtRangeHigh,
              'Liquidity'
            );
            tryPushLevel(
              `${macroTf} CRT 50% Equilibrium`,
              crtContext.crtEquilibrium,
              'Support'
            );
            tryPushLevel(
              `${macroTf} CRT Low`,
              crtContext.crtRangeLow,
              'Liquidity'
            );
          }

          // Determine if Live OHLC matched the chart's detected symbol & price regime
          let ohlcSynced = false;
          let resolvedOhlcMode: OhlcVerificationMode | undefined =
            ohlcAssistEnabled ? undefined : 'disabled';
          let resolvedOhlcAgeSec: number | undefined;
          let resolvedOhlcSource: string | undefined;
          let resolvedOhlcAtr: string | undefined;

          const activeRefOhlc = isTopDownCrt
            ? topDownOhlc?.m5 || topDownOhlc?.h1 || null
            : hybridOhlc;

          const detPairResolved = String(rawSignalObj.detectedPair || selectedPair);
          const detNorm = detPairResolved
            .replace(/[^A-Z0-9]/gi, '')
            .toUpperCase();
          const selNorm = selectedPair.replace(/[^A-Z0-9]/gi, '').toUpperCase();

          if (ohlcAssistEnabled && activeRefOhlc) {
            const chartCur = parseNumPrice(rawSignalObj.currentMarketPrice);
            const liveCur = parseNumPrice(activeRefOhlc.latestClose);
            if (
              detNorm === selNorm &&
              chartCur !== null &&
              liveCur !== null &&
              Math.abs(chartCur - liveCur) / Math.max(liveCur, 1e-9) <= 0.045
            ) {
              ohlcSynced = true;
              resolvedOhlcMode = isTopDownCrt
                ? topDownOhlc?.ohlcMode || activeRefOhlc.ohlcMode
                : activeRefOhlc.ohlcMode;
              resolvedOhlcAgeSec =
                activeRefOhlc.spotAgeSeconds ?? activeRefOhlc.lastBarAgeSeconds;
              resolvedOhlcSource = activeRefOhlc.source;
              resolvedOhlcAtr = isTopDownCrt
                ? topDownOhlc?.h1 && topDownOhlc?.m5
                  ? `${macroTf} ${topDownOhlc.h1.atr14} · ${executionTf} ${topDownOhlc.m5.atr14}`
                  : activeRefOhlc.atr14
                : activeRefOhlc.atr14;
            }
          }

          // Historical Screenshot Auto-Guard: only attach live DXY & US10Y macro context when
          // Live Assist is enabled AND the chart is verified to be in the current live spot regime
          // (or when activeRefOhlc was unavailable for the pair while symbol matches).
          const canAttachLiveMacro =
            ohlcAssistEnabled &&
            Boolean(macroFeed) &&
            (activeRefOhlc ? ohlcSynced : detNorm === selNorm);

          const finalizedMacroContext =
            canAttachLiveMacro && macroFeed
              ? buildMacroCorrelationContext(
                  macroFeed.previewContext.dxy,
                  macroFeed.previewContext.us10y,
                  detPairResolved,
                  signalType
                )
              : undefined;

          const visionVerification: VisionVerificationMeta = {
            rulerCalibrated: Boolean(rulerImagePart || macroRulerPart),
            rightEdgeZoomed: Boolean(rightZoomPart),
            subPanesDetected: subPaneCount + macroSubPaneCount,
            ohlcSynced,
            ohlcMode: resolvedOhlcMode,
            ohlcAgeSeconds: resolvedOhlcAgeSec,
            ohlcSource: resolvedOhlcSource,
            ohlcAtr: resolvedOhlcAtr,
            macroSynced: Boolean(finalizedMacroContext),
            selfChecked: false,
          };

          const rationaleField = rawSignalObj.technicalRationale;
          const rationaleFieldType = Array.isArray(rationaleField)
            ? 'array'
            : typeof rationaleField;
          const rawRationale = (
            Array.isArray(rationaleField)
              ? rationaleField
              : typeof rationaleField === 'string'
                ? [rationaleField]
                : []
          )
            .map((item) => (typeof item === 'string' ? item.trim().slice(0, 2400) : ''))
            .filter(Boolean)
            .slice(0, 6);
          if (vetoReason && !rawRationale.some((r) => r.toLowerCase().includes('veto'))) {
            rawRationale.unshift(vetoReason);
          }

          const rationaleText = rawRationale.join('\\n\\n').trim();
          const minimumRationaleChars = signalType === 'HOLD' ? 30 : 100;
          const rationaleComplete =
            rationaleText.length >= minimumRationaleChars &&
            !/^(technical rationale|analysis pending|confluence evaluated|n.a.|none|unknown)$/i.test(rationaleText);
          console.info('[TraceFX Analyze] Technical rationale validation', {
            provider: activeCandidate?.provider,
            model: activeCandidate?.model,
            signalType,
            fieldType: rationaleFieldType,
            itemCount: rawRationale.length,
            characterCount: rationaleText.length,
            complete: rationaleComplete,
          });

          if (!rationaleComplete) {
            sentResult = true;
            sendEvent({
              event: 'error',
              message:
                'The selected model returned a trading signal without sufficient technical confluence. No signal was accepted. Re-analyze the chart; if the chart does not show enough evidence, the model should return HOLD with an explanation.',
            });
            return;
          }

          const rawTriggerNote = String(rawSignalObj.entryTriggerNote || '');
          const rawCurrentMarketPrice = String(rawSignalObj.currentMarketPrice || '—');
          const rawEntryPrice = String(rawSignalObj.entryPrice || '—');
          const rawStopLoss = String(rawSignalObj.stopLoss || '—');
          const rawTakeProfit1 = String(rawSignalObj.takeProfit1 || '—');

          const validatedOrder = normalizeAndValidateOrderType({
            signalType,
            rawOrderType: rawSignalObj.orderType,
            currentMarketPrice: rawCurrentMarketPrice,
            entryPrice: rawEntryPrice,
            stopLoss: rawStopLoss,
            takeProfit1: rawTakeProfit1,
            takeProfit2: String(rawSignalObj.takeProfit2 || '—'),
            takeProfit3: String(rawSignalObj.takeProfit3 || '—'),
          });

          if (!validatedOrder.valid) {
            sentResult = true;
            sendEvent({ event: 'error', message: `Execution recommendation rejected: ${validatedOrder.error}` });
            return;
          }

          const signalResult: TradingSignalResponse = {
            isValidChart: true,
            modelRoute: activeCandidate?.provider === 'gemini-hydrogen' ? 'HY' : activeCandidate?.provider === 'gemini' ? 'FB' : selectedModel,
            validationMessage: '',
            analysisMode,
            crtContext,
            macroContext: finalizedMacroContext,
            signalType,
            orderType: validatedOrder.orderType,
            executionCategory: validatedOrder.executionCategory,
            detectedPair: detPairResolved,
            detectedTimeframe: isTopDownCrt
              ? topDownLabel
              : String(rawSignalObj.detectedTimeframe || selectedTimeframe),
            currentMarketPrice: rawCurrentMarketPrice,
            entryPrice: validatedOrder.entryPrice,
            entryTriggerNote: vetoReason
              ? `${vetoReason}${rawTriggerNote ? ` (${rawTriggerNote})` : ''}`
              : rawTriggerNote,
            stopLoss: rawStopLoss,
            takeProfit1: rawTakeProfit1,
            takeProfit2: String(rawSignalObj.takeProfit2 || '—'),
            takeProfit3: String(rawSignalObj.takeProfit3 || '—'),
            preferredTakeProfit: [1, 2, 3].includes(Number(rawSignalObj.preferredTakeProfit))
              ? (Number(rawSignalObj.preferredTakeProfit) as 1 | 2 | 3)
              : undefined,
            preferredTakeProfitReason: String(rawSignalObj.preferredTakeProfitReason || '').slice(0, 300) || undefined,
            riskRewardRatio: String(rawSignalObj.riskRewardRatio || '1 : 2.0'),
            marketStructure: String(
              rawSignalObj.marketStructure ||
                (isTopDownCrt
                  ? `${macroTf} CRT + ${executionTf} Structure`
                  : 'Price Structure')
            ),
            // Some model streams serialize numeric fields as strings. Accept the
            // canonical field plus common confidence aliases so HOLD results keep
            // their original score through history persistence as well.
            signalConfidence: normalizeSignalConfidence(
              rawSignalObj.signalConfidence ?? rawSignalObj.confidenceScore ?? rawSignalObj.confidence
            ),
            confidenceSummary: String(
              vetoReason
                ? `${macroTf} Dominance Veto · Stand Aside`
                : rawSignalObj.confidenceSummary || 'Technical confluence supplied'
            ),
            technicalRationale: rawRationale.slice(0, 6),
            keyLevels: rawKeyLevels.slice(0, 14),
            invalidationCondition: String(rawSignalObj.invalidationCondition || ''),
            visionVerification,
            auditTrail: collectedAudit,
          };

          sentResult = true;
          sendEvent({
            event: 'result',
            data: signalResult,
          });
        }
      };

      const providerErrors: string[] = [];
      try {
        for (let attempt = 0; attempt < MODEL_CANDIDATES.length; attempt++) {
          if (isAborted() || rejected || sentResult) break;

          const candidate = MODEL_CANDIDATES[attempt];
          activeCandidate = candidate;

          if (attempt > 0) {
            sendEvent({
              event: 'status',
              message: `Retrying verification stream with ${candidate.model}...`,
            });
            await abortableDelay(300, req.signal);
            if (isAborted()) break;
          }

          const attemptController = new AbortController();
          const forwardClientAbort = () => attemptController.abort();
          req.signal.addEventListener('abort', forwardClientAbort, { once: true });

          const attemptStartedAt = Date.now();
          let firstTextAt: number | null = null;
          let receivedChars = 0;
          let parsedObjectCount = 0;
          let lastParsedEvent = 'none';
          let iteratorEnded = false;
          let trailingBufferChars = 0;
          let cloudflareStreamMeta: { finishReason: string | null; sawDoneMarker: boolean; responseId: string | null; responseModel: string | null; completionTokens: number | null } | null = null;

          try {
            let buffer = '';
            let receivedAnyText = false;

            const textPieceIterator: AsyncIterator<string> = (async function* () {
              let connectTimer: ReturnType<typeof setTimeout> | null = null;
              const multimodalParts: Array<Record<string, string>> = imagePartsWithLabels.map((item) => ({
                type: 'input_image',
                image_url: `data:${item.part.inlineData.mimeType};base64,${item.part.inlineData.data}`,
                detail: 'high',
              }));
              multimodalParts.push({ type: 'input_text', text: promptText });

              const streamPromise =
                candidate.provider === 'cloudflare'
                  ? createCloudflareVisionStream({ model: candidate.model, instructions: systemInstruction, input: [{ role: 'user', content: multimodalParts }], signal: attemptController.signal, maxOutputTokens: 12000, onStreamDiagnostics: (metadata) => { cloudflareStreamMeta = metadata; } })
                  : candidate.provider === 'gemini-hydrogen'
                  ? createGeminiHydrogenStream({
                      instructions: systemInstruction,
                      input: [{ role: 'user', content: multimodalParts }],
                      signal: attemptController.signal,
                    })
                  : candidate.provider === 'gemini'
                  ? createGeminiFallbackStream({
                      instructions: systemInstruction,
                      input: [{ role: 'user', content: multimodalParts }],
                      signal: attemptController.signal,
                    })
                  : candidate.provider === 'xkiro'
                  ? createXkiroChatStream({ model: candidate.model, instructions: systemInstruction, input: [{ role: 'user', content: multimodalParts }], signal: attemptController.signal, maxOutputTokens: 12000 })
                  : createOpenAIResponseStream({
                      model: candidate.model,
                      instructions: systemInstruction,
                      input: [{ role: 'user', content: multimodalParts }],
                      reasoningEffort: 'medium',
                      maxOutputTokens: 12000,
                      signal: attemptController.signal,
                      gptTimeoutMs: candidate.firstChunkTimeoutMs,
                    });

              const responseStream = await Promise.race([
                streamPromise,
                new Promise<never>((_, reject) => {
                  connectTimer = setTimeout(() => {
                    attemptController.abort();
                    reject(
                      new Error(
                        `MODEL_TIMEOUT: ${candidate.model} did not respond within ${candidate.firstChunkTimeoutMs}ms.`
                      )
                    );
                  }, candidate.firstChunkTimeoutMs);
                }),
              ]).finally(() => {
                if (connectTimer) clearTimeout(connectTimer);
              });

              for await (const chunk of responseStream) {
                const textChunk =
                  typeof chunk === 'string'
                    ? chunk
                    : chunk && typeof (chunk as { text?: unknown }).text === 'string'
                    ? (chunk as { text: string }).text
                    : '';
                if (textChunk) {
                  yield textChunk;
                }
              }
            })()[Symbol.asyncIterator]();

            while (!isAborted()) {
              const timeoutWindow = receivedAnyText
                ? candidate.stallTimeoutMs
                : candidate.firstChunkTimeoutMs;

              const { value: textPiece, done } = await nextChunkWithTimeout(
                textPieceIterator,
                timeoutWindow,
                () => attemptController.abort()
              );

              if (done) {
                iteratorEnded = true;
                break;
              }
              if (isAborted()) break;
              if (!textPiece) continue;

              receivedAnyText = true;
              if (firstTextAt === null) firstTextAt = Date.now();
              receivedChars += textPiece.length;
              buffer += textPiece;

              const { objects, remainder } = drainStreamBuffer(buffer, false);
              buffer = remainder;
              parsedObjectCount += objects.length;

              for (const parsedObj of objects) {
                lastParsedEvent = String(parsedObj.event || (parsedObj.signalType ? 'signal' : 'unlabelled-object'));
                handleParsedObject(parsedObj);
              }

              if (rejected || sentResult || isAborted()) {
                break;
              }
            }

            if (!isAborted() && !rejected && !sentResult && buffer.trim()) {
              trailingBufferChars = buffer.length;
              const { objects } = drainStreamBuffer(buffer, true);
              parsedObjectCount += objects.length;
              for (const parsedObj of objects) {
                lastParsedEvent = String(parsedObj.event || (parsedObj.signalType ? 'signal' : 'unlabelled-object'));
                handleParsedObject(parsedObj);
              }
            }

            if (rejected || sentResult || isAborted()) {
              break;
            }

            const elapsedMs = Date.now() - attemptStartedAt;
            const firstTextMs = firstTextAt === null ? null : firstTextAt - attemptStartedAt;
            const diagnostic = {
              provider: candidate.provider,
              model: candidate.model,
              elapsedMs,
              firstTextMs,
              receivedChars,
              parsedObjectCount,
              lastParsedEvent,
              iteratorEnded,
              trailingBufferChars,
              ...(cloudflareStreamMeta ? { cloudflareStreamMeta } : {}),
              approved: approvalSent,
              emittedSteps: Array.from(emittedSteps),
              rejected,
              sentResult,
            };
            console.warn('[TraceFX Analyze] Provider stream ended without a final signal', diagnostic);
            const detail = `[${candidate.provider.toUpperCase()} · ${candidate.model}] MODEL_STREAM_ENDED_EARLY: stream ended after ${Math.round(elapsedMs / 1000)}s; first text ${firstTextMs === null ? 'not received' : Math.round(firstTextMs / 1000) + 's'}; ${receivedChars} characters; ${parsedObjectCount} JSON objects; last event ${lastParsedEvent}; ${trailingBufferChars} unfinished buffer characters.`;
            providerErrors.push(detail);
            lastError = new Error(detail);
            if (attempt < MODEL_CANDIDATES.length - 1) {
              continue;
            }
          } catch (attemptErr: unknown) {
            if (isAborted()) break;
            const elapsedMs = Date.now() - attemptStartedAt;
            console.warn('[TraceFX Analyze] Provider stream attempt failed', {
              provider: candidate.provider,
              model: candidate.model,
              elapsedMs,
              firstTextMs: firstTextAt === null ? null : firstTextAt - attemptStartedAt,
              receivedChars,
              parsedObjectCount,
              lastParsedEvent,
              iteratorEnded,
              trailingBufferChars,
              error: formatCleanErrorMessage(attemptErr),
            });
            const detail = formatCleanErrorMessage(attemptErr);
            const providerDetail = `[${candidate.provider.toUpperCase()} · ${candidate.model}] ${detail}`;
            providerErrors.push(providerDetail);
            lastError = new Error(providerDetail);

            if (
              isRetryableModelError(attemptErr) &&
              attempt < MODEL_CANDIDATES.length - 1
            ) {
              continue;
            }
            break;
          } finally {
            req.signal.removeEventListener('abort', forwardClientAbort);
          }
        }

        if (!isAborted() && !rejected && !sentResult) {
          sendEvent({
            event: 'error',
            message: providerErrors.length > 0
              ? providerErrors.join("\\n\\n")
              : formatCleanErrorMessage(lastError),
          });
        }
      } finally {
        if (!clientCancelled) {
          try {
            controller.close();
          } catch {
            // Stream already closed
          }
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
