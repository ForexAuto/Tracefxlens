import { NextRequest, NextResponse } from 'next/server';
import { createOpenAIResponseStream, OPENAI_ASTRA_MODEL, OPENAI_SOL_MODEL, hasOpenAIApiKey } from '@/lib/openai';
import { createGeminiFallbackStream, hasGeminiApiKey } from '@/lib/gemini';
import { createCloudflareVisionStream, hasCloudflareCredentials } from '@/lib/cloudflare-ai';
import { createXkiroChatStream, hasXkiroApiKey, XKIRO_QWEN_MAX_MODEL } from '@/lib/xkiro';
import { analyzeMarketStructure, type MarketCandle } from '@/lib/live-market-structure';
import {
  buildMacroNewsContext,
  buildReferenceLevelsContext,
  buildSessionContext,
  buildVolatilityContext,
  getPairPrecision,
  trimStructureFindings,
} from '@/lib/live-signal-context';
import type { TradingSignalResponse } from '@/lib/trading-data';
import { normalizeAndValidateOrderType, normalizeSignalType } from '@/lib/signal-sanitizer';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const TIMEFRAME_MS: Record<string, number> = {
  M1: 60_000, M5: 300_000, M15: 900_000, M30: 1_800_000,
  H1: 3_600_000, H4: 14_400_000, D1: 86_400_000,
};
const MODEL_CODES = ['FB', 'GS', 'GA', 'GM', 'QW', 'QM'] as const;
type ModelCode = typeof MODEL_CODES[number];

function cleanText(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 1200) : fallback;
}
function parseModelJson(raw: string): Record<string, unknown> {
  const cleaned = raw.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The selected model did not return a valid signal object. Please try again.');
  const parsed = JSON.parse(cleaned.slice(start, end + 1));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The model returned an invalid signal object.');
  return parsed as Record<string, unknown>;
}
async function collect(stream: AsyncIterable<string>): Promise<string> {
  let output = '';
  for await (const part of stream) output += part;
  if (!output.trim()) throw new Error('The selected model returned an empty signal response.');
  return output;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const pair = typeof body.pair === 'string' ? body.pair.trim().toUpperCase() : '';
    const timeframe = typeof body.timeframe === 'string' ? body.timeframe.trim().toUpperCase() : '';
    const selectedModel: ModelCode = MODEL_CODES.includes(body.selectedModel) ? body.selectedModel : 'FB';
    if (!/^[A-Z0-9/]{3,16}$/.test(pair) || !TIMEFRAME_MS[timeframe]) {
      return NextResponse.json({ error: 'Choose a supported market pair and timeframe.' }, { status: 400 });
    }
    if (!Array.isArray(body.candles) || body.candles.length < 30) {
      return NextResponse.json({ error: 'At least 30 valid candles are required before generating a signal.' }, { status: 400 });
    }

    const candles: MarketCandle[] = body.candles.slice(-400).map((raw: Record<string, unknown>) => ({
      timestamp: Number(raw.timestamp),
      open: Number(raw.open), high: Number(raw.high), low: Number(raw.low), close: Number(raw.close),
      volume: Number(raw.volume ?? 0),
    }));
    const valid = candles.every((c, i) =>
      Number.isFinite(c.timestamp) && [c.open, c.high, c.low, c.close].every(v => Number.isFinite(v) && v > 0) &&
      c.high >= Math.max(c.open, c.close, c.low) && c.low <= Math.min(c.open, c.close, c.high) &&
      (i === 0 || c.timestamp > candles[i - 1].timestamp)
    );
    if (!valid) return NextResponse.json({ error: 'The chart candle data is invalid or out of order. Refresh the chart and try again.' }, { status: 400 });

    const structure = analyzeMarketStructure(candles);
    if (!structure || structure.candleCount < 30) {
      return NextResponse.json({ error: 'There is not enough market history to evaluate structure.' }, { status: 400 });
    }
    const nowMs = Date.now();
    const decimals = getPairPrecision(pair);
    const last = candles[candles.length - 1];
    const ageMs = Math.max(0, nowMs - last.timestamp);
    const stale = ageMs > TIMEFRAME_MS[timeframe] * 3;
    const recentCandles = candles.slice(-80);

    const sessionContext = buildSessionContext(nowMs, pair);
    const volatilityContext = buildVolatilityContext(candles, decimals);
    const referenceLevels = buildReferenceLevelsContext(candles, decimals);
    const deterministicStructure = trimStructureFindings(structure, last.close, decimals);
    const newsContext = await buildMacroNewsContext(pair, nowMs);

    const prompt = [
      'Generate exactly one discretionary trading signal from the supplied live OHLC dataset, curated active structure audit, volatility regime, daily/weekly UTC reference levels, session context, and High-impact USD news context.',
      'The recentCandles array is chronological, newest last, trimmed to the latest 80 broker-aggregated mid-price candles for focus. Structure, volatility, and daily/weekly levels were computed across the full loaded candle window.',
      'Treat deterministic findings as evidence, not as automatic entries. Independently inspect price sequence, swing context, displacement, liquidity, active zones, and current price location (Premium/Equilibrium/Discount).',
      'Do not invent data, spreads, non-USD news, or higher-timeframe information. Only the supplied timeframe is available; do not claim multi-timeframe bias or confirmation.',
      'Weigh sessionContext: during FX weekend closure or rollover/illiquid windows, prefer HOLD. During Asian session, watch for range-bound false breakouts on non-JPY/AUD pairs.',
      'Weigh newsContext: if imminentHighImpactRisk is true (High-impact USD release within -15m to +60m), strongly prefer HOLD or demand post-release confirmation. Mention unavailability if calendar status is unavailable.',
      'Weigh referenceLevels (Current Day Open/High/Low, PDH/PDL, Weekly Open, PWH/PWL) when present as institutional liquidity magnets and rejection areas. Do not invent any reference level marked null.',
      'Use volatilityContext (Wilder ATR(14), regime, slBuffer035xAtr) to size stop-loss placement beyond genuine invalidation—avoid unrealistically tight stops during Expanding regimes.',
      'A BOS or CHoCH alone is not an entry. An FVG/Order Block/BPR alone is not an entry. Require coherent directional context, liquidity/structure confirmation, a plausible entry trigger, and clear invalidation. Prioritize zones tagged obOverlap or confluenceTier "high" over isolated zones.',
      'Only BUY or SELL when there is a sufficiently clear, actionable setup. Otherwise return HOLD. Prefer HOLD over forcing a trade.',
      'For BUY: stopLoss < entryPrice < TP1 < TP2 < TP3. For SELL: stopLoss > entryPrice > TP1 > TP2 > TP3.',
      'Choose orderType explicitly: MARKET, BUY_LIMIT, SELL_LIMIT, BUY_STOP, or SELL_STOP. MARKET entryPrice must equal currentMarketPrice exactly. Pending entries must be on the correct side of current price.',
      'Targets must be grounded in visible structure, PDH/PDL, equal levels, or active zones—not arbitrary round numbers. Keep stop placement beyond genuine invalidation, not an artificially tight stop.',
      'Provide a confidence score from 1 to 99 that represents setup quality/confluence, not statistical win probability. If HOLD, confidence should generally be 1–55.',
      'Select preferredTakeProfit as 1, 2, or 3 and explain why. For HOLD, use null and an empty reason.',
      'Return ONLY one valid JSON object with keys: signalType, orderType, signalConfidence, currentMarketPrice, entryPrice, stopLoss, takeProfit1, takeProfit2, takeProfit3, preferredTakeProfit, preferredTakeProfitReason, riskRewardRatio, marketStructure, confidenceSummary, technicalRationale (array of 3–6 strings), entryTriggerNote, invalidationCondition, keyLevels (array of {label,price,role}).',
      'For HOLD, use currentMarketPrice for currentMarketPrice and entryPrice; use em dash for stopLoss and all targets; orderType NONE; riskRewardRatio N/A. Explain exactly what confirmation is missing and what would change the bias.',
      '',
      JSON.stringify({
        pair, timeframe, currentMarketPrice: last.close,
        latestCandleTimestamp: new Date(last.timestamp).toISOString(),
        dataAgeSeconds: Math.round(ageMs / 1000), dataStale: stale,
        totalAnalyzedCandles: candles.length,
        recentCandleCountSent: recentCandles.length,
        sessionContext,
        newsContext,
        volatilityContext,
        referenceLevels,
        deterministicStructure,
        recentCandles,
      }),
    ].join('\n');

    const instructions = 'You are TraceFX Lens signal analyst. Be conservative, price-precise and internally consistent. Do not fabricate evidence or higher-timeframe bias. If data is stale, liquidity is closed/thin, High-impact news is imminent, or the setup is unclear, return HOLD. Output strict JSON only.';
    let stream: AsyncIterable<string>;
    let modelRoute: TradingSignalResponse['modelRoute'] = selectedModel;
    if (selectedModel === 'QM') {
      if (!hasXkiroApiKey()) throw new Error('xKiro is not configured. Add XKIRO_API_KEY to the server environment.');
      stream = await createXkiroChatStream({ model: XKIRO_QWEN_MAX_MODEL, input: prompt, instructions, signal: request.signal, maxOutputTokens: 5000 });
    } else if (selectedModel === 'GS' || selectedModel === 'GA') {
      if (!hasOpenAIApiKey()) throw new Error('OpenAI is not configured on the server.');
      stream = await createOpenAIResponseStream({
        model: selectedModel === 'GA' ? OPENAI_ASTRA_MODEL : OPENAI_SOL_MODEL,
        input: prompt, instructions, signal: request.signal,
        reasoningEffort: 'high', maxOutputTokens: 5000,
      });
    } else if (selectedModel === 'FB') {
      if (!hasGeminiApiKey()) throw new Error('Gemini is not configured on the server.');
      stream = await createGeminiFallbackStream({ input: prompt, instructions, signal: request.signal });
    } else {
      if (!hasCloudflareCredentials()) throw new Error('Cloudflare model access is not configured on the server.');
      stream = await createCloudflareVisionStream({
        model: selectedModel === 'GM' ? '@cf/google/gemma-4-26b-a4b-it' : '@cf/qwen/qwen3.8-27b',
        instructions,
        input: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
        signal: request.signal,
        maxOutputTokens: 5000,
      });
    }

    const raw = parseModelJson(await collect(stream));
    let signalType = normalizeSignalType(raw.signalType);
    const currentMarketPrice = last.close.toFixed(pair.includes('JPY') ? 3 : pair.includes('XAU') ? 2 : 5);
    let entryPrice = cleanText(raw.entryPrice, currentMarketPrice);
    let stopLoss = cleanText(raw.stopLoss, '—');
    let takeProfit1 = cleanText(raw.takeProfit1, '—');
    let takeProfit2 = cleanText(raw.takeProfit2, '—');
    let takeProfit3 = cleanText(raw.takeProfit3, '—');
    let orderType = cleanText(raw.orderType, 'NONE').toUpperCase().replace(/[\s-]+/g, '_');
    let executionCategory: TradingSignalResponse['executionCategory'] = 'Stand Aside';
    let geometryError: string | null = null;

    if (stale && signalType !== 'HOLD') geometryError = 'The latest candle is too old for a fresh entry on this timeframe.';
    if (signalType !== 'HOLD' && !geometryError) {
      const validation = normalizeAndValidateOrderType({
        signalType, rawOrderType: orderType, currentMarketPrice,
        entryPrice, stopLoss, takeProfit1, takeProfit2, takeProfit3,
      });
      if (!validation.valid) geometryError = validation.error || 'The proposed entry and risk levels failed validation.';
      else { orderType = validation.orderType; executionCategory = validation.executionCategory; entryPrice = validation.entryPrice; }
    }
    if (geometryError) signalType = 'HOLD';
    if (signalType === 'HOLD') {
      orderType = 'NONE'; executionCategory = 'Stand Aside';
      entryPrice = currentMarketPrice; stopLoss = '—';
      takeProfit1 = '—'; takeProfit2 = '—'; takeProfit3 = '—';
    }

    const rationale = Array.isArray(raw.technicalRationale)
      ? raw.technicalRationale.filter((x: unknown): x is string => typeof x === 'string' && Boolean(x.trim())).slice(0, 6)
      : [];
    if (geometryError) rationale.unshift(geometryError);
    const keyLevels = Array.isArray(raw.keyLevels) ? raw.keyLevels.slice(0, 12).map((level: Record<string, unknown>) => ({
      label: cleanText(level.label, 'Structure level'),
      price: cleanText(level.price, '—'),
      role: cleanText(level.role, 'Structure Break') as TradingSignalResponse['keyLevels'][number]['role'],
    })) : [];

    const preferred = Number(raw.preferredTakeProfit);
    const response: TradingSignalResponse = {
      isValidChart: true,
      modelRoute,
      analysisMode: 'single',
      signalType,
      orderType: signalType === 'HOLD' ? 'NONE' : orderType as TradingSignalResponse['orderType'],
      signalConfidence: signalType === 'HOLD' ? Math.min(55, Math.max(1, Number(raw.signalConfidence) || 35)) : Math.min(99, Math.max(1, Math.round(Number(raw.signalConfidence) || 65))),
      executionCategory,
      detectedPair: pair,
      detectedTimeframe: timeframe,
      currentMarketPrice,
      entryPrice,
      entryTriggerNote: cleanText(raw.entryTriggerNote, signalType === 'HOLD' ? 'Wait for a confirmed structural trigger.' : 'Wait for the stated entry condition.'),
      stopLoss,
      takeProfit1, takeProfit2, takeProfit3,
      preferredTakeProfit: signalType !== 'HOLD' && [1, 2, 3].includes(preferred) ? preferred as 1 | 2 | 3 : undefined,
      preferredTakeProfitReason: signalType !== 'HOLD' ? cleanText(raw.preferredTakeProfitReason, '') : '',
      riskRewardRatio: signalType === 'HOLD' ? 'N/A' : cleanText(raw.riskRewardRatio, 'Review targets'),
      marketStructure: cleanText(raw.marketStructure, structure.bias + ' structure'),
      confidenceSummary: cleanText(raw.confidenceSummary, 'Confidence reflects structural confluence, not a win-probability estimate.'),
      technicalRationale: rationale.length ? rationale : ['Signal generated from the latest available OHLC candles and deterministic structure audit.'],
      keyLevels,
      invalidationCondition: cleanText(raw.invalidationCondition, 'A close through the structural invalidation level.'),
    };
    return NextResponse.json({ signal: response, source: 'BiQuote OHLC + TraceFX deterministic structure', candleCount: candles.length, latestCandleTimestamp: last.timestamp, dataAgeSeconds: Math.round(ageMs / 1000) }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Signal generation failed.';
    console.error('[live-signal] generation failed', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
