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

export interface StructureFinding {
  kind:
    | 'BOS'
    | 'CHoCH'
    | 'Liquidity sweep'
    | 'FVG'
    | 'IFVG'
    | 'BPR'
    | 'Order Block'
    | 'Equal highs'
    | 'Equal lows';
  direction: 'Bullish' | 'Bearish' | 'Neutral';
  price?: number;
  zoneHigh?: number;
  zoneLow?: number;
  startTimestamp?: number;
  mitigated?: boolean;
  zoneState?: 'fresh' | 'touched' | 'partial' | 'filled' | 'invalidated';
  quality?: 'tiny' | 'small' | 'standard' | 'strong';
  gapAtr?: number;
  displacement?: number;
  structuralContext?: boolean;
  wickPrice?: number;
  detail: string;
  timestamp?: number;
}

export interface MarketStructureSnapshot {
  bias: 'Bullish' | 'Bearish' | 'Range';
  lastPrice: number;
  lastTimestamp: number;
  swingHigh: number | null;
  swingLow: number | null;
  swingPoints: StructureSwingPoint[];
  findings: StructureFinding[];
  candleCount: number;
}

type ZoneState = 'fresh' | 'touched' | 'partial' | 'filled' | 'invalidated';
type BreakDirection = 'Bullish' | 'Bearish';

const PIVOT_LOOKBACK = 3;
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

function evaluateZoneState(
  candles: MarketCandle[],
  startIndex: number,
  direction: BreakDirection,
  zoneLow: number,
  zoneHigh: number,
): { state: ZoneState; inversionIndex?: number } {
  let state: ZoneState = 'fresh';
  let inversionIndex: number | undefined;
  const midTolerance = (zoneHigh - zoneLow) * 1e-6;

  for (let i = startIndex + 1; i < candles.length; i++) {
    const c = candles[i];
    if (direction === 'Bullish') {
      if (c.close < zoneLow) {
        state = 'invalidated';
        inversionIndex = i;
        break;
      }
      if (c.low <= zoneLow) {
        state = 'filled';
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
      if (c.high >= zoneHigh) {
        state = 'filled';
      } else if (c.high > zoneLow + midTolerance) {
        if (state === 'fresh' || state === 'touched') state = 'partial';
      } else if (c.high >= zoneLow) {
        if (state === 'fresh') state = 'touched';
      }
    }
  }

  return { state, inversionIndex };
}

function stateLabel(state: ZoneState): string {
  switch (state) {
    case 'touched':
      return 'Touched at edge (still active).';
    case 'partial':
      return 'Partially filled (still active).';
    default:
      return 'Fresh and unmitigated.';
  }
}

export function analyzeMarketStructure(input: MarketCandle[]): MarketStructureSnapshot | null {
  // Validate, deduplicate by timestamp (latest occurrence wins), sort ascending, cap window.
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

  // Precompute rolling formation-time ATR across the series.
  const atrAt = computeRollingAtr(candles, 14);
  const currentAtr = atrAt[candles.length - 1];

  // Stricter 3-bar left / 3-bar right confirmed pivots.
  const pivots: StructureSwingPoint[] = [];
  for (let i = PIVOT_LOOKBACK; i < candles.length - PIVOT_LOOKBACK; i++) {
    const c = candles[i];
    let isHigh = true;
    let isLow = true;
    for (let k = 1; k <= PIVOT_LOOKBACK; k++) {
      const left = candles[i - k];
      const right = candles[i + k];
      if (!(c.high > left.high && c.high >= right.high)) isHigh = false;
      if (!(c.low < left.low && c.low <= right.low)) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) pivots.push({ timestamp: c.timestamp, price: c.high, kind: 'high' });
    if (isLow) pivots.push({ timestamp: c.timestamp, price: c.low, kind: 'low' });
  }

  const highs = pivots.filter((p) => p.kind === 'high');
  const lows = pivots.filter((p) => p.kind === 'low');
  const last = candles[candles.length - 1];
  const lastHigh = highs[highs.length - 1];
  const lastLow = lows[lows.length - 1];

  const hasSwingTrend = highs.length >= 2 && lows.length >= 2;
  const previousBearish =
    hasSwingTrend &&
    highs[highs.length - 1].price < highs[highs.length - 2].price &&
    lows[lows.length - 1].price < lows[lows.length - 2].price;
  const previousBullish =
    hasSwingTrend &&
    highs[highs.length - 1].price > highs[highs.length - 2].price &&
    lows[lows.length - 1].price > lows[lows.length - 2].price;

  let bias: 'Bullish' | 'Bearish' | 'Range' = 'Range';
  const findings: StructureFinding[] = [];

  // Process confirmed pivots strictly after their 3 right-hand confirmation bars have closed.
  type PivotEvent = { point: StructureSwingPoint; pivotIndex: number; confirmIndex: number };
  const pivotEvents: PivotEvent[] = pivots
    .map((point) => {
      const pivotIndex = indexByTimestamp.get(point.timestamp) ?? -1;
      return { point, pivotIndex, confirmIndex: pivotIndex + PIVOT_LOOKBACK };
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
  const breakEvents: StructureFinding[] = [];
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

    // A pivot cannot be broken on or before its own 3rd confirmation candle.
    const bullishBreak: boolean =
      bullishLevel !== null &&
      bullishLevelIdx >= 0 &&
      i > bullishLevelIdx + PIVOT_LOOKBACK &&
      !consumedHighs.has(bullishLevel.timestamp) &&
      previousClose <= bullishLevel.price &&
      candle.close > bullishLevel.price;

    const bearishBreak: boolean =
      bearishLevel !== null &&
      bearishLevelIdx >= 0 &&
      i > bearishLevelIdx + PIVOT_LOOKBACK &&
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

    breakEvents.push({
      kind,
      direction,
      price: broken.price,
      startTimestamp: broken.timestamp,
      timestamp: candle.timestamp,
      detail:
        kind === 'CHoCH'
          ? 'A candle closed beyond the protected origin swing against the established market structure.'
          : 'A candle closed beyond the confirmed swing in the direction of the established market structure.',
    });
    breakIndices.push(i);

    structureDirection = direction;
    // Set protected level to the true structural origin extreme of the break leg.
    if (direction === 'Bullish') {
      protectedLow = findOriginLow(brokenIdx, Math.max(brokenIdx, i - 1));
      protectedHigh = null;
    } else {
      protectedHigh = findOriginHigh(brokenIdx, Math.max(brokenIdx, i - 1));
      protectedLow = null;
    }
  }
  findings.push(...breakEvents);

  // Order Blocks: sourced from confirmed structural breaks using formation-time ATR.
  // Zones stay active through touched/partial states until full fill or close-through.
  const orderBlockFindings: StructureFinding[] = [];
  const seenOrderBlocks = new Set<string>();
  for (const event of breakEvents) {
    const breakIndex = event.timestamp !== undefined ? (indexByTimestamp.get(event.timestamp) ?? -1) : -1;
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

    const key = `${event.direction}:${origin.timestamp}`;
    if (seenOrderBlocks.has(key)) continue;
    seenOrderBlocks.add(key);

    const { state } = evaluateZoneState(
      candles,
      breakIndex,
      event.direction as BreakDirection,
      zoneLow,
      zoneHigh,
    );
    if (state === 'filled' || state === 'invalidated') continue;

    orderBlockFindings.push({
      kind: 'Order Block',
      direction: event.direction,
      price: (zoneHigh + zoneLow) / 2,
      zoneHigh,
      zoneLow,
      startTimestamp: origin.timestamp,
      timestamp: breakCandle.timestamp,
      mitigated: false,
      zoneState: state,
      detail: `Active ${event.direction.toLowerCase()} order block: final opposing candle before a confirmed ${event.kind} displacement. ${stateLabel(state)}`,
    });
  }
  findings.push(...orderBlockFindings);

  if (structureDirection) bias = structureDirection;
  else if (previousBullish) bias = 'Bullish';
  else if (previousBearish) bias = 'Bearish';

  // Liquidity sweeps: strictly confirmed pivots only (confirmIndex <= i), bar-index lookback,
  // formation-time ATR tolerance, and one-shot per liquidity pool.
  const sweepCandidates: StructureFinding[] = [];
  const sweptHighs = new Set<number>();
  const sweptLows = new Set<number>();
  const confirmedHighs: { point: StructureSwingPoint; pivotIndex: number }[] = [];
  const confirmedLows: { point: StructureSwingPoint; pivotIndex: number }[] = [];
  let sweepPivotCursor = 0;
  const recentSweepStart = Math.max(0, candles.length - ROLLING_WINDOW_BARS);

  for (let i = 0; i < candles.length; i++) {
    while (sweepPivotCursor < pivotEvents.length && pivotEvents[sweepPivotCursor].confirmIndex <= i) {
      const ev = pivotEvents[sweepPivotCursor];
      if (ev.point.kind === 'high') confirmedHighs.push({ point: ev.point, pivotIndex: ev.pivotIndex });
      else confirmedLows.push({ point: ev.point, pivotIndex: ev.pivotIndex });
      sweepPivotCursor++;
    }

    const candle = candles[i];
    const localAtr = atrAt[i] || currentAtr;
    const eqTol = Math.max(localAtr * 0.12, Math.abs(candle.close) * 0.00003);

    // Check most recent unswept confirmed high within SWEEP_LOOKBACK_BARS bars.
    let sweptHighPool: StructureSwingPoint | null = null;
    let sweptHighOrigin: StructureSwingPoint | null = null;
    for (let h = confirmedHighs.length - 1; h >= 0; h--) {
      const entry = confirmedHighs[h];
      if (i - entry.pivotIndex > SWEEP_LOOKBACK_BARS) break;
      if (sweptHighs.has(entry.point.timestamp)) continue;
      if (candle.high > entry.point.price) {
        if (candle.close < entry.point.price) {
          sweptHighPool = entry.point;
          // Walk back for earliest equal-high origin inside window.
          let origin = entry.point;
          for (let k = h - 1; k >= 0; k--) {
            const older = confirmedHighs[k];
            if (i - older.pivotIndex > SWEEP_LOOKBACK_BARS) break;
            if (Math.abs(older.point.price - entry.point.price) <= eqTol) {
              origin = older.point;
            }
          }
          sweptHighOrigin = origin;
          sweptHighs.add(entry.point.timestamp);
          break;
        } else {
          // Closed above the high: pool is broken, not swept.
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

    // Check most recent unswept confirmed low within SWEEP_LOOKBACK_BARS bars.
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
            if (Math.abs(older.point.price - entry.point.price) <= eqTol) {
              origin = older.point;
            }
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

  // FVG & IFVG lifecycle: precomputed formation-time ATR, reachable touched/partial/filled/invalidated
  // states, keep active until full fill or close-through, continue scanning after wick fill so later
  // close-throughs properly become IFVGs.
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
    state: ZoneState;
    inversionIndex?: number;
  };

  const hasNearbyBreak = (idx: number): boolean =>
    breakIndices.some((bIdx) => bIdx >= idx - 2 && bIdx <= idx + 2);

  const fvgRecords: FvgRecord[] = [];
  for (let i = 2; i < candles.length; i++) {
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
      fvgRecords.push({
        ...candidate,
        startTimestamp: first.timestamp,
        timestamp: third.timestamp,
        formationIndex: i,
        quality,
        gapAtr,
        displacement,
        structuralContext: nearbyBreak,
        state: 'fresh',
      });
    }
  }

  const lifecycleFindings: StructureFinding[] = [];
  for (const record of fvgRecords) {
    const { state, inversionIndex } = evaluateZoneState(
      candles,
      record.formationIndex,
      record.direction,
      record.zoneLow,
      record.zoneHigh,
    );
    record.state = state;
    record.inversionIndex = inversionIndex;

    const baseDetail = `${record.direction} three-candle imbalance; ${record.quality} quality (${(record.gapAtr * 100).toFixed(1)}% ATR), displacement ${Math.round(record.displacement * 100)}%.`;

    if (state === 'invalidated' && inversionIndex !== undefined) {
      const inverseDirection: BreakDirection = record.direction === 'Bullish' ? 'Bearish' : 'Bullish';
      const inverseEval = evaluateZoneState(
        candles,
        inversionIndex,
        inverseDirection,
        record.zoneLow,
        record.zoneHigh,
      );
      if (inverseEval.state === 'filled' || inverseEval.state === 'invalidated') continue;
      lifecycleFindings.push({
        kind: 'IFVG',
        direction: inverseDirection,
        price: (record.zoneHigh + record.zoneLow) / 2,
        zoneHigh: record.zoneHigh,
        zoneLow: record.zoneLow,
        startTimestamp: record.startTimestamp,
        timestamp: candles[inversionIndex].timestamp,
        mitigated: false,
        zoneState: inverseEval.state,
        quality: record.quality,
        gapAtr: record.gapAtr,
        displacement: record.displacement,
        structuralContext: record.structuralContext,
        detail: `Inverse ${record.direction.toLowerCase()} FVG (${inverseDirection.toLowerCase()} flip). ${stateLabel(inverseEval.state)}`,
      });
    } else if (state !== 'filled' && state !== 'invalidated') {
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
        quality: record.quality,
        gapAtr: record.gapAtr,
        displacement: record.displacement,
        structuralContext: record.structuralContext,
        detail: `${baseDetail} ${stateLabel(state)}`,
      });
    }
  }

  // BPRs: meaningful (non-tiny) opposing FVGs overlapping within MAX_BPR_SEPARATION_BARS bars.
  // Keep active until full fill or close-through.
  const bprFindings: StructureFinding[] = [];
  const bullishRecords = fvgRecords.filter(
    (record) => record.direction === 'Bullish' && record.quality !== 'tiny',
  );
  const bearishRecords = fvgRecords.filter(
    (record) => record.direction === 'Bearish' && record.quality !== 'tiny',
  );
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
      const { state } = evaluateZoneState(candles, laterIndex, laterDirection, zoneLow, zoneHigh);
      if (state === 'filled' || state === 'invalidated') continue;

      const laterCandle = candles[laterIndex];
      bprFindings.push({
        kind: 'BPR',
        direction: 'Neutral',
        price: (zoneHigh + zoneLow) / 2,
        zoneHigh,
        zoneLow,
        startTimestamp: Math.min(bullish.startTimestamp, bearish.startTimestamp),
        timestamp: laterCandle.timestamp,
        mitigated: false,
        zoneState: state,
        quality: 'standard',
        detail: `Balanced price range formed by overlapping opposing FVGs (${separation} bars apart). ${stateLabel(state)}`,
      });
    }
  }

  findings.push(...lifecycleFindings, ...bprFindings);

  // Equal highs / lows: bar-window bounded (120 bars), formation-time ATR tolerance,
  // and exclude dead pools that price has already closed through or swept beyond.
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
            'Two confirmed 3-bar pivots sit within formation-time volatility tolerance with resting liquidity intact.',
        });
        break;
      }
    }
    findings.push(...matches);
  };
  compare(highs, 'Equal highs');
  compare(lows, 'Equal lows');

  const deduplicated = findings.filter(
    (f, i, all) =>
      all.findIndex(
        (x) => x.kind === f.kind && x.timestamp === f.timestamp && x.price === f.price,
      ) === i,
  );
  const windowStart = candles[Math.max(0, candles.length - ROLLING_WINDOW_BARS)].timestamp;
  const unique = deduplicated
    .filter((f) => f.timestamp !== undefined && f.timestamp >= windowStart)
    .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));

  return {
    bias,
    lastPrice: last.close,
    lastTimestamp: last.timestamp,
    swingHigh: lastHigh?.price ?? null,
    swingLow: lastLow?.price ?? null,
    swingPoints: pivots.slice(-250),
    findings: unique,
    candleCount: candles.length,
  };
}

export function formatStructurePrice(value: number, precision: number) {
  return value.toFixed(precision);
}
