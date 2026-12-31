import type { MarketCandle } from '@/lib/live-market-structure';

export type SupplyDemandSide = 'Demand' | 'Supply';
export type SupplyDemandPattern = 'RBR' | 'DBD' | 'RBD' | 'DBR';
export type SupplyDemandCategory = 'continuation' | 'reversal';
export type SupplyDemandState = 'fresh' | 'tested';
export type SupplyDemandCurveLocation = 'Low' | 'Equilibrium' | 'High' | 'Undefined';
export type SupplyDemandBias = 'Demand Control' | 'Supply Control' | 'Balanced';
export type StrategyMode = 'ms' | 'snd';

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
  nearestDemand: SupplyDemandZone | null;
  nearestSupply: SupplyDemandZone | null;
  roomToSupplyAtr: number | null;
  roomToDemandAtr: number | null;
  curveLocation: SupplyDemandCurveLocation;
  curvePercentile: number | null;
  bias: SupplyDemandBias;
  zones: SupplyDemandZone[];
}

const MAX_ANALYSIS_BARS = 500;
const ATR_PERIOD = 14;
const MAX_BASE_CANDLES = 4;
const MAX_ACTIVE_ZONES = 16;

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
  return freshBonus + strengthBonus + Math.min(30, z.departureAtrMultiple * 6);
}

function distanceFromPriceToZone(price: number, proximal: number, distal: number): number {
  const low = Math.min(proximal, distal);
  const high = Math.max(proximal, distal);
  if (price >= low && price <= high) return 0;
  return Math.min(Math.abs(price - low), Math.abs(price - high));
}

function evaluateZoneLifecycle(
  candles: MarketCandle[],
  departureEndIndex: number,
  side: SupplyDemandSide,
  proximal: number,
  distal: number,
): { broken: boolean; touchCount: number } {
  let touchCount = 0;
  let inZone = false;

  for (let i = departureEndIndex + 1; i < candles.length; i++) {
    const c = candles[i];
    if (side === 'Demand') {
      // Hard invalidation: a candle closes below the distal boundary.
      if (c.close < distal) {
        return { broken: true, touchCount };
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
      // Hard invalidation: a candle closes above the distal boundary.
      if (c.close > distal) {
        return { broken: true, touchCount };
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

  return { broken: false, touchCount };
}

/**
 * Standalone Supply & Demand strategy analyzer.
 * Detects all four base-and-departure patterns (RBR, DBD, RBD, DBR) on closed candles,
 * tracks Fresh vs Tested revisits, drops broken zones immediately on close-through,
 * and computes curve posture and opposing-zone profit margin.
 */
export function analyzeSupplyDemand(rawCandles: MarketCandle[]): SupplyDemandSnapshot | null {
  const candles = sanitizeCandles(rawCandles);
  if (candles.length < 20) return null;

  const atrAt = computeRollingAtr(candles, ATR_PERIOD);
  const lastCandle = candles[candles.length - 1];
  const lastPrice = lastCandle.close;
  const currentAtr = atrAt[atrAt.length - 1] || 0;
  // Exclude the last (potentially still-forming) candle from spawning unconfirmed zones.
  const lastClosedIndex = candles.length - 2;

  const candidates: SupplyDemandZone[] = [];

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

      // Proximal uses the inner body boundary of the base; distal uses the outer wick extreme.
      // For reversal turns, include the leg-in extreme when it forms the outer pivot without blowing out zone height.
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

      // Clamp degenerate tiny doji bodies to full base edge if needed.
      if (side === 'Demand' && proximal <= distal) proximal = baseHigh;
      if (side === 'Supply' && distal <= proximal) proximal = baseLow;

      const zoneHeight = Math.abs(proximal - distal);
      const zoneHeightAtr = zoneHeight / formationAtr;
      if (zoneHeightAtr < 0.12 || zoneHeightAtr > 2.4) continue;

      const { broken, touchCount } = evaluateZoneLifecycle(
        candles,
        departureEndIndex,
        side,
        proximal,
        distal,
      );
      if (broken) continue;

      const state: SupplyDemandState = touchCount === 0 ? 'fresh' : 'tested';
      const strength: SupplyDemandZone['strength'] =
        (departureAtrMultiple >= 2.0 && state === 'fresh') || departureAtrMultiple >= 2.4
          ? 'strong'
          : 'standard';

      candidates.push({
        id: `${pattern}-${candles[baseStart].timestamp}-${candles[departureEndIndex].timestamp}`,
        kind: side,
        pattern,
        category,
        proximal,
        distal,
        midPrice: (proximal + distal) / 2,
        baseStartTimestamp: candles[baseStart].timestamp,
        baseEndTimestamp: candles[baseEnd].timestamp,
        departureTimestamp: candles[departureEndIndex].timestamp,
        state,
        touchCount,
        baseCandleCount: baseLen,
        departureAtrMultiple: Math.round(departureAtrMultiple * 100) / 100,
        zoneHeightAtr: Math.round(zoneHeightAtr * 100) / 100,
        strength,
        distanceFromPrice: distanceFromPriceToZone(lastPrice, proximal, distal),
      });
    }
  }

  // Deduplicate overlapping same-side zones, keeping the freshest/strongest shelf.
  const ranked = [...candidates].sort((a, b) => {
    const prioDiff = zonePriority(b) - zonePriority(a);
    if (Math.abs(prioDiff) > 1e-6) return prioDiff;
    return b.departureTimestamp - a.departureTimestamp;
  });

  const activeZones: SupplyDemandZone[] = [];
  for (const zone of ranked) {
    const overlapsExisting = activeZones.some(
      (kept) => kept.kind === zone.kind && zoneOverlapRatio(kept, zone) >= 0.4,
    );
    if (overlapsExisting) continue;
    activeZones.push(zone);
  }

  // Keep the most relevant unbroken zones nearest to current price.
  const zones = activeZones
    .sort((a, b) => {
      const distDiff = a.distanceFromPrice - b.distanceFromPrice;
      if (Math.abs(distDiff) > 1e-9) return distDiff;
      return zonePriority(b) - zonePriority(a);
    })
    .slice(0, MAX_ACTIVE_ZONES);

  const demandZones = zones.filter((z) => z.kind === 'Demand');
  const supplyZones = zones.filter((z) => z.kind === 'Supply');
  const freshCount = zones.filter((z) => z.state === 'fresh').length;
  const testedCount = zones.length - freshCount;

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

  return {
    lastPrice,
    lastTimestamp: lastCandle.timestamp,
    candleCount: candles.length,
    atr14: currentAtr,
    zoneCount: zones.length,
    demandCount: demandZones.length,
    supplyCount: supplyZones.length,
    freshCount,
    testedCount,
    nearestDemand,
    nearestSupply,
    roomToSupplyAtr,
    roomToDemandAtr,
    curveLocation,
    curvePercentile,
    bias,
    zones,
  };
}
