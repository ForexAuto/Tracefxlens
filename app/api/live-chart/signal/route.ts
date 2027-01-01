import { NextRequest, NextResponse } from 'next/server';
import { createOpenAIResponseStream, OPENAI_ASTRA_MODEL, OPENAI_SOL_MODEL, hasOpenAIApiKey } from '@/lib/openai';
import { createGeminiFallbackStream, hasGeminiApiKey } from '@/lib/gemini';
import { createCloudflareVisionStream, hasCloudflareCredentials } from '@/lib/cloudflare-ai';
import { createXkiroChatStream, hasXkiroApiKey, XKIRO_QWEN_MAX_MODEL } from '@/lib/xkiro';
import { analyzeMarketStructure, type MarketCandle } from '@/lib/live-market-structure';
import { analyzeSupplyDemand, type StrategyMode } from '@/lib/live-supply-demand';
import {
  computeThesisTransition,
  MAX_RECENT_CHECKS,
  MAX_WATCH_LEVELS,
  type MonitorCheckSummary,
  type MonitorThesis,
  type MonitorThesisBias,
  type MonitorThesisStatus,
  type MonitorThesisTransition,
  type MonitorWatchCondition,
  type MonitorWatchLevel,
} from '@/lib/live-market-monitor';
import {
  buildMacroNewsContext,
  buildReferenceLevelsContext,
  buildSessionContext,
  buildVolatilityContext,
  getPairPrecision,
  trimStructureFindings,
} from '@/lib/live-signal-context';
import { isSupportedMarketPair, type TradingSignalResponse } from '@/lib/trading-data';
import { normalizeAndValidateOrderType, normalizeSignalType } from '@/lib/signal-sanitizer';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const TIMEFRAME_MS: Record<string, number> = {
  M1: 60_000, M5: 300_000, M15: 900_000, M30: 1_800_000,
  H1: 3_600_000, H4: 14_400_000, D1: 86_400_000,
};
const MODEL_CODES = ['GH', 'GS', 'GA', 'GM', 'QW', 'QM'] as const;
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

const VALID_BIASES = new Set<MonitorThesisBias>(['Bullish', 'Bearish', 'Neutral']);
const VALID_THESIS_STATUSES = new Set<MonitorThesisStatus>([
  'waiting',
  'holding',
  'progressing',
  'invalidated',
  'bias_flipped',
  'fulfilled',
]);
const VALID_WATCH_CONDITIONS = new Set<MonitorWatchCondition>([
  'cross_above',
  'cross_below',
  'touch',
]);

function normalizeBias(value: unknown, fallback: MonitorThesisBias = 'Neutral'): MonitorThesisBias {
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower.includes('bull') || lower.includes('demand')) return 'Bullish';
    if (lower.includes('bear') || lower.includes('supply')) return 'Bearish';
    if (lower.includes('neut') || lower.includes('rang') || lower.includes('balanc')) return 'Neutral';
  }
  return VALID_BIASES.has(fallback) ? fallback : 'Neutral';
}

function normalizeThesisStatus(value: unknown, fallback: MonitorThesisStatus = 'waiting'): MonitorThesisStatus {
  if (typeof value === 'string') {
    const norm = value.trim().toLowerCase().replace(/[\s-]+/g, '_') as MonitorThesisStatus;
    if (VALID_THESIS_STATUSES.has(norm)) return norm;
  }
  return fallback;
}

function parseWatchLevels(raw: unknown, currentPrice: number): MonitorWatchLevel[] {
  if (!Array.isArray(raw)) return [];
  const levels: MonitorWatchLevel[] = [];
  for (let i = 0; i < raw.length && levels.length < MAX_WATCH_LEVELS; i++) {
    const item = raw[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') continue;
    const priceNum = Number(String(item.price ?? '').replace(/[^0-9.-]/g, ''));
    if (!Number.isFinite(priceNum) || priceNum <= 0) continue;
    // Reject absurdly distant hallucinated levels (> 25% away)
    if (currentPrice > 0 && Math.abs(priceNum - currentPrice) / currentPrice > 0.25) continue;
    const rawCond = typeof item.condition === 'string'
      ? item.condition.trim().toLowerCase().replace(/[\s-]+/g, '_')
      : 'touch';
    const condition: MonitorWatchCondition = VALID_WATCH_CONDITIONS.has(rawCond as MonitorWatchCondition)
      ? rawCond as MonitorWatchCondition
      : 'touch';
    const label = cleanText(item.label, `${condition} level`).slice(0, 64);
    levels.push({
      id: `wl-${priceNum.toFixed(5)}-${condition}`,
      price: priceNum,
      condition,
      label,
      triggered: false,
    });
  }
  return levels;
}

interface IncomingMonitorContext {
  phase: 'initial' | 'follow_up';
  triggerReason: string;
  previousThesis: MonitorThesis | null;
  recentChecks: MonitorCheckSummary[];
}

function parseMonitorContext(raw: unknown): IncomingMonitorContext | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const phase: 'initial' | 'follow_up' = obj.phase === 'follow_up' ? 'follow_up' : 'initial';
  const triggerReason = cleanText(obj.triggerReason, phase === 'initial' ? 'Opening monitor baseline' : 'Scheduled review').slice(0, 140);
  let previousThesis: MonitorThesis | null = null;
  if (phase === 'follow_up' && obj.previousThesis && typeof obj.previousThesis === 'object') {
    const pt = obj.previousThesis as Record<string, unknown>;
    previousThesis = {
      revision: Number.isFinite(Number(pt.revision)) ? Math.max(1, Math.round(Number(pt.revision))) : 1,
      openedAt: Number.isFinite(Number(pt.openedAt)) ? Number(pt.openedAt) : Date.now(),
      updatedAt: Number.isFinite(Number(pt.updatedAt)) ? Number(pt.updatedAt) : Date.now(),
      checkCount: Number.isFinite(Number(pt.checkCount)) ? Math.max(1, Math.round(Number(pt.checkCount))) : 1,
      bias: normalizeBias(pt.bias, 'Neutral'),
      status: normalizeThesisStatus(pt.status, 'waiting'),
      summary: cleanText(pt.summary, '').slice(0, 320),
      waitingFor: cleanText(pt.waitingFor, '').slice(0, 220),
      deltaNote: cleanText(pt.deltaNote, '').slice(0, 220),
      invalidationPrice: Number.isFinite(Number(pt.invalidationPrice)) && Number(pt.invalidationPrice) > 0
        ? Number(pt.invalidationPrice)
        : null,
      invalidationNote: cleanText(pt.invalidationNote, '').slice(0, 220),
      watchLevels: Array.isArray(pt.watchLevels) ? pt.watchLevels.slice(0, MAX_WATCH_LEVELS) as MonitorWatchLevel[] : [],
    };
  }
  const recentChecks: MonitorCheckSummary[] = Array.isArray(obj.recentChecks)
    ? (obj.recentChecks as Record<string, unknown>[]).slice(-MAX_RECENT_CHECKS).map((item) => ({
        timestamp: Number.isFinite(Number(item.timestamp)) ? Number(item.timestamp) : Date.now(),
        source: (item.source === 'initial' || item.source === 'watch_level' || item.source === 'event' || item.source === 'candle_close')
          ? item.source
          : 'candle_close',
        triggerReason: cleanText(item.triggerReason, '').slice(0, 120),
        price: Number.isFinite(Number(item.price)) ? Number(item.price) : 0,
        verdict: item.verdict === 'BUY' || item.verdict === 'SELL' ? item.verdict : 'HOLD',
        bias: normalizeBias(item.bias, 'Neutral'),
        thesisStatus: normalizeThesisStatus(item.thesisStatus, 'waiting'),
        note: cleanText(item.note, '').slice(0, 180),
      }))
    : [];
  return { phase, triggerReason, previousThesis, recentChecks };
}

function buildMonitorPromptAppendix(monitorContext: IncomingMonitorContext): string[] {
  const lines = [
    '',
    'STATEFUL CONTINUOUS MONITORING MODE:',
    monitorContext.phase === 'initial'
      ? 'This is the OPENING BASELINE analysis when the trader activated continuous monitoring. Establish a clear, disciplined thesis, define your invalidation price, state exactly what confirmation you are waiting for, and provide up to 4 actionable numeric watchLevels that should wake you up next.'
      : `This is a FOLLOW-UP thesis review (wake trigger: "${monitorContext.triggerReason}"). Carry forward your previousThesis and recentChecks below. Compare current price/evidence directly against your prior plan. Do NOT flip bias arbitrarily without clear invalidation or structural confirmation. Explain exactly what changed since the last check in deltaNote, update status ("waiting", "holding", "progressing", "invalidated", "bias_flipped", or "fulfilled"), and refresh watchLevels for the next wake-up.`,
    'Include one extra key in your JSON output named "monitorThesis" with shape:',
    '{ "bias": "Bullish" | "Bearish" | "Neutral", "status": "waiting" | "holding" | "progressing" | "invalidated" | "bias_flipped" | "fulfilled", "summary": "1-2 concise sentences", "waitingFor": "exact confirmation or level you are waiting for", "deltaNote": "what changed since the previous check (or opening baseline note)", "invalidationPrice": number | null, "invalidationNote": "short invalidation condition", "watchLevels": [{ "price": number, "condition": "cross_above" | "cross_below" | "touch", "label": "short label (max 45 chars)" }] }',
    'Rules for watchLevels: maximum 4 levels, numeric prices only near current market structure/zones (e.g. proximal zone edge, swing high/low, invalidation level). Never invent distant prices.',
  ];
  if (monitorContext.phase === 'follow_up' && monitorContext.previousThesis) {
    lines.push(
      `previousThesis: ${JSON.stringify(monitorContext.previousThesis)}`,
      `recentChecks: ${JSON.stringify(monitorContext.recentChecks)}`,
    );
  }
  return lines;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const pair = typeof body.pair === 'string' ? body.pair.trim().toUpperCase() : '';
    const timeframe = typeof body.timeframe === 'string' ? body.timeframe.trim().toUpperCase() : '';
    const requestedModel = body.selectedModel === 'FB' ? 'GH' : body.selectedModel;
    const selectedModel: ModelCode = MODEL_CODES.includes(requestedModel) ? requestedModel : 'GH';
    const strategyMode: StrategyMode = body.strategyMode === 'snd' ? 'snd' : 'ms';
    const monitorContext = parseMonitorContext(body.monitorContext);
    if (!isSupportedMarketPair(pair) || !TIMEFRAME_MS[timeframe]) {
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

    const nowMs = Date.now();
    const decimals = getPairPrecision(pair);
    const last = candles[candles.length - 1];
    const ageMs = Math.max(0, nowMs - last.timestamp);
    const stale = ageMs > TIMEFRAME_MS[timeframe] * 3;
    const recentCandles = candles.slice(-80);

    const sessionContext = buildSessionContext(nowMs, pair);
    const volatilityContext = buildVolatilityContext(candles, decimals);
    const referenceLevels = buildReferenceLevelsContext(candles, decimals);
    const newsContext = await buildMacroNewsContext(pair, nowMs);

    const round = (val: number) => Number(val.toFixed(decimals));
    let prompt: string;
    let instructions: string;
    let defaultBiasLabel = 'Range';

    if (strategyMode === 'snd') {
      const snd = analyzeSupplyDemand(candles);
      if (!snd || snd.candleCount < 20) {
        return NextResponse.json({ error: 'There is not enough market history to evaluate Supply & Demand zones.' }, { status: 400 });
      }
      defaultBiasLabel = snd.bias;
      const serializeZone = (z: (typeof snd.zones)[number]) => ({
        kind: z.kind,
        isFlip: Boolean(z.isFlip),
        originSide: z.originSide ?? null,
        flippedAtTimestamp: z.flippedAtTimestamp ? new Date(z.flippedAtTimestamp).toISOString() : null,
        pattern: z.pattern,
        category: z.category,
        state: z.state,
        touchCount: z.touchCount,
        strength: z.strength,
        proximal: round(z.proximal),
        distal: round(z.distal),
        midPrice: round(z.midPrice),
        baseCandleCount: z.baseCandleCount,
        departureAtrMultiple: z.departureAtrMultiple,
        zoneHeightAtr: z.zoneHeightAtr,
        distanceFromPrice: round(z.distanceFromPrice),
        departureTimestamp: new Date(z.departureTimestamp).toISOString(),
        accomplishment: {
          label: z.accomplishment.label,
          brokeOpposingZone: z.accomplishment.brokeOpposingZone,
          brokeSwing: z.accomplishment.brokeSwing,
          brokenSwingPrice: z.accomplishment.brokenSwingPrice !== null ? round(z.accomplishment.brokenSwingPrice) : null,
          brokenZonePattern: z.accomplishment.brokenZonePattern,
        },
        latestConfirmation: z.latestConfirmation
          ? {
              kind: z.latestConfirmation.kind,
              label: z.latestConfirmation.label,
              price: round(z.latestConfirmation.price),
              timestamp: new Date(z.latestConfirmation.timestamp).toISOString(),
            }
          : null,
        oddsScore: z.oddsScore,
      });
      const supplyDemandContext = {
        bias: snd.bias,
        curveLocation: snd.curveLocation,
        curvePercentile: snd.curvePercentile,
        zoneCount: snd.zoneCount,
        demandCount: snd.demandCount,
        supplyCount: snd.supplyCount,
        freshCount: snd.freshCount,
        testedCount: snd.testedCount,
        flipCount: snd.flipCount,
        accomplishedCount: snd.accomplishedCount,
        confirmedCount: snd.confirmedCount,
        roomToSupplyAtr: snd.roomToSupplyAtr,
        roomToDemandAtr: snd.roomToDemandAtr,
        nearestDemand: snd.nearestDemand ? serializeZone(snd.nearestDemand) : null,
        nearestSupply: snd.nearestSupply ? serializeZone(snd.nearestSupply) : null,
        activeZones: snd.zones.slice(0, 12).map(serializeZone),
        flipZones: snd.flipZones.slice(0, 6).map(serializeZone),
      };

      prompt = [
        'Generate exactly one discretionary trading signal using a pure Supply & Demand (S&D) strategy from the supplied OHLC dataset, active unbroken Demand/Supply zones (RBR, DBD, RBD, DBR), zone accomplishments, Flip/Swap zones (broken Demand turned Supply and broken Supply turned Demand), in-zone confirmation triggers, curve posture, volatility regime, daily/weekly UTC reference levels, session context, and High-impact USD news context.',
        'Do NOT apply ICT/BOS/FVG/Order Block terminology or rules here; evaluate strictly through Supply & Demand mechanics (base tightness, departure strength, freshness vs test count, accomplishment breaking opposing zones/swings, flip/swap zones, in-zone confirmations, distal invalidation, curve location, and opposing-zone profit margin).',
        'The recentCandles array is chronological, newest last, trimmed to the latest 80 broker-aggregated mid-price candles for focus. Zones, flip zones, accomplishments, confirmations, curve, volatility, and daily/weekly levels were computed across the full loaded candle window. Broken regular zones that remain valid after swapping sides appear inside flipZones with isFlip: true.',
        'Only the supplied timeframe is available; do not invent data, spreads, non-USD news, or higher-timeframe bias/confirmation.',
        'Prioritize fresh untouched zones (touchCount 0) over tested zones, strong departures (departureAtrMultiple >= 2.0) over standard ones, and accomplished zones (accomplishment.label "Zone + Swing", "Broke zone", or "Broke swing") over unaccomplished bases. Use oddsScore (0–10, Grade A/B/C) as a transparent ranking guide across freshness, departure, base count, accomplishment, curve alignment, and room/confirmation—never as a blind auto-entry. Prefer buying Demand low on the curve (curveLocation "Low") and selling Supply high on the curve (curveLocation "High").',
        'Weigh flipZones: a fresh Flip Demand (former Supply broken upward) or Flip Supply (former Demand broken downward) acts as an active role-reversal reaction shelf. Place stop loss beyond the flip zone distal edge when trading a flip setup.',
        'Weigh latestConfirmation on active and flip zones ("Rejection" wick, "Engulfing" candle, or "Micro CHoCH" reaction inside/off the zone). When price is currently inside or just reacted off a zone WITH a fresh confirmation, a MARKET or tight confirmation entry may be warranted. When a zone is fresh and untouched with no confirmation yet, prefer a pending LIMIT order at proximal or HOLD if risk/reward is tight.',
        'Check profit margin: avoid buying directly into a fresh Supply wall or Flip Supply (low roomToSupplyAtr) or selling directly into a fresh Demand wall or Flip Demand (low roomToDemandAtr). If risk/reward to the opposing zone is squeezed, return HOLD.',
        'For Demand buys, place stopLoss beyond the Demand distal boundary (respecting slBuffer035xAtr breathing room). For Supply sells, place stopLoss beyond the Supply distal boundary.',
        'Weigh sessionContext: during FX weekend closure or rollover/illiquid windows, prefer HOLD. During Asian session, watch for range-bound false breakouts on non-JPY/AUD pairs.',
        'Weigh newsContext: if imminentHighImpactRisk is true (High-impact USD release within -15m to +60m), strongly prefer HOLD or demand post-release confirmation. Mention unavailability if calendar status is unavailable.',
        'Weigh referenceLevels (Current Day Open/High/Low, PDH/PDL, Weekly Open, PWH/PWL) when present as additional reaction levels. Do not invent any reference level marked null.',
        'Only BUY or SELL when there is a clean, actionable Supply & Demand setup with sufficient opposing-zone room. Otherwise return HOLD. Prefer HOLD over forcing a trade.',
        'For BUY: stopLoss < entryPrice < TP1 < TP2 < TP3. For SELL: stopLoss > entryPrice > TP1 > TP2 > TP3.',
        'Choose orderType explicitly: MARKET, BUY_LIMIT, SELL_LIMIT, BUY_STOP, or SELL_STOP. MARKET entryPrice must equal currentMarketPrice exactly. Pending entries must be on the correct side of current price (e.g. BUY_LIMIT at a Demand/Flip Demand proximal below price, SELL_LIMIT at a Supply/Flip Supply proximal above price).',
        'Targets must be grounded in opposing Supply/Demand/Flip proximals, PDH/PDL, or visible reaction levels—not arbitrary round numbers.',
        'Provide a confidence score from 1 to 99 representing S&D zone quality, accomplishment, confirmation, and confluence—not win probability. If HOLD, confidence should generally be 1–55.',
        'Select preferredTakeProfit as 1, 2, or 3 and explain why. For HOLD, use null and an empty reason.',
        'Return ONLY one valid JSON object with keys: signalType, orderType, signalConfidence, currentMarketPrice, entryPrice, stopLoss, takeProfit1, takeProfit2, takeProfit3, preferredTakeProfit, preferredTakeProfitReason, riskRewardRatio, marketStructure, confidenceSummary, technicalRationale (array of 3–6 strings), entryTriggerNote, invalidationCondition, keyLevels (array of {label,price,role}). Put the S&D curve/zone/flip/confirmation summary in marketStructure.',
        'For HOLD, use currentMarketPrice for currentMarketPrice and entryPrice; use em dash for stopLoss and all targets; orderType NONE; riskRewardRatio N/A. Explain what confirmation or price location is missing.',
        '',
        JSON.stringify({
          strategyMode: 'Supply & Demand',
          pair, timeframe, currentMarketPrice: last.close,
          latestCandleTimestamp: new Date(last.timestamp).toISOString(),
          dataAgeSeconds: Math.round(ageMs / 1000), dataStale: stale,
          totalAnalyzedCandles: candles.length,
          recentCandleCountSent: recentCandles.length,
          sessionContext,
          newsContext,
          volatilityContext,
          referenceLevels,
          supplyDemandContext,
          recentCandles,
        }),
        ...(monitorContext ? buildMonitorPromptAppendix(monitorContext) : []),
      ].join('\n');

      instructions = 'You are TraceFX Lens Supply & Demand analyst. Evaluate strictly via Supply & Demand rules: base-and-departure patterns (RBR, DBD, RBD, DBR), zone accomplishment (opposing zone and swing breaks), flip/swap zones, in-zone confirmations (Rejection wick, Engulfing, Micro CHoCH), freshness, curve location, and opposing-zone room. Do not invent higher-timeframe bias. If data is stale, liquidity is closed/thin, High-impact news is imminent, or profit margin is squeezed, return HOLD. Output strict JSON only.';
    } else {
      const structure = analyzeMarketStructure(candles);
      if (!structure || structure.candleCount < 30) {
        return NextResponse.json({ error: 'There is not enough market history to evaluate structure.' }, { status: 400 });
      }
      defaultBiasLabel = `${structure.bias} structure`;
      const deterministicStructure = trimStructureFindings(
        structure,
        last.close,
        decimals,
        volatilityContext?.atr14,
      );

      prompt = [
        'Generate exactly one discretionary trading signal from the supplied live OHLC dataset, curated active structure audit, volatility regime, daily/weekly UTC reference levels, session context, and High-impact USD news context.',
        'The recentCandles array is chronological, newest last, trimmed to the latest 80 broker-aggregated mid-price candles for focus. Structure, volatility, and daily/weekly levels were computed across the full loaded candle window.',
        'Treat deterministic findings as evidence, not as automatic entries. Independently inspect price sequence, swing vs. internal structure (structureTier), displacement, liquidity, active zones, and the active dealingRange (Premium/Equilibrium/Discount + OTE 62%–79%).',
        'Do not invent data, spreads, non-USD news, or higher-timeframe information. Only the supplied timeframe is available; do not claim multi-timeframe bias or confirmation.',
        'Weigh sessionContext: during FX weekend closure or rollover/illiquid windows, prefer HOLD. During Asian session, watch for range-bound false breakouts on non-JPY/AUD pairs.',
        'Weigh newsContext: if imminentHighImpactRisk is true (High-impact USD release within -15m to +60m), strongly prefer HOLD or demand post-release confirmation. Mention unavailability if calendar status is unavailable.',
        'Weigh referenceLevels (Current Day Open/High/Low, PDH/PDL, Weekly Open, PWH/PWL) when present as institutional liquidity magnets and rejection areas. Do not invent any reference level marked null.',
        'Use volatilityContext (Wilder ATR(14), regime, slBuffer035xAtr) and protectedHigh/protectedLow to place stop-loss beyond genuine structural invalidation—avoid unrealistically tight stops during Expanding regimes.',
        'A BOS or CHoCH alone is not an entry. An FVG/IFVG/Order Block/Breaker Block/BPR alone is not an entry. Distinguish swing breaks (bias-defining) from internal breaks (pullbacks/entries). Prioritize high signalScore zones, obOverlap, polarity flips (IFVG, Breaker Block), and zones showing latestConfirmation (Rejection wick, Engulfing, Micro CHoCH). Use meanThreshold (50% midpoint) to refine OB/Breaker entries carefully.',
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
        ...(monitorContext ? buildMonitorPromptAppendix(monitorContext) : []),
      ].join('\n');

      instructions = 'You are TraceFX Lens signal analyst. Be conservative, price-precise and internally consistent. Do not fabricate evidence or higher-timeframe bias. If data is stale, liquidity is closed/thin, High-impact news is imminent, or the setup is unclear, return HOLD. Output strict JSON only.';
    }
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
    } else if (selectedModel === 'GH') {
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
      marketStructure: cleanText(raw.marketStructure, defaultBiasLabel),
      confidenceSummary: cleanText(raw.confidenceSummary, 'Confidence reflects setup confluence, not a win-probability estimate.'),
      technicalRationale: rationale.length
        ? rationale
        : [
            strategyMode === 'snd'
              ? 'Signal generated from active Supply & Demand zones and live OHLC context.'
              : 'Signal generated from the latest available OHLC candles and deterministic structure audit.',
          ],
      keyLevels,
      invalidationCondition: cleanText(
        raw.invalidationCondition,
        strategyMode === 'snd'
          ? 'A candle close beyond the zone distal boundary.'
          : 'A close through the structural invalidation level.',
      ),
    };
    let monitorThesis: MonitorThesis | undefined;
    let thesisTransition: MonitorThesisTransition | undefined;
    if (monitorContext) {
      const rawThesis = (raw.monitorThesis && typeof raw.monitorThesis === 'object' && !Array.isArray(raw.monitorThesis))
        ? raw.monitorThesis as Record<string, unknown>
        : {};
      const defaultBias: MonitorThesisBias = signalType === 'BUY'
        ? 'Bullish'
        : signalType === 'SELL'
          ? 'Bearish'
          : normalizeBias(defaultBiasLabel, 'Neutral');
      const nextBias = normalizeBias(rawThesis.bias, defaultBias);
      const defaultStatus: MonitorThesisStatus = signalType !== 'HOLD'
        ? 'fulfilled'
        : monitorContext.phase === 'initial'
          ? 'waiting'
          : 'holding';
      const nextStatus = normalizeThesisStatus(rawThesis.status, defaultStatus);
      const invPriceRaw = Number(String(rawThesis.invalidationPrice ?? '').replace(/[^0-9.-]/g, ''));
      const invalidationPrice =
        Number.isFinite(invPriceRaw) && invPriceRaw > 0 && Math.abs(invPriceRaw - last.close) / last.close <= 0.25
          ? invPriceRaw
          : null;
      const prev = monitorContext.previousThesis;
      const parsedWatches = parseWatchLevels(rawThesis.watchLevels, last.close);
      thesisTransition = computeThesisTransition(prev, nextBias, nextStatus);
      monitorThesis = {
        revision: prev ? prev.revision + 1 : 1,
        openedAt: prev ? prev.openedAt : nowMs,
        updatedAt: nowMs,
        checkCount: prev ? prev.checkCount + 1 : 1,
        bias: nextBias,
        status: thesisTransition === 'bias_flipped' ? 'bias_flipped' : thesisTransition === 'invalidated' ? 'invalidated' : nextStatus,
        summary: cleanText(rawThesis.summary, response.marketStructure).slice(0, 320),
        waitingFor: cleanText(rawThesis.waitingFor, response.entryTriggerNote).slice(0, 220),
        deltaNote: cleanText(
          rawThesis.deltaNote,
          monitorContext.phase === 'initial'
            ? 'Opening baseline thesis established.'
            : 'Reviewed against live price action and active zones.',
        ).slice(0, 220),
        invalidationPrice,
        invalidationNote: cleanText(rawThesis.invalidationNote, response.invalidationCondition).slice(0, 220),
        watchLevels: parsedWatches.length > 0 ? parsedWatches : (prev?.watchLevels.filter((w) => !w.triggered) ?? []),
      };
    }

    return NextResponse.json({
      signal: response,
      strategyMode,
      source:
        strategyMode === 'snd'
          ? 'BiQuote OHLC + TraceFX Supply & Demand engine'
          : 'BiQuote OHLC + TraceFX deterministic structure',
      candleCount: candles.length,
      latestCandleTimestamp: last.timestamp,
      dataAgeSeconds: Math.round(ageMs / 1000),
      ...(monitorThesis ? { monitorThesis, thesisTransition } : {}),
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Signal generation failed.';
    console.error('[live-signal] generation failed', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
