import type { MarketCandle } from '@/lib/live-market-structure';

export type SupplyDemandSide = 'Demand' | 'Supply';
export type SupplyDemandPattern = 'RBR' | 'DBD' | 'RBD' | 'DBR';
export type SupplyDemandCategory = 'continuation' | 'reversal';
export type SupplyDemandState = 'fresh' | 'tested';
export type SupplyDemandCurveLocation = 'Low' | 'Equilibrium' | 'High' | 'Undefined';
export type SupplyDemandBias = 'Demand Control' | 'Supply Control' | 'Balanced';
export type StrategyMode = 'ms' | 'snd';
export type SupplyDemandConfirmationKind = 'rejection' | 'engulfing' | 'micro_choch';

export interface SupplyDemandConfirmation {
  kind: SupplyDemandConfirmationKind;
  label: 'Rejection' | 'Engulfing' | 'Micro CHoCH';
  timestamp: number;
  price: number;
  barIndex: number;
}

export interface SupplyDemandAccomplishment {
  brokeOpposingZone: boolean;
  brokeSwing: boolean;
  brokenSwingPrice: number | null;
  brokenZonePattern: SupplyDemandPattern | null;
  label: 'Zone + Swing' | 'Broke zone' | 'Broke swing' | null;
}

export type SupplyDemandOddsGrade = 'A' | 'B' | 'C';

export interface SupplyDemandOddsScore {
  score: number;
  maxScore: 10;
  grade: SupplyDemandOddsGrade;
  breakdown: {
    freshness: number;
    departure: number;
    timeAtBase: number;
    accomplishment: number;
    curve: number;
    roomOrConfirmation: number;
  };
}

export interface SupplyDemandZone {
  id: string;
  kind: SupplyDemandSide;
  pattern: SupplyDemandPattern;
  category: SupplyDemandCategory;
  proximal: number;
  distal: number;
  midPrice: number;
  baseStartTimestamp: number;
  baseEndTimestamp: number;
  departureTimestamp: number;
  state: SupplyDemandState;
  touchCount: number;
  baseCandleCount: number;
  departureAtrMultiple: number;
  zoneHeightAtr: number;
  strength: 'strong' | 'standard';
  distanceFromPrice: number;
  isFlip?: boolean;
  originSide?: SupplyDemandSide;
  flippedAtTimestamp?: number;
  accomplishment: SupplyDemandAccomplishment;
  latestConfirmation: SupplyDemandConfirmation | null;
  oddsScore: SupplyDemandOddsScore;
}

export interface SupplyDemandSnapshot {
  lastPrice: number;
  lastTimestamp: number;
  candleCount: number;
  atr14: number;
  zoneCount: number;
  demandCount: number;
  supplyCount: number;
  freshCount: number;
  testedCount: number;
  flipCount: number;
  accomplishedCount: number;
  confirmedCount: number;
  nearestDemand: SupplyDemandZone | null;
  nearestSupply: SupplyDemandZone | null;
  roomToSupplyAtr: number | null;
  roomToDemandAtr: number | null;
  curveLocation: SupplyDemandCurveLocation;
  curvePercentile: number | null;
  bias: SupplyDemandBias;
  zones: SupplyDemandZone[];
  flipZones: SupplyDemandZone[];
}

interface SwingPoint {
  kind: 'high' | 'low';
  price: number;
  index: number;
  confirmedAt: number;
}

interface RawCandidateZone {
  id: string;
  side: SupplyDemandSide;
  pattern: SupplyDemandPattern;
  category: SupplyDemandCategory;
  proximal: number;
  distal: number;
  baseStartIdx: number;
  baseEndIdx: number;
  departureEndIdx: number;
  baseLen: number;
  departureAtrMultiple: number;
  zoneHeightAtr: number;
  formationAtr: number;
  broken: boolean;
  brokenIndex: number;
  touchCount: number;
}

const MAX_ANALYSIS_BARS = 500;
const ATR_PERIOD = 14;
const MAX_BASE_CANDLES = 4;
const MAX_ACTIVE_ZONES = 16;
const MAX_FLIP_ZONES = 6;
const SWING_RADIUS = 2;
const ACCOMPLISHMENT_FOLLOW_BARS = 5;
const CONFIRMATION_RECENCY_BARS = 18;
const CONFIRMATION_TOUCH_WINDOW = 5;

function computeRollingAtr(candles: MarketCandle[], period = ATR_PERIOD): number[] {
  const atr: number[] = new Array(candles.length).fill(0);
  const trs: number[] = new Array(candles.length).fill(0);
  let sum = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const prev = i > 0 ? candles[i - 1] : c;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prev.close),
      Math.abs(c.low - prev.close),
    );
    trs[i] = tr;
    sum += tr;
    if (i >= period) sum -= trs[i - period];
    atr[i] = sum / Math.min(i + 1, period);
  }
  return atr;
}

function sanitizeCandles(rawCandles: MarketCandle[]): MarketCandle[] {
  const byTimestamp = new Map<number, MarketCandle>();
  for (const c of rawCandles) {
    if (
      !Number.isFinite(c.timestamp) ||
      c.timestamp <= 0 ||
      ![c.open, c.high, c.low, c.close].every((v) => Number.isFinite(v) && v > 0) ||
      c.high < Math.max(c.open, c.close, c.low) ||
      c.low > Math.min(c.open, c.close, c.high)
    ) {
      continue;
    }
    byTimestamp.set(c.timestamp, c);
  }
  return Array.from(byTimestamp.values())
    .sort((a, b) => a.timestamp - b.timestamp)
    .slice(-MAX_ANALYSIS_BARS);
}

function detectConfirmedSwings(candles: MarketCandle[], lastClosedIndex: number): SwingPoint[] {
  const swings: SwingPoint[] = [];
  for (let i = SWING_RADIUS; i <= lastClosedIndex - SWING_RADIUS; i++) {
    const c = candles[i];
    let isHigh = true;
    let isLow = true;
    let strictlyHigher = false;
    let strictlyLower = false;

    for (let offset = -SWING_RADIUS; offset <= SWING_RADIUS; offset++) {
      if (offset === 0) continue;
      const n = candles[i + offset];
      if (n.high > c.high) isHigh = false;
      else if (n.high < c.high) strictlyHigher = true;
      if (n.low < c.low) isLow = false;
      else if (n.low > c.low) strictlyLower = true;
    }

    if (isHigh && strictlyHigher) {
      swings.push({ kind: 'high', price: c.high, index: i, confirmedAt: i + SWING_RADIUS });
    }
    if (isLow && strictlyLower) {
      swings.push({ kind: 'low', price: c.low, index: i, confirmedAt: i + SWING_RADIUS });
    }
  }
  return swings;
}

function zoneOverlapRatio(a: SupplyDemandZone, b: SupplyDemandZone): number {
  const aLow = Math.min(a.proximal, a.distal);
  const aHigh = Math.max(a.proximal, a.distal);
  const bLow = Math.min(b.proximal, b.distal);
  const bHigh = Math.max(b.proximal, b.distal);
  const overlap = Math.min(aHigh, bHigh) - Math.max(aLow, bLow);
  if (overlap <= 0) return 0;
  const minHeight = Math.max(1e-9, Math.min(aHigh - aLow, bHigh - bLow));
  return overlap / minHeight;
}

function zonePriority(z: SupplyDemandZone): number {
  const freshBonus = z.state === 'fresh' ? 100 : Math.max(0, 60 - z.touchCount * 15);
  const strengthBonus = z.strength === 'strong' ? 20 : 0;
  const accomplishmentBonus =
    z.accomplishment.brokeOpposingZone && z.accomplishment.brokeSwing
      ? 25
      : z.accomplishment.brokeOpposingZone || z.accomplishment.brokeSwing
        ? 15
        : 0;
  const confirmationBonus = z.latestConfirmation ? 12 : 0;
  return freshBonus + strengthBonus + accomplishmentBonus + confirmationBonus + Math.min(30, z.departureAtrMultiple * 6);
}

function computeOddsScore(
  zone: Pick<
    SupplyDemandZone,
    | 'kind'
    | 'state'
    | 'touchCount'
    | 'departureAtrMultiple'
    | 'baseCandleCount'
    | 'accomplishment'
    | 'latestConfirmation'
  >,
  curveLocation: SupplyDemandCurveLocation,
  roomToSupplyAtr: number | null,
  roomToDemandAtr: number | null,
): SupplyDemandOddsScore {
  const freshness = zone.state === 'fresh' ? 2 : zone.touchCount === 1 ? 1 : 0;
  const departure =
    zone.departureAtrMultiple >= 2.2 ? 2 : zone.departureAtrMultiple >= 1.5 ? 1 : 0;
  const timeAtBase = zone.baseCandleCount <= 2 ? 2 : zone.baseCandleCount === 3 ? 1 : 0;
  const accomplishment =
    zone.accomplishment.brokeOpposingZone && zone.accomplishment.brokeSwing
      ? 2
      : zone.accomplishment.brokeOpposingZone || zone.accomplishment.brokeSwing
        ? 1
        : 0;
  const curve =
    (zone.kind === 'Demand' && curveLocation === 'Low') ||
    (zone.kind === 'Supply' && curveLocation === 'High')
      ? 1
      : 0;
  const opposingRoom = zone.kind === 'Demand' ? roomToSupplyAtr : roomToDemandAtr;
  const roomOrConfirmation =
    (opposingRoom !== null && opposingRoom >= 2.0) || zone.latestConfirmation !== null ? 1 : 0;

  const score = freshness + departure + timeAtBase + accomplishment + curve + roomOrConfirmation;
  const grade: SupplyDemandOddsGrade = score >= 8 ? 'A' : score >= 6 ? 'B' : 'C';

  return {
    score,
    maxScore: 10,
    grade,
    breakdown: {
      freshness,
      departure,
      timeAtBase,
      accomplishment,
      curve,
      roomOrConfirmation,
    },
  };
}

function emptyOddsScore(): SupplyDemandOddsScore {
  return {
    score: 0,
    maxScore: 10,
    grade: 'C',
    breakdown: {
      freshness: 0,
      departure: 0,
      timeAtBase: 0,
      accomplishment: 0,
      curve: 0,
      roomOrConfirmation: 0,
    },
  };
}

function distanceFromPriceToZone(price: number, proximal: number, distal: number): number {
  const low = Math.min(proximal, distal);
  const high = Math.max(proximal, distal);
  if (price >= low && price <= high) return 0;
  return Math.min(Math.abs(price - low), Math.abs(price - high));
}

function evaluateZoneLifecycle(
  candles: MarketCandle[],
  startAfterIndex: number,
  side: SupplyDemandSide,
  proximal: number,
  distal: number,
  maxCloseBreakIndex: number,
): { broken: boolean; brokenIndex: number; touchCount: number } {
  let touchCount = 0;
  let inZone = false;

  for (let i = startAfterIndex + 1; i < candles.length; i++) {
    const c = candles[i];
    const canConfirmBreak = i <= maxCloseBreakIndex;
    if (side === 'Demand') {
      // Hard invalidation: a closed candle closes below the distal boundary.
      if (canConfirmBreak && c.close < distal) {
        return { broken: true, brokenIndex: i, touchCount };
      }
      if (c.low <= proximal && c.high >= distal) {
        if (!inZone) {
          touchCount++;
          inZone = true;
        }
      } else if (c.low > proximal) {
        inZone = false;
      }
    } else {
      // Hard invalidation: a closed candle closes above the distal boundary.
      if (canConfirmBreak && c.close > distal) {
        return { broken: true, brokenIndex: i, touchCount };
      }
      if (c.high >= proximal && c.low <= distal) {
        if (!inZone) {
          touchCount++;
          inZone = true;
        }
      } else if (c.high < proximal) {
        inZone = false;
      }
    }
  }

  return { broken: false, brokenIndex: -1, touchCount };
}

function evaluateAccomplishment(
  candidate: RawCandidateZone,
  candles: MarketCandle[],
  swings: SwingPoint[],
  priorZones: RawCandidateZone[],
  lastClosedIndex: number,
): SupplyDemandAccomplishment {
  const followEnd = Math.min(lastClosedIndex, candidate.departureEndIdx + ACCOMPLISHMENT_FOLLOW_BARS);
  let maxFollowClose = -Infinity;
  let minFollowClose = Infinity;
  for (let i = candidate.departureEndIdx; i <= followEnd; i++) {
    const close = candles[i].close;
    if (close > maxFollowClose) maxFollowClose = close;
    if (close < minFollowClose) minFollowClose = close;
  }

  let brokeSwing = false;
  let brokenSwingPrice: number | null = null;

  if (candidate.side === 'Demand') {
    for (let s = swings.length - 1; s >= 0; s--) {
      const sw = swings[s];
      if (sw.kind !== 'high' || sw.confirmedAt >= candidate.baseStartIdx) continue;
      if (sw.price > candidate.distal && maxFollowClose > sw.price) {
        brokeSwing = true;
        brokenSwingPrice = sw.price;
        break;
      }
      if (sw.index < candidate.baseStartIdx - 60) break;
    }
  } else {
    for (let s = swings.length - 1; s >= 0; s--) {
      const sw = swings[s];
      if (sw.kind !== 'low' || sw.confirmedAt >= candidate.baseStartIdx) continue;
      if (sw.price < candidate.distal && minFollowClose < sw.price) {
        brokeSwing = true;
        brokenSwingPrice = sw.price;
        break;
      }
      if (sw.index < candidate.baseStartIdx - 60) break;
    }
  }

  let brokeOpposingZone = false;
  let brokenZonePattern: SupplyDemandPattern | null = null;

  for (let p = priorZones.length - 1; p >= 0; p--) {
    const opp = priorZones[p];
    if (opp.side === candidate.side) continue;
    if (opp.departureEndIdx >= candidate.baseStartIdx) continue;
    // The opposing zone must still have been unbroken entering our zone's departure.
    if (opp.broken && opp.brokenIndex < candidate.departureEndIdx) continue;
    if (opp.broken && opp.brokenIndex >= candidate.departureEndIdx && opp.brokenIndex <= followEnd) {
      brokeOpposingZone = true;
      brokenZonePattern = opp.pattern;
      break;
    }
    if (candidate.side === 'Demand' && maxFollowClose > opp.distal && opp.distal > candidate.distal) {
      brokeOpposingZone = true;
      brokenZonePattern = opp.pattern;
      break;
    }
    if (candidate.side === 'Supply' && minFollowClose < opp.distal && opp.distal < candidate.distal) {
      brokeOpposingZone = true;
      brokenZonePattern = opp.pattern;
      break;
    }
  }

  const label: SupplyDemandAccomplishment['label'] =
    brokeOpposingZone && brokeSwing
      ? 'Zone + Swing'
      : brokeOpposingZone
        ? 'Broke zone'
        : brokeSwing
          ? 'Broke swing'
          : null;

  return {
    brokeOpposingZone,
    brokeSwing,
    brokenSwingPrice,
    brokenZonePattern,
    label,
  };
}

function detectInZoneConfirmation(
  candles: MarketCandle[],
  atrAt: number[],
  startAfterIndex: number,
  lastClosedIndex: number,
  side: SupplyDemandSide,
  proximal: number,
  distal: number,
): SupplyDemandConfirmation | null {
  const zoneLow = Math.min(proximal, distal);
  const zoneHigh = Math.max(proximal, distal);
  const minScanIndex = Math.max(startAfterIndex + 1, 1);
  if (minScanIndex > lastClosedIndex) return null;

  let lastTouchIndex = -1;
  let latest: SupplyDemandConfirmation | null = null;

  for (let i = minScanIndex; i <= lastClosedIndex; i++) {
    const c = candles[i];
    const atr = Math.max(atrAt[i] || atrAt[lastClosedIndex] || 0, 1e-9);
    const touchesZone =
      side === 'Demand'
        ? c.low <= zoneHigh && c.high >= zoneLow
        : c.high >= zoneLow && c.low <= zoneHigh;

    if (touchesZone) {
      lastTouchIndex = i;
    }

    if (lastTouchIndex < 0 || i - lastTouchIndex > CONFIRMATION_TOUCH_WINDOW) continue;
    if (lastClosedIndex - i > CONFIRMATION_RECENCY_BARS) continue;

    // 1. Micro CHoCH: closed candle breaks minor counter-trend high/low after tapping the zone.
    if (i > lastTouchIndex) {
      const lookbackStart = Math.max(startAfterIndex + 1, lastTouchIndex - 4);
      if (side === 'Demand') {
        let localHigh = -Infinity;
        for (let k = lookbackStart; k <= lastTouchIndex; k++) {
          if (candles[k].high > localHigh) localHigh = candles[k].high;
        }
        const body = c.close - c.open;
        if (Number.isFinite(localHigh) && c.close > localHigh && body >= atr * 0.25) {
          latest = {
            kind: 'micro_choch',
            label: 'Micro CHoCH',
            timestamp: c.timestamp,
            price: c.close,
            barIndex: i,
          };
          continue;
        }
      } else {
        let localLow = Infinity;
        for (let k = lookbackStart; k <= lastTouchIndex; k++) {
          if (candles[k].low < localLow) localLow = candles[k].low;
        }
        const body = c.open - c.close;
        if (Number.isFinite(localLow) && c.close < localLow && body >= atr * 0.25) {
          latest = {
            kind: 'micro_choch',
            label: 'Micro CHoCH',
            timestamp: c.timestamp,
            price: c.close,
            barIndex: i,
          };
          continue;
        }
      }
    }

    // 2. Engulfing candle reacting out of the zone.
    const prev = candles[i - 1];
    const nearZone =
      touchesZone ||
      (side === 'Demand'
        ? c.low <= zoneHigh + atr * 0.15 && prev.low <= zoneHigh
        : c.high >= zoneLow - atr * 0.15 && prev.high >= zoneLow);
    if (nearZone) {
      const body = Math.abs(c.close - c.open);
      if (side === 'Demand') {
        const prevBear = prev.close < prev.open;
        const currBull = c.close > c.open;
        if (
          prevBear &&
          currBull &&
          c.close >= prev.open &&
          c.open <= prev.close &&
          body >= atr * 0.4
        ) {
          latest = {
            kind: 'engulfing',
            label: 'Engulfing',
            timestamp: c.timestamp,
            price: c.close,
            barIndex: i,
          };
          continue;
        }
      } else {
        const prevBull = prev.close > prev.open;
        const currBear = c.close < c.open;
        if (
          prevBull &&
          currBear &&
          c.close <= prev.open &&
          c.open >= prev.close &&
          body >= atr * 0.4
        ) {
          latest = {
            kind: 'engulfing',
            label: 'Engulfing',
            timestamp: c.timestamp,
            price: c.close,
            barIndex: i,
          };
          continue;
        }
      }
    }

    // 3. Rejection wick inside the zone.
    if (touchesZone) {
      const range = Math.max(c.high - c.low, 1e-9);
      const body = Math.abs(c.close - c.open);
      if (side === 'Demand') {
        const lowerWick = Math.min(c.open, c.close) - c.low;
        const closePos = (c.close - c.low) / range;
        if (
          lowerWick / range >= 0.55 &&
          lowerWick >= body * 1.5 &&
          closePos >= 0.55 &&
          c.close >= zoneLow
        ) {
          latest = {
            kind: 'rejection',
            label: 'Rejection',
            timestamp: c.timestamp,
            price: c.low,
            barIndex: i,
          };
        }
      } else {
        const upperWick = c.high - Math.max(c.open, c.close);
        const closePos = (c.high - c.close) / range;
        if (
          upperWick / range >= 0.55 &&
          upperWick >= body * 1.5 &&
          closePos >= 0.55 &&
          c.close <= zoneHigh
        ) {
          latest = {
            kind: 'rejection',
            label: 'Rejection',
            timestamp: c.timestamp,
            price: c.high,
            barIndex: i,
          };
        }
      }
    }
  }

  return latest;
}

/**
 * Standalone Supply & Demand strategy analyzer.
 * Detects all four base-and-departure patterns (RBR, DBD, RBD, DBR) on closed candles,
 * evaluates chronological zone accomplishment (opposing zone & swing breaks),
 * tracks Fresh vs Tested revisits, converts broken zones into Flip/Swap zones,
 * detects in-zone confirmations (Rejection wick, Engulfing, Micro CHoCH),
 * and computes curve posture and opposing-zone profit margin.
 */
export function analyzeSupplyDemand(rawCandles: MarketCandle[]): SupplyDemandSnapshot | null {
  const candles = sanitizeCandles(rawCandles);
  if (candles.length < 20) return null;

  const atrAt = computeRollingAtr(candles, ATR_PERIOD);
  const lastCandle = candles[candles.length - 1];
  const lastPrice = lastCandle.close;
  const currentAtr = atrAt[atrAt.length - 1] || 0;
  // Exclude the last (potentially still-forming) candle from spawning unconfirmed zones or flips.
  const lastClosedIndex = candles.length - 2;
  const swings = detectConfirmedSwings(candles, lastClosedIndex);

  const rawCandidates: RawCandidateZone[] = [];

  for (let baseStart = 2; baseStart <= lastClosedIndex - 1; baseStart++) {
    const formationAtr = atrAt[baseStart] || currentAtr;
    if (!Number.isFinite(formationAtr) || formationAtr <= 0) continue;

    // Identify leg-in direction using the 1–2 bars leading into the base.
    const legIn1 = candles[baseStart - 1];
    const legIn2 = candles[baseStart - 2];
    const legIn1Body = legIn1.close - legIn1.open;
    const legIn1Range = Math.max(legIn1.high - legIn1.low, 1e-9);
    const legIn2Move = legIn1.close - legIn2.open;
    const legIn2Span = Math.max(
      Math.max(legIn1.high, legIn2.high) - Math.min(legIn1.low, legIn2.low),
      1e-9,
    );

    let legInDir: 'up' | 'down' | null = null;
    if (
      Math.abs(legIn1Body) >= formationAtr * 0.45 &&
      Math.abs(legIn1Body) / legIn1Range >= 0.45
    ) {
      legInDir = legIn1Body > 0 ? 'up' : 'down';
    } else if (
      Math.abs(legIn2Move) >= formationAtr * 0.7 &&
      Math.abs(legIn2Move) / legIn2Span >= 0.42
    ) {
      legInDir = legIn2Move > 0 ? 'up' : 'down';
    }
    if (!legInDir) continue;

    // Validate 1 to MAX_BASE_CANDLES tight consolidation candles.
    for (let baseLen = 1; baseLen <= MAX_BASE_CANDLES; baseLen++) {
      const baseEnd = baseStart + baseLen - 1;
      if (baseEnd + 1 > lastClosedIndex) break;

      let validBase = true;
      let baseHigh = -Infinity;
      let baseLow = Infinity;
      let maxBodyTop = -Infinity;
      let minBodyBottom = Infinity;

      for (let k = baseStart; k <= baseEnd; k++) {
        const b = candles[k];
        const bRange = Math.max(b.high - b.low, 1e-9);
        const bBody = Math.abs(b.close - b.open);
        if (bBody / bRange > 0.55 || bRange > formationAtr * 1.15) {
          validBase = false;
          break;
        }
        if (b.high > baseHigh) baseHigh = b.high;
        if (b.low < baseLow) baseLow = b.low;
        const bodyTop = Math.max(b.open, b.close);
        const bodyBottom = Math.min(b.open, b.close);
        if (bodyTop > maxBodyTop) maxBodyTop = bodyTop;
        if (bodyBottom < minBodyBottom) minBodyBottom = bodyBottom;
      }
      if (!validBase) break;

      // Evaluate 1-bar or 2-bar explosive departure leg.
      let departureEndIndex = -1;
      let legOutDir: 'up' | 'down' | null = null;
      let departureAtrMultiple = 0;

      const dep1 = candles[baseEnd + 1];
      const dep1Body = dep1.close - dep1.open;
      const dep1Range = Math.max(dep1.high - dep1.low, 1e-9);
      const dep1Atr = Math.abs(dep1Body) / formationAtr;
      const dep1RangeAtr = dep1Range / formationAtr;

      if (
        dep1.close > baseHigh &&
        dep1Body > 0 &&
        dep1Body / dep1Range >= 0.55 &&
        (dep1RangeAtr >= 1.35 || dep1Atr >= 1.0)
      ) {
        legOutDir = 'up';
        departureEndIndex = baseEnd + 1;
        departureAtrMultiple = Math.max(dep1RangeAtr, dep1Atr);
      } else if (
        dep1.close < baseLow &&
        dep1Body < 0 &&
        Math.abs(dep1Body) / dep1Range >= 0.55 &&
        (dep1RangeAtr >= 1.35 || dep1Atr >= 1.0)
      ) {
        legOutDir = 'down';
        departureEndIndex = baseEnd + 1;
        departureAtrMultiple = Math.max(dep1RangeAtr, dep1Atr);
      } else if (baseEnd + 2 <= lastClosedIndex) {
        const dep2 = candles[baseEnd + 2];
        const netMove = dep2.close - dep1.open;
        const combinedHigh = Math.max(dep1.high, dep2.high);
        const combinedLow = Math.min(dep1.low, dep2.low);
        const combinedSpan = Math.max(combinedHigh - combinedLow, 1e-9);
        const netAtr = Math.abs(netMove) / formationAtr;
        if (
          dep2.close > baseHigh &&
          netMove > 0 &&
          netMove / combinedSpan >= 0.5 &&
          netAtr >= 1.35
        ) {
          legOutDir = 'up';
          departureEndIndex = baseEnd + 2;
          departureAtrMultiple = netAtr;
        } else if (
          dep2.close < baseLow &&
          netMove < 0 &&
          Math.abs(netMove) / combinedSpan >= 0.5 &&
          netAtr >= 1.35
        ) {
          legOutDir = 'down';
          departureEndIndex = baseEnd + 2;
          departureAtrMultiple = netAtr;
        }
      }

      if (!legOutDir || departureEndIndex < 0) continue;

      const side: SupplyDemandSide = legOutDir === 'up' ? 'Demand' : 'Supply';
      const pattern: SupplyDemandPattern =
        legInDir === 'up' && legOutDir === 'up'
          ? 'RBR'
          : legInDir === 'down' && legOutDir === 'down'
            ? 'DBD'
            : legInDir === 'up' && legOutDir === 'down'
              ? 'RBD'
              : 'DBR';
      const category: SupplyDemandCategory =
        pattern === 'RBR' || pattern === 'DBD' ? 'continuation' : 'reversal';

      let proximal = side === 'Demand' ? maxBodyTop : minBodyBottom;
      let distal = side === 'Demand' ? baseLow : baseHigh;

      if (category === 'reversal') {
        if (side === 'Demand' && legIn1.low < distal && proximal - legIn1.low <= formationAtr * 2.4) {
          distal = legIn1.low;
        } else if (
          side === 'Supply' &&
          legIn1.high > distal &&
          legIn1.high - proximal <= formationAtr * 2.4
        ) {
          distal = legIn1.high;
        }
      }

      if (side === 'Demand' && proximal <= distal) proximal = baseHigh;
      if (side === 'Supply' && distal <= proximal) proximal = baseLow;

      const zoneHeight = Math.abs(proximal - distal);
      const zoneHeightAtr = zoneHeight / formationAtr;
      if (zoneHeightAtr < 0.12 || zoneHeightAtr > 2.4) continue;

      const lifecycle = evaluateZoneLifecycle(
        candles,
        departureEndIndex,
        side,
        proximal,
        distal,
        lastClosedIndex,
      );

      rawCandidates.push({
        id: `${pattern}-${candles[baseStart].timestamp}-${candles[departureEndIndex].timestamp}`,
        side,
        pattern,
        category,
        proximal,
        distal,
        baseStartIdx: baseStart,
        baseEndIdx: baseEnd,
        departureEndIdx: departureEndIndex,
        baseLen,
        departureAtrMultiple,
        zoneHeightAtr,
        formationAtr,
        broken: lifecycle.broken,
        brokenIndex: lifecycle.brokenIndex,
        touchCount: lifecycle.touchCount,
      });
    }
  }

  // Chronological accomplishment check & conversion of broken zones into Flip/Swap zones.
  const regularCandidates: SupplyDemandZone[] = [];
  const flipCandidates: SupplyDemandZone[] = [];

  for (let i = 0; i < rawCandidates.length; i++) {
    const raw = rawCandidates[i];
    const accomplishment = evaluateAccomplishment(raw, candles, swings, rawCandidates, lastClosedIndex);

    if (!raw.broken) {
      const state: SupplyDemandState = raw.touchCount === 0 ? 'fresh' : 'tested';
      const strength: SupplyDemandZone['strength'] =
        (raw.departureAtrMultiple >= 2.0 && state === 'fresh') ||
        raw.departureAtrMultiple >= 2.4 ||
        (accomplishment.brokeOpposingZone && accomplishment.brokeSwing)
          ? 'strong'
          : 'standard';

      const latestConfirmation = detectInZoneConfirmation(
        candles,
        atrAt,
        raw.departureEndIdx,
        lastClosedIndex,
        raw.side,
        raw.proximal,
        raw.distal,
      );

      regularCandidates.push({
        id: raw.id,
        kind: raw.side,
        pattern: raw.pattern,
        category: raw.category,
        proximal: raw.proximal,
        distal: raw.distal,
        midPrice: (raw.proximal + raw.distal) / 2,
        baseStartTimestamp: candles[raw.baseStartIdx].timestamp,
        baseEndTimestamp: candles[raw.baseEndIdx].timestamp,
        departureTimestamp: candles[raw.departureEndIdx].timestamp,
        state,
        touchCount: raw.touchCount,
        baseCandleCount: raw.baseLen,
        departureAtrMultiple: Math.round(raw.departureAtrMultiple * 100) / 100,
        zoneHeightAtr: Math.round(raw.zoneHeightAtr * 100) / 100,
        strength,
        distanceFromPrice: distanceFromPriceToZone(lastPrice, raw.proximal, raw.distal),
        isFlip: false,
        accomplishment,
        latestConfirmation,
        oddsScore: emptyOddsScore(),
      });
    } else if (raw.brokenIndex > raw.departureEndIdx && raw.brokenIndex <= lastClosedIndex) {
      // Spawn a role-reversed Flip/Swap zone when a closed candle closes through distal.
      const flipSide: SupplyDemandSide = raw.side === 'Demand' ? 'Supply' : 'Demand';
      const flipProximal = raw.distal;
      const flipDistal = raw.proximal;
      const flipLifecycle = evaluateZoneLifecycle(
        candles,
        raw.brokenIndex,
        flipSide,
        flipProximal,
        flipDistal,
        lastClosedIndex,
      );
      if (flipLifecycle.broken) continue;

      const flipState: SupplyDemandState = flipLifecycle.touchCount === 0 ? 'fresh' : 'tested';
      const flipConfirmation = detectInZoneConfirmation(
        candles,
        atrAt,
        raw.brokenIndex,
        lastClosedIndex,
        flipSide,
        flipProximal,
        flipDistal,
      );
      const breakCandle = candles[raw.brokenIndex];
      const flipStrength: SupplyDemandZone['strength'] =
        (raw.departureAtrMultiple >= 1.8 && flipState === 'fresh') ||
        accomplishment.brokeOpposingZone ||
        accomplishment.brokeSwing
          ? 'strong'
          : 'standard';

      flipCandidates.push({
        id: `FLIP-${raw.id}-${breakCandle.timestamp}`,
        kind: flipSide,
        pattern: raw.pattern,
        category: raw.category,
        proximal: flipProximal,
        distal: flipDistal,
        midPrice: (flipProximal + flipDistal) / 2,
        baseStartTimestamp: candles[raw.baseStartIdx].timestamp,
        baseEndTimestamp: candles[raw.baseEndIdx].timestamp,
        departureTimestamp: breakCandle.timestamp,
        state: flipState,
        touchCount: flipLifecycle.touchCount,
        baseCandleCount: raw.baseLen,
        departureAtrMultiple: Math.round(raw.departureAtrMultiple * 100) / 100,
        zoneHeightAtr: Math.round(raw.zoneHeightAtr * 100) / 100,
        strength: flipStrength,
        distanceFromPrice: distanceFromPriceToZone(lastPrice, flipProximal, flipDistal),
        isFlip: true,
        originSide: raw.side,
        flippedAtTimestamp: breakCandle.timestamp,
        accomplishment,
        latestConfirmation: flipConfirmation,
        oddsScore: emptyOddsScore(),
      });
    }
  }

  // Deduplicate overlapping same-side regular zones, keeping the freshest/strongest/accomplished shelf.
  const rankedRegular = [...regularCandidates].sort((a, b) => {
    const prioDiff = zonePriority(b) - zonePriority(a);
    if (Math.abs(prioDiff) > 1e-6) return prioDiff;
    return b.departureTimestamp - a.departureTimestamp;
  });

  const activeRegular: SupplyDemandZone[] = [];
  for (const zone of rankedRegular) {
    const overlapsExisting = activeRegular.some(
      (kept) => kept.kind === zone.kind && zoneOverlapRatio(kept, zone) >= 0.4,
    );
    if (overlapsExisting) continue;
    activeRegular.push(zone);
  }

  const zones = activeRegular
    .sort((a, b) => {
      const distDiff = a.distanceFromPrice - b.distanceFromPrice;
      if (Math.abs(distDiff) > 1e-9) return distDiff;
      return zonePriority(b) - zonePriority(a);
    })
    .slice(0, MAX_ACTIVE_ZONES);

  // Deduplicate flip zones against each other and avoid stacking directly over an identical active zone.
  const rankedFlips = [...flipCandidates].sort((a, b) => {
    const prioDiff = zonePriority(b) - zonePriority(a);
    if (Math.abs(prioDiff) > 1e-6) return prioDiff;
    return (b.flippedAtTimestamp ?? 0) - (a.flippedAtTimestamp ?? 0);
  });

  const activeFlips: SupplyDemandZone[] = [];
  for (const flip of rankedFlips) {
    const overlapsFlip = activeFlips.some(
      (kept) => kept.kind === flip.kind && zoneOverlapRatio(kept, flip) >= 0.45,
    );
    const overlapsRegular = zones.some(
      (reg) => reg.kind === flip.kind && zoneOverlapRatio(reg, flip) >= 0.65,
    );
    if (overlapsFlip || overlapsRegular) continue;
    activeFlips.push(flip);
  }

  const flipZones = activeFlips
    .sort((a, b) => {
      const distDiff = a.distanceFromPrice - b.distanceFromPrice;
      if (Math.abs(distDiff) > 1e-9) return distDiff;
      return zonePriority(b) - zonePriority(a);
    })
    .slice(0, MAX_FLIP_ZONES);

  const demandZones = zones.filter((z) => z.kind === 'Demand');
  const supplyZones = zones.filter((z) => z.kind === 'Supply');
  const freshCount = zones.filter((z) => z.state === 'fresh').length;
  const testedCount = zones.length - freshCount;
  const accomplishedCount =
    zones.filter((z) => z.accomplishment.label !== null).length +
    flipZones.filter((z) => z.accomplishment.label !== null).length;
  const confirmedCount =
    zones.filter((z) => z.latestConfirmation !== null).length +
    flipZones.filter((z) => z.latestConfirmation !== null).length;

  // Nearest active Demand at or below current price (including if price is currently inside it).
  const nearestDemand =
    demandZones
      .filter((z) => z.distal <= lastPrice)
      .sort((a, b) => a.distanceFromPrice - b.distanceFromPrice || zonePriority(b) - zonePriority(a))[0] ??
    null;

  // Nearest active Supply at or above current price (including if price is currently inside it).
  const nearestSupply =
    supplyZones
      .filter((z) => z.distal >= lastPrice)
      .sort((a, b) => a.distanceFromPrice - b.distanceFromPrice || zonePriority(b) - zonePriority(a))[0] ??
    null;

  let curveLocation: SupplyDemandCurveLocation = 'Undefined';
  let curvePercentile: number | null = null;
  if (nearestDemand && nearestSupply && nearestSupply.proximal > nearestDemand.proximal) {
    const span = nearestSupply.proximal - nearestDemand.proximal;
    curvePercentile = Math.min(
      100,
      Math.max(0, Math.round(((lastPrice - nearestDemand.proximal) / span) * 100)),
    );
    curveLocation =
      curvePercentile <= 35 ? 'Low' : curvePercentile >= 65 ? 'High' : 'Equilibrium';
  }

  const roomToSupplyAtr =
    nearestSupply && currentAtr > 0
      ? Math.round((Math.max(0, nearestSupply.proximal - lastPrice) / currentAtr) * 100) / 100
      : null;
  const roomToDemandAtr =
    nearestDemand && currentAtr > 0
      ? Math.round((Math.max(0, lastPrice - nearestDemand.proximal) / currentAtr) * 100) / 100
      : null;

  let bias: SupplyDemandBias = 'Balanced';
  const latestDeparture = [...zones].sort((a, b) => b.departureTimestamp - a.departureTimestamp)[0];
  if (curveLocation === 'Low' && nearestDemand) {
    bias = 'Demand Control';
  } else if (curveLocation === 'High' && nearestSupply) {
    bias = 'Supply Control';
  } else if (demandZones.length > supplyZones.length + 1) {
    bias = 'Demand Control';
  } else if (supplyZones.length > demandZones.length + 1) {
    bias = 'Supply Control';
  } else if (latestDeparture && latestDeparture.state === 'fresh') {
    bias = latestDeparture.kind === 'Demand' ? 'Demand Control' : 'Supply Control';
  }

  const scoredZones = zones.map((zone) => ({
    ...zone,
    oddsScore: computeOddsScore(zone, curveLocation, roomToSupplyAtr, roomToDemandAtr),
  }));
  const scoredFlipZones = flipZones.map((flip) => ({
    ...flip,
    oddsScore: computeOddsScore(flip, curveLocation, roomToSupplyAtr, roomToDemandAtr),
  }));
  const scoredNearestDemand = nearestDemand
    ? (scoredZones.find((z) => z.id === nearestDemand.id) ?? null)
    : null;
  const scoredNearestSupply = nearestSupply
    ? (scoredZones.find((z) => z.id === nearestSupply.id) ?? null)
    : null;

  return {
    lastPrice,
    lastTimestamp: lastCandle.timestamp,
    candleCount: candles.length,
    atr14: currentAtr,
    zoneCount: scoredZones.length,
    demandCount: demandZones.length,
    supplyCount: supplyZones.length,
    freshCount,
    testedCount,
    flipCount: scoredFlipZones.length,
    accomplishedCount,
    confirmedCount,
    nearestDemand: scoredNearestDemand,
    nearestSupply: scoredNearestSupply,
    roomToSupplyAtr,
    roomToDemandAtr,
    curveLocation,
    curvePercentile,
    bias,
    zones: scoredZones,
    flipZones: scoredFlipZones,
  };
}
