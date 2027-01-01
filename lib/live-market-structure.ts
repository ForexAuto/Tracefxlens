export interface MarketCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface StructureSwingPoint {
  timestamp: number;
  price: number;
  kind: 'high' | 'low';
}

export interface StructureZoneConfirmation {
  kind: 'rejection' | 'engulfing' | 'micro_choch';
  label: 'Rejection wick' | 'Engulfing' | 'Micro CHoCH';
  timestamp: number;
  price: number;
}

export interface StructureDealingRange {
  high: number;
  low: number;
  equilibrium: number;
  oteLow: number;
  oteHigh: number;
  location: 'Premium' | 'Equilibrium' | 'Discount';
  percentile: number;
  inOte: boolean;
}

export interface StructureFinding {
  kind:
    | 'BOS'
    | 'CHoCH'
    | 'Liquidity sweep'
    | 'FVG'
    | 'IFVG'
    | 'BPR'
    | 'Order Block'
    | 'Breaker Block'
    | 'Equal highs'
    | 'Equal lows';
  direction: 'Bullish' | 'Bearish' | 'Neutral';
  structureTier?: 'swing' | 'internal';
  price?: number;
  zoneHigh?: number;
  zoneLow?: number;
  meanThreshold?: number;
  startTimestamp?: number;
  mitigated?: boolean;
  mitigatedAtTimestamp?: number;
  zoneState?: 'fresh' | 'touched' | 'partial' | 'filled' | 'invalidated';
  touchCount?: number;
  latestConfirmation?: StructureZoneConfirmation | null;
  invertedFrom?: 'Bullish' | 'Bearish';
  quality?: 'tiny' | 'small' | 'standard' | 'strong';
  gapAtr?: number;
  displacement?: number;
  structuralContext?: boolean;
  obOverlap?: boolean;
  confluenceTier?: 'high' | 'medium' | 'standard';
  signalScore?: number;
  wickPrice?: number;
  detail: string;
  timestamp?: number;
}

export interface MarketStructureSnapshot {
  bias: 'Bullish' | 'Bearish' | 'Range';
  internalBias: 'Bullish' | 'Bearish' | 'Range';
  lastPrice: number;
  lastTimestamp: number;
  swingHigh: number | null;
  swingLow: number | null;
  protectedHigh: number | null;
  protectedLow: number | null;
  dealingRange: StructureDealingRange | null;
  swingPoints: StructureSwingPoint[];
  findings: StructureFinding[];
  candleCount: number;
}

type ZoneState = 'fresh' | 'touched' | 'partial' | 'filled' | 'invalidated';
type BreakDirection = 'Bullish' | 'Bearish';

const SWING_PIVOT_LOOKBACK = 5;
const INTERNAL_PIVOT_LOOKBACK = 2;
const SWEEP_LOOKBACK_BARS = 60;
const EQ_LEVEL_LOOKBACK_BARS = 120;
const MAX_BPR_SEPARATION_BARS = 30;
const MAX_OB_SEARCH_BARS = 8;
const ROLLING_WINDOW_BARS = 200;

function computeRollingAtr(candles: MarketCandle[], period = 14): number[] {
  const atr: number[] = new Array(candles.length).fill(0);
  let rollingSum = 0;
  const trs: number[] = new Array(candles.length).fill(0);
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const prev = i > 0 ? candles[i - 1] : c;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prev.close),
      Math.abs(c.low - prev.close),
    );
    trs[i] = tr;
    rollingSum += tr;
    if (i >= period) rollingSum -= trs[i - period];
    const count = Math.min(i + 1, period);
    atr[i] = rollingSum / count;
  }
  return atr;
}

function findConfirmedPivots(
  candles: MarketCandle[],
  lookback: number,
): StructureSwingPoint[] {
  const pivots: StructureSwingPoint[] = [];
  for (let i = lookback; i < candles.length - lookback; i++) {
    const c = candles[i];
    let isHigh = true;
    let isLow = true;
    for (let k = 1; k <= lookback; k++) {
      const left = candles[i - k];
      const right = candles[i + k];
      if (!(c.high > left.high && c.high >= right.high)) isHigh = false;
      if (!(c.low < left.low && c.low <= right.low)) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) pivots.push({ timestamp: c.timestamp, price: c.high, kind: 'high' });
    if (isLow) pivots.push({ timestamp: c.timestamp, price: c.low, kind: 'low' });
  }
  return pivots;
}

function evaluateZoneState(
  candles: MarketCandle[],
  startIndex: number,
  direction: BreakDirection,
  zoneLow: number,
  zoneHigh: number,
): { state: ZoneState; inversionIndex?: number; mitigationIndex?: number; touchCount: number } {
  let state: ZoneState = 'fresh';
  let inversionIndex: number | undefined;
  let mitigationIndex: number | undefined;
  let touchCount = 0;
  let insidePrev = false;
  const midTolerance = (zoneHigh - zoneLow) * 1e-6;

  for (let i = startIndex + 1; i < candles.length; i++) {
    const c = candles[i];
    const overlapped = c.high >= zoneLow && c.low <= zoneHigh;

    if (direction === 'Bullish') {
      if (c.close < zoneLow) {
        state = 'invalidated';
        inversionIndex = i;
        break;
      }
      if (overlapped && !insidePrev) touchCount++;
      if (c.low <= zoneLow) {
        state = 'filled';
        mitigationIndex = i;
        break;
      } else if (c.low < zoneHigh - midTolerance) {
        if (state === 'fresh' || state === 'touched') state = 'partial';
      } else if (c.low <= zoneHigh) {
        if (state === 'fresh') state = 'touched';
      }
    } else {
      if (c.close > zoneHigh) {
        state = 'invalidated';
        inversionIndex = i;
        break;
      }
      if (overlapped && !insidePrev) touchCount++;
      if (c.high >= zoneHigh) {
        state = 'filled';
        mitigationIndex = i;
        break;
      } else if (c.high > zoneLow + midTolerance) {
        if (state === 'fresh' || state === 'touched') state = 'partial';
      } else if (c.high >= zoneLow) {
        if (state === 'fresh') state = 'touched';
      }
    }

    insidePrev = overlapped;
  }

  return { state, inversionIndex, mitigationIndex, touchCount };
}

function detectZoneConfirmation(
  candles: MarketCandle[],
  startIndex: number,
  direction: BreakDirection,
  zoneLow: number,
  zoneHigh: number,
): StructureZoneConfirmation | null {
  let latest: StructureZoneConfirmation | null = null;
  let lastTouchIdx = -1;
  let microRefPrice: number | null = null;

  for (let i = startIndex + 1; i < candles.length; i++) {
    const c = candles[i];
    const overlapped = c.high >= zoneLow && c.low <= zoneHigh;
    const range = Math.max(c.high - c.low, Number.EPSILON);
    const body = Math.abs(c.close - c.open);

    if (overlapped) {
      lastTouchIdx = i;
      if (i >= 2) {
        if (direction === 'Bullish') {
          microRefPrice = Math.max(candles[i - 1].high, candles[i - 2].high);
        } else {
          microRefPrice = Math.min(candles[i - 1].low, candles[i - 2].low);
        }
      }

      // 1. Rejection wick inside/at zone
      if (direction === 'Bullish') {
        const lowerWick = Math.min(c.open, c.close) - c.low;
        if (lowerWick >= range * 0.5 && lowerWick >= body * 1.5 && c.close >= zoneLow) {
          latest = {
            kind: 'rejection',
            label: 'Rejection wick',
            timestamp: c.timestamp,
            price: c.close,
          };
        }
      } else {
        const upperWick = c.high - Math.max(c.open, c.close);
        if (upperWick >= range * 0.5 && upperWick >= body * 1.5 && c.close <= zoneHigh) {
          latest = {
            kind: 'rejection',
            label: 'Rejection wick',
            timestamp: c.timestamp,
            price: c.close,
          };
        }
      }
    }

    // 2. Engulfing reaction on or immediately after a zone touch
    if (i > startIndex + 1 && lastTouchIdx >= 0 && i - lastTouchIdx <= 1) {
      const prev = candles[i - 1];
      const prevBodyHigh = Math.max(prev.open, prev.close);
      const prevBodyLow = Math.min(prev.open, prev.close);
      const curBodyHigh = Math.max(c.open, c.close);
      const curBodyLow = Math.min(c.open, c.close);
      const prevTouched = prev.high >= zoneLow && prev.low <= zoneHigh;

      if (prevTouched || overlapped) {
        if (
          direction === 'Bullish' &&
          prev.close < prev.open &&
          c.close > c.open &&
          curBodyHigh >= prevBodyHigh &&
          curBodyLow <= prevBodyLow &&
          c.close > zoneLow
        ) {
          latest = {
            kind: 'engulfing',
            label: 'Engulfing',
            timestamp: c.timestamp,
            price: c.close,
          };
        } else if (
          direction === 'Bearish' &&
          prev.close > prev.open &&
          c.close < c.open &&
          curBodyHigh >= prevBodyHigh &&
          curBodyLow <= prevBodyLow &&
          c.close < zoneHigh
        ) {
          latest = {
            kind: 'engulfing',
            label: 'Engulfing',
            timestamp: c.timestamp,
            price: c.close,
          };
        }
      }
    }

    // 3. Micro CHoCH within 6 bars after touching the zone
    if (lastTouchIdx >= 0 && i > lastTouchIdx && i - lastTouchIdx <= 6 && microRefPrice !== null) {
      if (direction === 'Bullish' && c.close > microRefPrice && candles[i - 1].close <= microRefPrice) {
        latest = {
          kind: 'micro_choch',
          label: 'Micro CHoCH',
          timestamp: c.timestamp,
          price: c.close,
        };
        microRefPrice = null;
      } else if (
        direction === 'Bearish' &&
        c.close < microRefPrice &&
        candles[i - 1].close >= microRefPrice
      ) {
        latest = {
          kind: 'micro_choch',
          label: 'Micro CHoCH',
          timestamp: c.timestamp,
          price: c.close,
        };
        microRefPrice = null;
      }
    }
  }

  return latest;
}

function stateLabel(state: ZoneState, touchCount = 0): string {
  switch (state) {
    case 'touched':
      return touchCount > 1 ? `Touched ${touchCount}× (still active).` : 'Touched at edge (still active).';
    case 'partial':
      return touchCount > 1 ? `Partially filled · ${touchCount}× (still active).` : 'Partially filled (still active).';
    case 'filled':
      return 'Fully mitigated; historical zone.';
    case 'invalidated':
      return 'Invalidated; no longer an active Order Block.';
    default:
      return 'Fresh and unmitigated.';
  }
}

interface BreakRunResult {
  bias: 'Bullish' | 'Bearish' | 'Range';
  protectedHigh: StructureSwingPoint | null;
  protectedLow: StructureSwingPoint | null;
  breaks: StructureFinding[];
  breakIndices: number[];
}

function runStructureBreaks(
  candles: MarketCandle[],
  pivots: StructureSwingPoint[],
  indexByTimestamp: Map<number, number>,
  lookback: number,
  tier: 'swing' | 'internal',
): BreakRunResult {
  const highs = pivots.filter((p) => p.kind === 'high');
  const lows = pivots.filter((p) => p.kind === 'low');
  const hasSwingTrend = highs.length >= 2 && lows.length >= 2;
  const previousBearish =
    hasSwingTrend &&
    highs[highs.length - 1].price < highs[highs.length - 2].price &&
    lows[lows.length - 1].price < lows[lows.length - 2].price;
  const previousBullish =
    hasSwingTrend &&
    highs[highs.length - 1].price > highs[highs.length - 2].price &&
    lows[lows.length - 1].price > lows[lows.length - 2].price;

  type PivotEvent = { point: StructureSwingPoint; pivotIndex: number; confirmIndex: number };
  const pivotEvents: PivotEvent[] = pivots
    .map((point) => {
      const pivotIndex = indexByTimestamp.get(point.timestamp) ?? -1;
      return { point, pivotIndex, confirmIndex: pivotIndex + lookback };
    })
    .filter((event) => event.pivotIndex >= 0 && event.confirmIndex < candles.length)
    .sort((a, b) => a.confirmIndex - b.confirmIndex || a.point.timestamp - b.point.timestamp);

  let pivotCursor = 0;
  let activeHigh: StructureSwingPoint | null = null;
  let activeLow: StructureSwingPoint | null = null;
  let protectedHigh: StructureSwingPoint | null = null;
  let protectedLow: StructureSwingPoint | null = null;
  let structureDirection: BreakDirection | null = null;

  const consumedHighs = new Set<number>();
  const consumedLows = new Set<number>();
  const breaks: StructureFinding[] = [];
  const breakIndices: number[] = [];

  const findOriginLow = (fromIdx: number, toIdx: number): StructureSwingPoint => {
    const start = Math.max(0, Math.min(fromIdx, toIdx));
    const end = Math.max(start, toIdx);
    let best = candles[start];
    for (let k = start + 1; k <= end; k++) {
      if (candles[k].low < best.low) best = candles[k];
    }
    return { timestamp: best.timestamp, price: best.low, kind: 'low' };
  };

  const findOriginHigh = (fromIdx: number, toIdx: number): StructureSwingPoint => {
    const start = Math.max(0, Math.min(fromIdx, toIdx));
    const end = Math.max(start, toIdx);
    let best = candles[start];
    for (let k = start + 1; k <= end; k++) {
      if (candles[k].high > best.high) best = candles[k];
    }
    return { timestamp: best.timestamp, price: best.high, kind: 'high' };
  };

  const tierPrefix = tier === 'internal' ? 'Internal ' : 'Swing ';

  for (let i = 0; i < candles.length; i++) {
    const candle = candles[i];
    while (pivotCursor < pivotEvents.length && pivotEvents[pivotCursor].confirmIndex <= i) {
      const point = pivotEvents[pivotCursor].point;
      if (point.kind === 'high' && (!activeHigh || point.timestamp > activeHigh.timestamp)) {
        activeHigh = point;
      }
      if (point.kind === 'low' && (!activeLow || point.timestamp > activeLow.timestamp)) {
        activeLow = point;
      }
      pivotCursor++;
    }

    if (i === 0) continue;
    const previousClose = candles[i - 1].close;
    const bullishLevel: StructureSwingPoint | null =
      structureDirection === 'Bearish' ? protectedHigh : activeHigh;
    const bearishLevel: StructureSwingPoint | null =
      structureDirection === 'Bullish' ? protectedLow : activeLow;

    const bullishLevelIdx: number = bullishLevel
      ? (indexByTimestamp.get(bullishLevel.timestamp) ?? -1)
      : -1;
    const bearishLevelIdx: number = bearishLevel
      ? (indexByTimestamp.get(bearishLevel.timestamp) ?? -1)
      : -1;

    const bullishBreak: boolean =
      bullishLevel !== null &&
      bullishLevelIdx >= 0 &&
      i > bullishLevelIdx + lookback &&
      !consumedHighs.has(bullishLevel.timestamp) &&
      previousClose <= bullishLevel.price &&
      candle.close > bullishLevel.price;

    const bearishBreak: boolean =
      bearishLevel !== null &&
      bearishLevelIdx >= 0 &&
      i > bearishLevelIdx + lookback &&
      !consumedLows.has(bearishLevel.timestamp) &&
      previousClose >= bearishLevel.price &&
      candle.close < bearishLevel.price;

    if (!bullishBreak && !bearishBreak) continue;

    const direction: BreakDirection = bullishBreak ? 'Bullish' : 'Bearish';
    const broken: StructureSwingPoint = direction === 'Bullish' ? bullishLevel! : bearishLevel!;
    const brokenIdx: number = direction === 'Bullish' ? bullishLevelIdx : bearishLevelIdx;
    const kind: 'BOS' | 'CHoCH' =
      structureDirection && structureDirection !== direction ? 'CHoCH' : 'BOS';

    if (direction === 'Bullish') consumedHighs.add(broken.timestamp);
    else consumedLows.add(broken.timestamp);

    breaks.push({
      kind,
      direction,
      structureTier: tier,
      price: broken.price,
      startTimestamp: broken.timestamp,
      timestamp: candle.timestamp,
      detail:
        kind === 'CHoCH'
          ? `${tierPrefix}CHoCH: candle closed beyond the protected origin swing against established ${tier} structure.`
          : `${tierPrefix}BOS: candle closed beyond the confirmed ${tier} swing in trend direction.`,
    });
    breakIndices.push(i);

    structureDirection = direction;
    if (direction === 'Bullish') {
      protectedLow = findOriginLow(brokenIdx, Math.max(brokenIdx, i - 1));
      protectedHigh = null;
    } else {
      protectedHigh = findOriginHigh(brokenIdx, Math.max(brokenIdx, i - 1));
      protectedLow = null;
    }
  }

  let bias: 'Bullish' | 'Bearish' | 'Range' = 'Range';
  if (structureDirection) bias = structureDirection;
  else if (previousBullish) bias = 'Bullish';
  else if (previousBearish) bias = 'Bearish';

  return { bias, protectedHigh, protectedLow, breaks, breakIndices };
}

function computeZoneSignalScore(
  finding: StructureFinding,
  bias: 'Bullish' | 'Bearish' | 'Range',
  dealingRange: StructureDealingRange | null,
): number {
  let score = 0;

  // Freshness
  if (finding.zoneState === 'fresh') score += 25;
  else if (finding.zoneState === 'touched') score += 15;
  else if (finding.zoneState === 'partial') score += 8;

  // Confluence & structural backing
  if (finding.obOverlap) score += 25;
  if (finding.kind === 'Breaker Block' || finding.kind === 'IFVG') score += 15;
  if (finding.structuralContext) score += 12;
  if (finding.quality === 'strong') score += 10;

  // Trend alignment
  if (bias !== 'Range' && finding.direction === bias) score += 15;

  // Dealing range & OTE alignment
  if (dealingRange && finding.zoneLow !== undefined && finding.zoneHigh !== undefined) {
    const mid = (finding.zoneLow + finding.zoneHigh) / 2;
    const rangeSpan = dealingRange.high - dealingRange.low;
    if (rangeSpan > 0) {
      const midPct = ((mid - dealingRange.low) / rangeSpan) * 100;
      if (finding.direction === 'Bullish' && midPct <= 50) score += 10;
      if (finding.direction === 'Bearish' && midPct >= 50) score += 10;
      if (mid >= dealingRange.oteLow && mid <= dealingRange.oteHigh) score += 8;
    }
  }

  // In-zone confirmation trigger
  if (finding.latestConfirmation?.kind === 'micro_choch') score += 18;
  else if (finding.latestConfirmation?.kind === 'engulfing') score += 12;
  else if (finding.latestConfirmation?.kind === 'rejection') score += 8;

  return Math.max(0, Math.min(100, score));
}

export function analyzeMarketStructure(input: MarketCandle[]): MarketStructureSnapshot | null {
  const byTimestamp = new Map<number, MarketCandle>();
  for (const c of input) {
    if (
      [c.timestamp, c.open, c.high, c.low, c.close].every(Number.isFinite) &&
      c.high >= Math.max(c.open, c.close, c.low) &&
      c.low <= Math.min(c.open, c.close, c.high)
    ) {
      byTimestamp.set(c.timestamp, c);
    }
  }
  const candles = Array.from(byTimestamp.values())
    .sort((a, b) => a.timestamp - b.timestamp)
    .slice(-500);

  if (candles.length < 14) return null;

  const indexByTimestamp = new Map<number, number>();
  for (let i = 0; i < candles.length; i++) {
    indexByTimestamp.set(candles[i].timestamp, i);
  }

  const atrAt = computeRollingAtr(candles, 14);
  const currentAtr = atrAt[candles.length - 1];
  const last = candles[candles.length - 1];

  // Item 4: Separate External (Swing, 5-bar) vs. Internal (2-bar) confirmed pivot structures.
  const swingPivots = findConfirmedPivots(candles, SWING_PIVOT_LOOKBACK);
  const internalPivots = findConfirmedPivots(candles, INTERNAL_PIVOT_LOOKBACK);

  const swingRun = runStructureBreaks(
    candles,
    swingPivots,
    indexByTimestamp,
    SWING_PIVOT_LOOKBACK,
    'swing',
  );
  const internalRun = runStructureBreaks(
    candles,
    internalPivots,
    indexByTimestamp,
    INTERNAL_PIVOT_LOOKBACK,
    'internal',
  );

  // Deduplicate internal breaks that already occurred as swing breaks at the same timestamp/kind.
  const swingBreakKeys = new Set(
    swingRun.breaks.map((b) => `${b.kind}:${b.direction}:${b.timestamp}`),
  );
  const filteredInternalBreaks = internalRun.breaks.filter(
    (b) => !swingBreakKeys.has(`${b.kind}:${b.direction}:${b.timestamp}`),
  );

  const bias: 'Bullish' | 'Bearish' | 'Range' =
    swingRun.breaks.length > 0 ? swingRun.bias : internalRun.bias;
  const internalBias = internalRun.bias;

  const swingHighs = swingPivots.filter((p) => p.kind === 'high');
  const swingLows = swingPivots.filter((p) => p.kind === 'low');
  const fallbackHighs = internalPivots.filter((p) => p.kind === 'high');
  const fallbackLows = internalPivots.filter((p) => p.kind === 'low');
  const lastHigh = swingHighs[swingHighs.length - 1] ?? fallbackHighs[fallbackHighs.length - 1];
  const lastLow = swingLows[swingLows.length - 1] ?? fallbackLows[fallbackLows.length - 1];

  const activeProtectedHigh = swingRun.protectedHigh ?? internalRun.protectedHigh;
  const activeProtectedLow = swingRun.protectedLow ?? internalRun.protectedLow;

  // Item 2: Active Dealing Range (Premium / Equilibrium / Discount + OTE 62%–79%).
  let dealingRange: StructureDealingRange | null = null;
  if (bias === 'Bullish' && activeProtectedLow) {
    const startIdx = indexByTimestamp.get(activeProtectedLow.timestamp) ?? 0;
    let legHigh = activeProtectedLow.price;
    for (let k = startIdx; k < candles.length; k++) {
      if (candles[k].high > legHigh) legHigh = candles[k].high;
    }
    const low = activeProtectedLow.price;
    const span = legHigh - low;
    if (span > 0) {
      const equilibrium = (legHigh + low) / 2;
      const percentile = Math.max(0, Math.min(100, ((last.close - low) / span) * 100));
      const oteHigh = legHigh - span * 0.62;
      const oteLow = legHigh - span * 0.79;
      dealingRange = {
        high: legHigh,
        low,
        equilibrium,
        oteLow,
        oteHigh,
        location: percentile >= 55 ? 'Premium' : percentile <= 45 ? 'Discount' : 'Equilibrium',
        percentile: Math.round(percentile),
        inOte: last.close >= oteLow && last.close <= oteHigh,
      };
    }
  } else if (bias === 'Bearish' && activeProtectedHigh) {
    const startIdx = indexByTimestamp.get(activeProtectedHigh.timestamp) ?? 0;
    let legLow = activeProtectedHigh.price;
    for (let k = startIdx; k < candles.length; k++) {
      if (candles[k].low < legLow) legLow = candles[k].low;
    }
    const high = activeProtectedHigh.price;
    const span = high - legLow;
    if (span > 0) {
      const equilibrium = (high + legLow) / 2;
      const percentile = Math.max(0, Math.min(100, ((last.close - legLow) / span) * 100));
      const oteLow = legLow + span * 0.62;
      const oteHigh = legLow + span * 0.79;
      dealingRange = {
        high,
        low: legLow,
        equilibrium,
        oteLow,
        oteHigh,
        location: percentile >= 55 ? 'Premium' : percentile <= 45 ? 'Discount' : 'Equilibrium',
        percentile: Math.round(percentile),
        inOte: last.close >= oteLow && last.close <= oteHigh,
      };
    }
  } else if (lastHigh && lastLow && lastHigh.price > lastLow.price) {
    const high = lastHigh.price;
    const low = lastLow.price;
    const span = high - low;
    const equilibrium = (high + low) / 2;
    const percentile = Math.max(0, Math.min(100, ((last.close - low) / span) * 100));
    dealingRange = {
      high,
      low,
      equilibrium,
      oteLow: low + span * 0.21,
      oteHigh: low + span * 0.38,
      location: percentile >= 55 ? 'Premium' : percentile <= 45 ? 'Discount' : 'Equilibrium',
      percentile: Math.round(percentile),
      inOte: false,
    };
  }

  const findings: StructureFinding[] = [...swingRun.breaks, ...filteredInternalBreaks];
  const allBreakIndices = [...swingRun.breakIndices, ...internalRun.breakIndices];
  const obSourceBreaks = [...swingRun.breaks, ...filteredInternalBreaks];

  // Item 6: Order Blocks (with 50% mean threshold) & Breaker Blocks (invalidated OB flips).
  const orderBlockFindings: StructureFinding[] = [];
  const breakerBlockFindings: StructureFinding[] = [];
  const seenOrderBlocks = new Set<string>();
  const seenBreakers = new Set<string>();

  for (const event of obSourceBreaks) {
    const breakIndex =
      event.timestamp !== undefined ? (indexByTimestamp.get(event.timestamp) ?? -1) : -1;
    if (breakIndex < 2 || event.price === undefined) continue;
    const originStart = Math.max(0, breakIndex - MAX_OB_SEARCH_BARS);
    let originIndex = -1;
    for (let j = breakIndex - 1; j >= originStart; j--) {
      const candidate = candles[j];
      const opposing =
        event.direction === 'Bullish'
          ? candidate.close < candidate.open
          : candidate.close > candidate.open;
      if (opposing) {
        originIndex = j;
        break;
      }
    }
    if (originIndex < 0) continue;

    const origin = candles[originIndex];
    const breakCandle = candles[breakIndex];
    const localAtr = atrAt[breakIndex] || currentAtr;
    const directionalMove =
      event.direction === 'Bullish'
        ? breakCandle.close - origin.low
        : origin.high - breakCandle.close;
    const body = Math.abs(breakCandle.close - breakCandle.open);
    if (directionalMove < localAtr * 0.8 && body < localAtr * 0.65) continue;

    const zoneHigh = origin.high;
    const zoneLow = origin.low;
    if (!(zoneHigh > zoneLow)) continue;
    const meanThreshold = (zoneHigh + zoneLow) / 2;

    const key = `${event.direction}:${origin.timestamp}`;
    if (seenOrderBlocks.has(key)) continue;
    seenOrderBlocks.add(key);

    const { state, inversionIndex, mitigationIndex, touchCount } = evaluateZoneState(
      candles,
      breakIndex,
      event.direction as BreakDirection,
      zoneLow,
      zoneHigh,
    );

    if (state === 'invalidated' && inversionIndex !== undefined) {
      // Promote failed swing or CHoCH Order Block into an active Breaker Block.
      if (event.structureTier === 'swing' || event.kind === 'CHoCH') {
        const flippedDirection: BreakDirection =
          event.direction === 'Bullish' ? 'Bearish' : 'Bullish';
        const breakerKey = `${flippedDirection}:${origin.timestamp}`;
        if (!seenBreakers.has(breakerKey)) {
          seenBreakers.add(breakerKey);
          const flippedEval = evaluateZoneState(
            candles,
            inversionIndex,
            flippedDirection,
            zoneLow,
            zoneHigh,
          );
          if (flippedEval.state !== 'filled' && flippedEval.state !== 'invalidated') {
            const latestConfirmation = detectZoneConfirmation(
              candles,
              inversionIndex,
              flippedDirection,
              zoneLow,
              zoneHigh,
            );
            const confNote = latestConfirmation ? ` Confirmed: ${latestConfirmation.label}.` : '';
            breakerBlockFindings.push({
              kind: 'Breaker Block',
              direction: flippedDirection,
              structureTier: event.structureTier,
              price: meanThreshold,
              meanThreshold,
              zoneHigh,
              zoneLow,
              startTimestamp: origin.timestamp,
              timestamp: candles[inversionIndex].timestamp,
              mitigated: false,
              zoneState: flippedEval.state,
              touchCount: flippedEval.touchCount,
              latestConfirmation,
              invertedFrom: event.direction as BreakDirection,
              structuralContext: true,
              detail: `${flippedDirection} breaker block flipped from invalidated ${event.direction.toLowerCase()} OB (${event.kind}). ${stateLabel(flippedEval.state, flippedEval.touchCount)}${confNote}`,
            });
          }
        }
      }
      continue;
    }

    const confirmationEnd = mitigationIndex ?? candles.length - 1;
    const latestConfirmation = detectZoneConfirmation(
      candles.slice(0, confirmationEnd + 1),
      breakIndex,
      event.direction as BreakDirection,
      zoneLow,
      zoneHigh,
    );
    const confNote = latestConfirmation ? ` Confirmed: ${latestConfirmation.label}.` : '';
    const isStrongDisp = localAtr > 0 && directionalMove >= localAtr * 1.4;

    orderBlockFindings.push({
      kind: 'Order Block',
      direction: event.direction,
      structureTier: event.structureTier,
      price: meanThreshold,
      meanThreshold,
      zoneHigh,
      zoneLow,
      startTimestamp: origin.timestamp,
      timestamp: breakCandle.timestamp,
      mitigated: state === 'filled',
      ...(mitigationIndex !== undefined
        ? { mitigatedAtTimestamp: candles[mitigationIndex].timestamp }
        : {}),
      zoneState: state,
      touchCount,
      latestConfirmation,
      quality: isStrongDisp ? 'strong' : 'standard',
      structuralContext: event.structureTier === 'swing' || event.kind === 'CHoCH',
      detail: `${state === 'filled' ? 'Fully mitigated historical' : 'Active'} ${event.direction.toLowerCase()} ${event.structureTier ?? 'swing'} OB (50% MT) before confirmed ${event.kind}. ${stateLabel(state, touchCount)}${confNote}`,
    });
  }
  findings.push(...orderBlockFindings, ...breakerBlockFindings);

  // Liquidity sweeps using confirmed pivots (use 2-bar pivots for responsive sweep detection).
  type PivotEvent = { point: StructureSwingPoint; pivotIndex: number; confirmIndex: number };
  const sweepPivotEvents: PivotEvent[] = internalPivots
    .map((point) => {
      const pivotIndex = indexByTimestamp.get(point.timestamp) ?? -1;
      return { point, pivotIndex, confirmIndex: pivotIndex + INTERNAL_PIVOT_LOOKBACK };
    })
    .filter((event) => event.pivotIndex >= 0 && event.confirmIndex < candles.length)
    .sort((a, b) => a.confirmIndex - b.confirmIndex || a.point.timestamp - b.point.timestamp);

  const sweepCandidates: StructureFinding[] = [];
  const sweptHighs = new Set<number>();
  const sweptLows = new Set<number>();
  const confirmedHighs: { point: StructureSwingPoint; pivotIndex: number }[] = [];
  const confirmedLows: { point: StructureSwingPoint; pivotIndex: number }[] = [];
  let sweepPivotCursor = 0;
  const recentSweepStart = Math.max(0, candles.length - ROLLING_WINDOW_BARS);

  for (let i = 0; i < candles.length; i++) {
    while (
      sweepPivotCursor < sweepPivotEvents.length &&
      sweepPivotEvents[sweepPivotCursor].confirmIndex <= i
    ) {
      const ev = sweepPivotEvents[sweepPivotCursor];
      if (ev.point.kind === 'high') confirmedHighs.push({ point: ev.point, pivotIndex: ev.pivotIndex });
      else confirmedLows.push({ point: ev.point, pivotIndex: ev.pivotIndex });
      sweepPivotCursor++;
    }

    const candle = candles[i];
    const localAtr = atrAt[i] || currentAtr;
    const eqTol = Math.max(localAtr * 0.12, Math.abs(candle.close) * 0.00003);

    let sweptHighPool: StructureSwingPoint | null = null;
    let sweptHighOrigin: StructureSwingPoint | null = null;
    for (let h = confirmedHighs.length - 1; h >= 0; h--) {
      const entry = confirmedHighs[h];
      if (i - entry.pivotIndex > SWEEP_LOOKBACK_BARS) break;
      if (sweptHighs.has(entry.point.timestamp)) continue;
      if (candle.high > entry.point.price) {
        if (candle.close < entry.point.price) {
          sweptHighPool = entry.point;
          let origin = entry.point;
          for (let k = h - 1; k >= 0; k--) {
            const older = confirmedHighs[k];
            if (i - older.pivotIndex > SWEEP_LOOKBACK_BARS) break;
            if (Math.abs(older.point.price - entry.point.price) <= eqTol) origin = older.point;
          }
          sweptHighOrigin = origin;
          sweptHighs.add(entry.point.timestamp);
          break;
        } else {
          sweptHighs.add(entry.point.timestamp);
        }
      }
    }

    if (sweptHighPool && i >= recentSweepStart) {
      sweepCandidates.push({
        kind: 'Liquidity sweep',
        direction: 'Bearish',
        price: sweptHighPool.price,
        wickPrice: candle.high,
        startTimestamp: (sweptHighOrigin ?? sweptHighPool).timestamp,
        timestamp: candle.timestamp,
        detail:
          'Price swept above a confirmed swing-high liquidity pool and closed back below it (buy-side liquidity sweep).',
      });
    }

    let sweptLowPool: StructureSwingPoint | null = null;
    let sweptLowOrigin: StructureSwingPoint | null = null;
    for (let l = confirmedLows.length - 1; l >= 0; l--) {
      const entry = confirmedLows[l];
      if (i - entry.pivotIndex > SWEEP_LOOKBACK_BARS) break;
      if (sweptLows.has(entry.point.timestamp)) continue;
      if (candle.low < entry.point.price) {
        if (candle.close > entry.point.price) {
          sweptLowPool = entry.point;
          let origin = entry.point;
          for (let k = l - 1; k >= 0; k--) {
            const older = confirmedLows[k];
            if (i - older.pivotIndex > SWEEP_LOOKBACK_BARS) break;
            if (Math.abs(older.point.price - entry.point.price) <= eqTol) origin = older.point;
          }
          sweptLowOrigin = origin;
          sweptLows.add(entry.point.timestamp);
          break;
        } else {
          sweptLows.add(entry.point.timestamp);
        }
      }
    }

    if (sweptLowPool && i >= recentSweepStart) {
      sweepCandidates.push({
        kind: 'Liquidity sweep',
        direction: 'Bullish',
        price: sweptLowPool.price,
        wickPrice: candle.low,
        startTimestamp: (sweptLowOrigin ?? sweptLowPool).timestamp,
        timestamp: candle.timestamp,
        detail:
          'Price swept below a confirmed swing-low liquidity pool and closed back above it (sell-side liquidity sweep).',
      });
    }
  }
  findings.push(...sweepCandidates);

  // Item 1: Complete FVG & IFVG (Inverse FVG) lifecycle + Item 5 confirmations.
  type FvgRecord = {
    direction: BreakDirection;
    zoneHigh: number;
    zoneLow: number;
    startTimestamp: number;
    timestamp: number;
    formationIndex: number;
    quality: 'tiny' | 'small' | 'standard' | 'strong';
    gapAtr: number;
    displacement: number;
    structuralContext: boolean;
  };

  const hasNearbyBreak = (idx: number): boolean =>
    allBreakIndices.some((bIdx) => bIdx >= idx - 2 && bIdx <= idx + 2);

  const fvgRecords: FvgRecord[] = [];
  for (let i = 2; i < candles.length - 1; i++) {
    const first = candles[i - 2];
    const middle = candles[i - 1];
    const third = candles[i];
    const middleRange = Math.max(middle.high - middle.low, Number.EPSILON);
    const displacement = Math.abs(middle.close - middle.open) / middleRange;
    const nearbyBreak = hasNearbyBreak(i);
    const formationAtr = atrAt[i] || currentAtr;

    const candidates: { direction: BreakDirection; zoneHigh: number; zoneLow: number }[] = [];
    if (third.low > first.high) {
      candidates.push({ direction: 'Bullish', zoneLow: first.high, zoneHigh: third.low });
    }
    if (third.high < first.low) {
      candidates.push({ direction: 'Bearish', zoneLow: third.high, zoneHigh: first.low });
    }

    for (const candidate of candidates) {
      const gapSize = candidate.zoneHigh - candidate.zoneLow;
      const gapAtr = formationAtr > 0 ? gapSize / formationAtr : 0;
      const quality: FvgRecord['quality'] =
        gapAtr < 0.08
          ? 'tiny'
          : gapAtr < 0.18
            ? 'small'
            : gapAtr >= 0.55 && displacement >= 0.65
              ? 'strong'
              : 'standard';
      if (quality === 'tiny' || quality === 'small') continue;
      fvgRecords.push({
        ...candidate,
        startTimestamp: first.timestamp,
        timestamp: third.timestamp,
        formationIndex: i,
        quality,
        gapAtr,
        displacement,
        structuralContext: nearbyBreak,
      });
    }
  }

  const lifecycleFindings: StructureFinding[] = [];
  for (const record of fvgRecords) {
    const { state, inversionIndex, touchCount } = evaluateZoneState(
      candles,
      record.formationIndex,
      record.direction,
      record.zoneLow,
      record.zoneHigh,
    );

    const obOverlap = orderBlockFindings.some(
      (ob) =>
        !ob.mitigated &&
        ob.zoneState !== 'filled' &&
        ob.zoneState !== 'invalidated' &&
        ob.direction === record.direction &&
        ob.zoneLow !== undefined &&
        ob.zoneHigh !== undefined &&
        ob.zoneLow <= record.zoneHigh &&
        ob.zoneHigh >= record.zoneLow,
    );

    if (state === 'invalidated' && inversionIndex !== undefined) {
      // Emit active IFVG (Inverse Fair Value Gap) when price closes through the FVG.
      const flippedDirection: BreakDirection =
        record.direction === 'Bullish' ? 'Bearish' : 'Bullish';
      const flippedEval = evaluateZoneState(
        candles,
        inversionIndex,
        flippedDirection,
        record.zoneLow,
        record.zoneHigh,
      );
      if (flippedEval.state !== 'filled' && flippedEval.state !== 'invalidated') {
        const latestConfirmation = detectZoneConfirmation(
          candles,
          inversionIndex,
          flippedDirection,
          record.zoneLow,
          record.zoneHigh,
        );
        const confNote = latestConfirmation ? ` Confirmed: ${latestConfirmation.label}.` : '';
        lifecycleFindings.push({
          kind: 'IFVG',
          direction: flippedDirection,
          price: (record.zoneHigh + record.zoneLow) / 2,
          meanThreshold: (record.zoneHigh + record.zoneLow) / 2,
          zoneHigh: record.zoneHigh,
          zoneLow: record.zoneLow,
          startTimestamp: record.startTimestamp,
          timestamp: candles[inversionIndex].timestamp,
          mitigated: false,
          zoneState: flippedEval.state,
          touchCount: flippedEval.touchCount,
          latestConfirmation,
          invertedFrom: record.direction,
          quality: record.quality,
          gapAtr: record.gapAtr,
          displacement: record.displacement,
          structuralContext: record.structuralContext,
          confluenceTier: record.quality === 'strong' || record.structuralContext ? 'medium' : 'standard',
          detail: `${flippedDirection} inverse FVG flipped from closed-through ${record.direction.toLowerCase()} imbalance (${(record.gapAtr * 100).toFixed(1)}% ATR). ${stateLabel(flippedEval.state, flippedEval.touchCount)}${confNote}`,
        });
      }
      continue;
    }

    if (state !== 'filled' && state !== 'invalidated') {
      const latestConfirmation = detectZoneConfirmation(
        candles,
        record.formationIndex,
        record.direction,
        record.zoneLow,
        record.zoneHigh,
      );
      const confNote = latestConfirmation ? ` Confirmed: ${latestConfirmation.label}.` : '';
      const confluenceTier: StructureFinding['confluenceTier'] =
        obOverlap || (record.quality === 'strong' && record.structuralContext)
          ? 'high'
          : record.quality === 'strong' || record.structuralContext
            ? 'medium'
            : 'standard';
      const confluenceNote = obOverlap ? ' OB+FVG overlap.' : '';
      lifecycleFindings.push({
        kind: 'FVG',
        direction: record.direction,
        price: (record.zoneHigh + record.zoneLow) / 2,
        zoneHigh: record.zoneHigh,
        zoneLow: record.zoneLow,
        startTimestamp: record.startTimestamp,
        timestamp: record.timestamp,
        mitigated: false,
        zoneState: state,
        touchCount,
        latestConfirmation,
        quality: record.quality,
        gapAtr: record.gapAtr,
        displacement: record.displacement,
        structuralContext: record.structuralContext,
        obOverlap,
        confluenceTier,
        detail: `${record.direction} FVG; ${record.quality} (${(record.gapAtr * 100).toFixed(1)}% ATR), disp. ${Math.round(record.displacement * 100)}%.${confluenceNote} ${stateLabel(state, touchCount)}${confNote}`,
      });
    }
  }

  // BPRs: overlapping opposing FVGs within MAX_BPR_SEPARATION_BARS bars.
  const bprFindings: StructureFinding[] = [];
  const bullishRecords = fvgRecords.filter((r) => r.direction === 'Bullish');
  const bearishRecords = fvgRecords.filter((r) => r.direction === 'Bearish');
  for (const bullish of bullishRecords) {
    for (const bearish of bearishRecords) {
      const separation = Math.abs(bullish.formationIndex - bearish.formationIndex);
      if (separation < 1 || separation > MAX_BPR_SEPARATION_BARS) continue;
      const zoneLow = Math.max(bullish.zoneLow, bearish.zoneLow);
      const zoneHigh = Math.min(bullish.zoneHigh, bearish.zoneHigh);
      if (zoneHigh <= zoneLow) continue;

      const laterIndex = Math.max(bullish.formationIndex, bearish.formationIndex);
      const laterDirection: BreakDirection =
        bullish.formationIndex >= bearish.formationIndex ? 'Bullish' : 'Bearish';
      const { state, touchCount } = evaluateZoneState(
        candles,
        laterIndex,
        laterDirection,
        zoneLow,
        zoneHigh,
      );
      if (state === 'filled' || state === 'invalidated') continue;

      const latestConfirmation = detectZoneConfirmation(
        candles,
        laterIndex,
        laterDirection,
        zoneLow,
        zoneHigh,
      );
      const confNote = latestConfirmation ? ` Confirmed: ${latestConfirmation.label}.` : '';
      bprFindings.push({
        kind: 'BPR',
        direction: 'Neutral',
        price: (zoneHigh + zoneLow) / 2,
        zoneHigh,
        zoneLow,
        startTimestamp: Math.min(bullish.startTimestamp, bearish.startTimestamp),
        timestamp: candles[laterIndex].timestamp,
        mitigated: false,
        zoneState: state,
        touchCount,
        latestConfirmation,
        quality: 'standard',
        detail: `Balanced price range (${separation} bars apart). ${stateLabel(state, touchCount)}${confNote}`,
      });
    }
  }

  findings.push(...lifecycleFindings, ...bprFindings);

  // Equal highs / lows (bar-window bounded, excluding swept/broken pools).
  const compare = (items: StructureSwingPoint[], kind: 'Equal highs' | 'Equal lows') => {
    const matches: StructureFinding[] = [];
    for (let j = 1; j < items.length; j++) {
      const b = items[j];
      const bIdx = indexByTimestamp.get(b.timestamp) ?? -1;
      if (bIdx < 0) continue;
      const localAtr = atrAt[bIdx] || currentAtr;
      const tol = Math.max(localAtr * 0.12, Math.abs(b.price) * 0.00003);

      for (let i = j - 1; i >= 0; i--) {
        const a = items[i];
        const aIdx = indexByTimestamp.get(a.timestamp) ?? -1;
        if (aIdx < 0) continue;
        if (bIdx - aIdx > EQ_LEVEL_LOOKBACK_BARS) break;
        if (Math.abs(a.price - b.price) > tol) continue;

        const extreme = kind === 'Equal highs' ? Math.max(a.price, b.price) : Math.min(a.price, b.price);
        let invalidated = false;
        for (let k = bIdx + 1; k < candles.length; k++) {
          const c = candles[k];
          if (kind === 'Equal highs' ? c.high > extreme : c.low < extreme) {
            invalidated = true;
            break;
          }
        }
        if (invalidated) break;

        matches.push({
          kind,
          direction: 'Neutral',
          price: (a.price + b.price) / 2,
          startTimestamp: a.timestamp,
          timestamp: b.timestamp,
          detail:
            'Two confirmed pivots sit within volatility tolerance with resting liquidity intact.',
        });
        break;
      }
    }
    findings.push(...matches);
  };
  compare(swingHighs.length >= 2 ? swingHighs : fallbackHighs, 'Equal highs');
  compare(swingLows.length >= 2 ? swingLows : fallbackLows, 'Equal lows');

  // Item 7: Compute composite signalScore (0–100) for all active MS zone findings.
  const scoredFindings = findings.map((f) =>
    f.kind === 'Order Block' ||
    f.kind === 'Breaker Block' ||
    f.kind === 'FVG' ||
    f.kind === 'IFVG' ||
    f.kind === 'BPR'
      ? {
          ...f,
          signalScore: computeZoneSignalScore(f, bias, dealingRange),
          confluenceTier:
            f.confluenceTier ??
            (f.obOverlap || (f.kind === 'Breaker Block' && Boolean(f.latestConfirmation))
              ? 'high'
              : f.kind === 'Breaker Block' || f.kind === 'IFVG' || Boolean(f.latestConfirmation)
                ? 'medium'
                : 'standard'),
        }
      : f,
  );

  const deduplicated = scoredFindings.filter(
    (f, i, all) =>
      all.findIndex(
        (x) =>
          x.kind === f.kind &&
          x.direction === f.direction &&
          x.timestamp === f.timestamp &&
          x.price === f.price,
      ) === i,
  );
  const windowStart = candles[Math.max(0, candles.length - ROLLING_WINDOW_BARS)].timestamp;
  const unique = deduplicated
    .filter((f) => f.timestamp !== undefined && f.timestamp >= windowStart)
    .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));

  return {
    bias,
    internalBias,
    lastPrice: last.close,
    lastTimestamp: last.timestamp,
    swingHigh: lastHigh?.price ?? null,
    swingLow: lastLow?.price ?? null,
    protectedHigh: activeProtectedHigh?.price ?? null,
    protectedLow: activeProtectedLow?.price ?? null,
    dealingRange,
    swingPoints: (swingPivots.length >= 4 ? swingPivots : internalPivots).slice(-250),
    findings: unique,
    candleCount: candles.length,
  };
}

export function formatStructurePrice(value: number, precision: number) {
  return value.toFixed(precision);
}
