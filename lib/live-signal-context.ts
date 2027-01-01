import type { MarketCandle, MarketStructureSnapshot, StructureFinding } from '@/lib/live-market-structure';
import { calculateWilderAtr14 } from '@/lib/ohlc-market-structure';
import { fetchNormalizedMacroCalendar } from '@/lib/forex-factory-adapter';
import { getAffectedPairsForCurrency } from '@/lib/macro-news';
import { MARKET_PAIRS } from '@/lib/trading-data';

export interface SignalSessionContext {
  timestampUtc: string;
  weekdayUtc: string;
  state: 'overlap' | 'active' | 'rollover' | 'weekend';
  activeSessions: string[];
  label: string;
  liquidityNote: string;
  isCryptoPair: boolean;
}

export interface SignalNewsEventSummary {
  title: string;
  currency: string;
  impact: string;
  timestampUtc: string;
  minutesFromNow: number;
  status: 'imminent' | 'upcoming' | 'recent_release';
  forecast: string;
  previous: string;
  actual?: string;
}

export interface SignalNewsContext {
  status: 'ok' | 'unavailable';
  pairExposedToUsd: boolean;
  imminentHighImpactRisk: boolean;
  note: string;
  events: SignalNewsEventSummary[];
}

export interface SignalVolatilityContext {
  atr14: number;
  atr14PctOfPrice: number;
  slBuffer035xAtr: number;
  latestBarRange: number;
  recent5AvgRange: number;
  regime: 'Compressed' | 'Normal' | 'Expanding';
  windowHigh: number;
  windowLow: number;
  windowEquilibrium: number;
  priceLocation: 'Premium' | 'Equilibrium' | 'Discount';
  rangePercentile: number;
}

export interface SignalReferenceLevels {
  timezone: 'UTC';
  currentDayOpen: number | null;
  currentDayHigh: number | null;
  currentDayLow: number | null;
  previousDayHigh: number | null;
  previousDayLow: number | null;
  previousDayClose: number | null;
  pdhSweptToday: boolean | null;
  pdlSweptToday: boolean | null;
  weeklyOpen: number | null;
  previousWeekHigh: number | null;
  previousWeekLow: number | null;
  coverageNote: string;
}

export interface TrimmedStructureSummary {
  bias: 'Bullish' | 'Bearish' | 'Range';
  internalBias: 'Bullish' | 'Bearish' | 'Range';
  swingHigh: number | null;
  swingLow: number | null;
  protectedHigh: number | null;
  protectedLow: number | null;
  dealingRange: {
    high: number;
    low: number;
    equilibrium: number;
    oteLow: number;
    oteHigh: number;
    location: 'Premium' | 'Equilibrium' | 'Discount';
    percentile: number;
    inOte: boolean;
  } | null;
  recentBreaks: Array<{
    kind: string;
    direction: string;
    structureTier?: string;
    price?: number;
    timestamp?: number;
  }>;
  recentSweeps: Array<{
    kind: string;
    direction: string;
    price?: number;
    timestamp?: number;
  }>;
  activeZonesNearby: Array<{
    kind: string;
    direction: string;
    zoneLow?: number;
    zoneHigh?: number;
    meanThreshold?: number;
    zoneState?: string;
    touchCount?: number;
    latestConfirmation?: string;
    invertedFrom?: string;
    quality?: string;
    obOverlap?: boolean;
    structuralContext?: boolean;
    confluenceTier?: string;
    signalScore?: number;
    distanceFromPrice?: number;
    timestamp?: number;
  }>;
  activeEqualLevels: Array<{
    kind: string;
    direction: string;
    price?: number;
    distanceFromPrice?: number;
  }>;
  omittedFindingsCount: number;
}

export function getPairPrecision(pair: string): number {
  const clean = pair.trim().toUpperCase();
  const match = MARKET_PAIRS.find((item) => item.symbol.toUpperCase() === clean);
  if (match) return match.decimals;
  if (clean.includes('JPY')) return 3;
  if (clean.includes('XAU') || clean.includes('BTC') || clean.includes('ETH')) return 2;
  return 5;
}

function roundPrice(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function getZoneOffsetMinutes(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const asUtc = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    Number(map.hour),
    Number(map.minute),
    Number(map.second)
  );
  return Math.round((asUtc - date.getTime()) / 60_000);
}

/**
 * Computes DST-aware UTC session context for the current instant.
 */
export function buildSessionContext(nowMs: number, pair: string): SignalSessionContext {
  const now = new Date(nowMs);
  const isCryptoPair = /^(BTC|ETH|SOL|XRP|BNB|ADA|DOGE|AVAX|LINK)\//i.test(pair.trim());
  const weekdayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const weekdayIndex = now.getUTCDay();
  const minuteUtc = now.getUTCHours() * 60 + now.getUTCMinutes();

  const londonDst = getZoneOffsetMinutes(now, 'Europe/London') > 0;
  const newYorkDst = getZoneOffsetMinutes(now, 'America/New_York') > -300;

  // Institutional windows expressed in UTC minutes.
  const asianOpen = 0; // 00:00 UTC
  const asianClose = 9 * 60; // 09:00 UTC
  const londonOpen = (londonDst ? 7 : 8) * 60;
  const londonClose = (londonDst ? 16 : 17) * 60;
  const nyOpen = (newYorkDst ? 12 : 13) * 60;
  const nyClose = (newYorkDst ? 21 : 22) * 60;

  // FX closed between Friday 22:00 UTC (21:00 DST) and Sunday 22:00 UTC (21:00 DST).
  const isWeekend =
    weekdayIndex === 6 ||
    (weekdayIndex === 5 && minuteUtc >= nyClose) ||
    (weekdayIndex === 0 && minuteUtc < nyClose);

  const activeSessions: string[] = [];
  if (!isWeekend) {
    if (minuteUtc >= asianOpen && minuteUtc < asianClose) activeSessions.push('Asian');
    if (minuteUtc >= londonOpen && minuteUtc < londonClose) activeSessions.push('London');
    if (minuteUtc >= nyOpen && minuteUtc < nyClose) activeSessions.push('New York');
  }

  let state: SignalSessionContext['state'];
  let label: string;
  let liquidityNote: string;

  if (isWeekend) {
    state = 'weekend';
    label = isCryptoPair ? 'Weekend (Crypto 24/7, FX Closed)' : 'FX Weekend Market Closed';
    liquidityNote = isCryptoPair
      ? 'Crypto trades continuously, though weekend institutional participation can be thinner with sharper stop-runs.'
      : 'Interbank FX market is closed for the weekend. Prefer HOLD until regular weekly liquidity resumes.';
  } else if (activeSessions.includes('London') && activeSessions.includes('New York')) {
    state = 'overlap';
    label = 'London–New York Overlap';
    liquidityNote = 'Peak global liquidity and tightest spreads. Breakout continuation and clean displacement are most reliable.';
  } else if (activeSessions.length > 0) {
    state = 'active';
    label = `${activeSessions.join(' / ')} Session`;
    if (activeSessions.includes('London') || activeSessions.includes('New York')) {
      liquidityNote = 'Active primary killzone liquidity; expect directional follow-through around key levels.';
    } else {
      liquidityNote = 'Asian session liquidity is generally lower and more range-bound for non-JPY/AUD pairs; watch for false breakouts.';
    }
  } else {
    state = 'rollover';
    label = 'Inter-Session / Rollover Window';
    liquidityNote = 'Thin liquidity and wider spreads around daily bank rollover. Avoid forcing entries unless structure is unusually clear.';
  }

  return {
    timestampUtc: now.toISOString(),
    weekdayUtc: weekdayNames[weekdayIndex],
    state,
    activeSessions,
    label,
    liquidityNote,
    isCryptoPair,
  };
}

function isPairExposedToUsd(pair: string): boolean {
  const clean = pair.trim().toUpperCase();
  if (clean.split('/').includes('USD')) return true;
  return getAffectedPairsForCurrency('USD').some((item) => item.symbol.toUpperCase() === clean);
}

/**
 * Fetches recent/upcoming High-impact USD macro releases within [-2h, +24h] with a strict timeout.
 */
export async function buildMacroNewsContext(pair: string, nowMs: number): Promise<SignalNewsContext> {
  const pairExposedToUsd = isPairExposedToUsd(pair);
  const timeoutPromise = new Promise<null>((resolve) => {
    const timer = setTimeout(() => resolve(null), 3000);
    // Avoid keeping Node event loop alive unnecessarily.
    if (typeof timer.unref === 'function') timer.unref();
  });

  try {
    const calendar = await Promise.race([fetchNormalizedMacroCalendar(), timeoutPromise]);
    if (!calendar) {
      return {
        status: 'unavailable',
        pairExposedToUsd,
        imminentHighImpactRisk: false,
        note: 'Economic calendar could not be reached in time. Do not assume the news window is clear.',
        events: [],
      };
    }

    const windowStart = nowMs - 2 * 3_600_000;
    const windowEnd = nowMs + 24 * 3_600_000;

    const events: SignalNewsEventSummary[] = calendar.events
      .filter((event) => !event.isAllDayOrTentative && event.timestampUtcMs >= windowStart && event.timestampUtcMs <= windowEnd)
      .sort((a, b) => a.timestampUtcMs - b.timestampUtcMs)
      .slice(0, 6)
      .map((event) => {
        const minutesFromNow = Math.round((event.timestampUtcMs - nowMs) / 60_000);
        const status: SignalNewsEventSummary['status'] =
          minutesFromNow >= -15 && minutesFromNow <= 60
            ? 'imminent'
            : minutesFromNow < -15
            ? 'recent_release'
            : 'upcoming';
        return {
          title: event.title,
          currency: event.currency,
          impact: event.impact,
          timestampUtc: new Date(event.timestampUtcMs).toISOString(),
          minutesFromNow,
          status,
          forecast: event.forecast,
          previous: event.previous,
          ...(event.actual ? { actual: event.actual } : {}),
        };
      });

    const imminentHighImpactRisk =
      pairExposedToUsd && events.some((event) => event.status === 'imminent');

    const note = imminentHighImpactRisk
      ? 'High-impact USD news is imminent or just released (within -15m to +60m). Spreads and whipsaw risk are elevated; prefer HOLD or require post-release confirmation.'
      : events.length > 0
      ? pairExposedToUsd
        ? 'High-impact USD events are scheduled within the next 24h (calendar covers High-impact USD only; non-USD local events are not tracked).'
        : 'USD High-impact calendar fetched; this cross is not directly USD-quoted (non-USD local events are not tracked).'
      : 'No High-impact USD releases within [-2h, +24h] (calendar covers High-impact USD only; non-USD local events are not tracked).';

    return {
      status: 'ok',
      pairExposedToUsd,
      imminentHighImpactRisk,
      note,
      events,
    };
  } catch {
    return {
      status: 'unavailable',
      pairExposedToUsd,
      imminentHighImpactRisk: false,
      note: 'Economic calendar lookup failed. Do not assume the news window is clear.',
      events: [],
    };
  }
}

function getUtcDayKey(timestampMs: number): string {
  return new Date(timestampMs).toISOString().slice(0, 10);
}

function getUtcWeekKey(timestampMs: number): string {
  const date = new Date(timestampMs);
  const utcDay = date.getUTCDay(); // 0 = Sun, 1 = Mon...
  const diffToMonday = utcDay === 0 ? -6 : 1 - utcDay;
  const monday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + diffToMonday));
  return monday.toISOString().slice(0, 10);
}

/**
 * Derives key UTC Daily and Weekly reference levels strictly from the supplied candles.
 * Never fabricates levels when the candle window does not cover a prior day or week.
 */
export function buildReferenceLevelsContext(
  candles: MarketCandle[],
  decimals: number
): SignalReferenceLevels {
  if (candles.length === 0) {
    return {
      timezone: 'UTC',
      currentDayOpen: null,
      currentDayHigh: null,
      currentDayLow: null,
      previousDayHigh: null,
      previousDayLow: null,
      previousDayClose: null,
      pdhSweptToday: null,
      pdlSweptToday: null,
      weeklyOpen: null,
      previousWeekHigh: null,
      previousWeekLow: null,
      coverageNote: 'Insufficient candles to compute daily/weekly levels.',
    };
  }

  const byDay = new Map<string, MarketCandle[]>();
  const byWeek = new Map<string, MarketCandle[]>();

  for (const candle of candles) {
    const dayKey = getUtcDayKey(candle.timestamp);
    const weekKey = getUtcWeekKey(candle.timestamp);
    const dayList = byDay.get(dayKey);
    if (dayList) dayList.push(candle);
    else byDay.set(dayKey, [candle]);

    const weekList = byWeek.get(weekKey);
    if (weekList) weekList.push(candle);
    else byWeek.set(weekKey, [candle]);
  }

  const dayKeys = Array.from(byDay.keys()).sort();
  const weekKeys = Array.from(byWeek.keys()).sort();

  const currentDayBars = byDay.get(dayKeys[dayKeys.length - 1]) || [];
  const previousDayBars = dayKeys.length >= 2 ? byDay.get(dayKeys[dayKeys.length - 2]) || [] : [];
  const currentWeekBars = byWeek.get(weekKeys[weekKeys.length - 1]) || [];
  const previousWeekBars = weekKeys.length >= 2 ? byWeek.get(weekKeys[weekKeys.length - 2]) || [] : [];

  const currentDayOpen = currentDayBars.length ? roundPrice(currentDayBars[0].open, decimals) : null;
  const currentDayHigh = currentDayBars.length
    ? roundPrice(Math.max(...currentDayBars.map((bar) => bar.high)), decimals)
    : null;
  const currentDayLow = currentDayBars.length
    ? roundPrice(Math.min(...currentDayBars.map((bar) => bar.low)), decimals)
    : null;

  // Only emit PDH/PDL when we actually saw a prior UTC day with at least 2 bars (or daily candles).
  const hasUsablePrevDay = previousDayBars.length >= 2 || (previousDayBars.length === 1 && dayKeys.length >= 4);
  const previousDayHigh = hasUsablePrevDay
    ? roundPrice(Math.max(...previousDayBars.map((bar) => bar.high)), decimals)
    : null;
  const previousDayLow = hasUsablePrevDay
    ? roundPrice(Math.min(...previousDayBars.map((bar) => bar.low)), decimals)
    : null;
  const previousDayClose = hasUsablePrevDay
    ? roundPrice(previousDayBars[previousDayBars.length - 1].close, decimals)
    : null;

  const pdhSweptToday =
    previousDayHigh !== null && currentDayHigh !== null ? currentDayHigh > previousDayHigh : null;
  const pdlSweptToday =
    previousDayLow !== null && currentDayLow !== null ? currentDayLow < previousDayLow : null;

  // Only treat weekly open as authoritative if a previous week also appears in the dataset
  // (otherwise the first bar of the dataset may simply be mid-week).
  const hasFullCurrentWeekStart = weekKeys.length >= 2 && currentWeekBars.length > 0;
  const weeklyOpen = hasFullCurrentWeekStart ? roundPrice(currentWeekBars[0].open, decimals) : null;

  const hasUsablePrevWeek = weekKeys.length >= 3 && previousWeekBars.length > 0;
  const previousWeekHigh = hasUsablePrevWeek
    ? roundPrice(Math.max(...previousWeekBars.map((bar) => bar.high)), decimals)
    : null;
  const previousWeekLow = hasUsablePrevWeek
    ? roundPrice(Math.min(...previousWeekBars.map((bar) => bar.low)), decimals)
    : null;

  const missingParts: string[] = [];
  if (previousDayHigh === null) missingParts.push('PDH/PDL');
  if (weeklyOpen === null) missingParts.push('Weekly Open');
  if (previousWeekHigh === null) missingParts.push('PWH/PWL');

  const coverageNote =
    missingParts.length === 0
      ? `Covers ${dayKeys.length} UTC days and ${weekKeys.length} UTC weeks.`
      : `Covers ${dayKeys.length} UTC day(s) and ${weekKeys.length} UTC week(s); ${missingParts.join(', ')} unavailable in loaded history.`;

  return {
    timezone: 'UTC',
    currentDayOpen,
    currentDayHigh,
    currentDayLow,
    previousDayHigh,
    previousDayLow,
    previousDayClose,
    pdhSweptToday,
    pdlSweptToday,
    weeklyOpen,
    previousWeekHigh,
    previousWeekLow,
    coverageNote,
  };
}

/**
 * Computes Wilder ATR(14), volatility regime, and price percentile inside the analysis window.
 */
export function buildVolatilityContext(
  candles: MarketCandle[],
  decimals: number
): SignalVolatilityContext | null {
  if (candles.length < 15) return null;
  const ohlcBars = candles.map((candle) => ({
    time: Math.floor(candle.timestamp / 1000),
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
  }));

  const atrRaw = calculateWilderAtr14(ohlcBars);
  if (!Number.isFinite(atrRaw) || atrRaw <= 0) return null;

  const last = candles[candles.length - 1];
  const latestBarRange = Math.max(0, last.high - last.low);
  const recent5 = candles.slice(-5);
  const recent5AvgRange =
    recent5.reduce((sum, bar) => sum + Math.max(0, bar.high - bar.low), 0) / recent5.length;

  const ratio = recent5AvgRange / atrRaw;
  const regime: SignalVolatilityContext['regime'] =
    ratio < 0.7 ? 'Compressed' : ratio > 1.3 ? 'Expanding' : 'Normal';

  // Use last 100 candles for visible range equilibrium & premium/discount classification.
  const rangeSlice = candles.slice(-100);
  const windowHigh = Math.max(...rangeSlice.map((bar) => bar.high));
  const windowLow = Math.min(...rangeSlice.map((bar) => bar.low));
  const span = Math.max(1e-9, windowHigh - windowLow);
  const windowEquilibrium = (windowHigh + windowLow) / 2;
  const rangePercentile = Math.min(100, Math.max(0, Math.round(((last.close - windowLow) / span) * 100)));
  const priceLocation: SignalVolatilityContext['priceLocation'] =
    rangePercentile >= 55 ? 'Premium' : rangePercentile <= 45 ? 'Discount' : 'Equilibrium';

  return {
    atr14: roundPrice(atrRaw, decimals),
    atr14PctOfPrice: Math.round((atrRaw / last.close) * 10000) / 100,
    slBuffer035xAtr: roundPrice(atrRaw * 0.35, decimals),
    latestBarRange: roundPrice(latestBarRange, decimals),
    recent5AvgRange: roundPrice(recent5AvgRange, decimals),
    regime,
    windowHigh: roundPrice(windowHigh, decimals),
    windowLow: roundPrice(windowLow, decimals),
    windowEquilibrium: roundPrice(windowEquilibrium, decimals),
    priceLocation,
    rangePercentile,
  };
}

function distanceToZone(finding: StructureFinding, currentPrice: number): number {
  const low = finding.zoneLow ?? finding.price;
  const high = finding.zoneHigh ?? finding.price;
  if (low === undefined || high === undefined) return Number.POSITIVE_INFINITY;
  if (currentPrice >= low && currentPrice <= high) return 0;
  return Math.min(Math.abs(currentPrice - low), Math.abs(currentPrice - high));
}

function zoneStateRank(state: StructureFinding['zoneState']): number {
  if (state === 'fresh') return 0;
  if (state === 'partial') return 1;
  if (state === 'touched') return 2;
  return 3;
}

/**
 * Filters out filled/invalidated/mitigated noise and retains only the highest-signal
 * recent breaks, sweeps, active zones closest to price, and active equal-level clusters.
 */
export function trimStructureFindings(
  structure: MarketStructureSnapshot,
  currentPrice: number,
  decimals: number,
  atr14?: number
): TrimmedStructureSummary {
  const isActiveZone = (finding: StructureFinding) =>
    !finding.mitigated &&
    finding.zoneState !== 'filled' &&
    finding.zoneState !== 'invalidated';

  const breaks = structure.findings
    .filter((f) => f.kind === 'BOS' || f.kind === 'CHoCH')
    .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
    .slice(0, 8)
    .reverse();

  const sweeps = structure.findings
    .filter((f) => f.kind.toLowerCase().includes('sweep'))
    .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
    .slice(0, 5)
    .reverse();

  const safeAtr =
    typeof atr14 === 'number' && Number.isFinite(atr14) && atr14 > 0
      ? atr14
      : Math.max(Math.abs(currentPrice) * 0.002, 1e-6);

  // Composite rank: rewards high signalScore (confluence, freshness, confirmation, OTE/bias alignment)
  // while keeping nearby zones competitive so stale far-away zones do not crowd out immediate POIs.
  const compositeRank = (finding: StructureFinding): number => {
    const distAtr = distanceToZone(finding, currentPrice) / safeAtr;
    const proximityScore = Math.max(0, 45 - Math.min(45, distAtr * 7.5));
    const qualityScore = finding.signalScore ?? 0;
    const stateBonus = finding.zoneState === 'fresh' ? 8 : finding.zoneState === 'touched' ? 4 : 0;
    return qualityScore * 0.75 + proximityScore + stateBonus;
  };

  const activeZones = structure.findings
    .filter(
      (f) =>
        isActiveZone(f) &&
        f.quality !== 'tiny' &&
        f.quality !== 'small' &&
        (f.kind === 'FVG' ||
          f.kind === 'IFVG' ||
          f.kind === 'Order Block' ||
          f.kind === 'Breaker Block' ||
          f.kind === 'BPR')
    )
    .sort((a, b) => {
      const rankDiff = compositeRank(b) - compositeRank(a);
      if (Math.abs(rankDiff) > 1e-6) return rankDiff;
      const distDiff = distanceToZone(a, currentPrice) - distanceToZone(b, currentPrice);
      if (Math.abs(distDiff) > 1e-9) return distDiff;
      return zoneStateRank(a.zoneState) - zoneStateRank(b.zoneState);
    })
    .slice(0, 12);

  const activeEqualLevels = structure.findings
    .filter((f) => f.kind === 'Equal highs' || f.kind === 'Equal lows')
    .sort((a, b) => distanceToZone(a, currentPrice) - distanceToZone(b, currentPrice))
    .slice(0, 6);

  const keptCount = breaks.length + sweeps.length + activeZones.length + activeEqualLevels.length;

  return {
    bias: structure.bias,
    internalBias: structure.internalBias,
    swingHigh: structure.swingHigh !== null ? roundPrice(structure.swingHigh, decimals) : null,
    swingLow: structure.swingLow !== null ? roundPrice(structure.swingLow, decimals) : null,
    protectedHigh:
      structure.protectedHigh !== null ? roundPrice(structure.protectedHigh, decimals) : null,
    protectedLow:
      structure.protectedLow !== null ? roundPrice(structure.protectedLow, decimals) : null,
    dealingRange: structure.dealingRange
      ? {
          high: roundPrice(structure.dealingRange.high, decimals),
          low: roundPrice(structure.dealingRange.low, decimals),
          equilibrium: roundPrice(structure.dealingRange.equilibrium, decimals),
          oteLow: roundPrice(structure.dealingRange.oteLow, decimals),
          oteHigh: roundPrice(structure.dealingRange.oteHigh, decimals),
          location: structure.dealingRange.location,
          percentile: structure.dealingRange.percentile,
          inOte: structure.dealingRange.inOte,
        }
      : null,
    recentBreaks: breaks.map((f) => ({
      kind: f.kind,
      direction: f.direction,
      ...(f.structureTier ? { structureTier: f.structureTier } : {}),
      price: f.price !== undefined ? roundPrice(f.price, decimals) : undefined,
      timestamp: f.timestamp,
    })),
    recentSweeps: sweeps.map((f) => ({
      kind: f.kind,
      direction: f.direction,
      price: f.price !== undefined ? roundPrice(f.price, decimals) : undefined,
      timestamp: f.timestamp,
    })),
    activeZonesNearby: activeZones.map((f) => {
      const dist = distanceToZone(f, currentPrice);
      return {
        kind: f.kind,
        direction: f.direction,
        zoneLow: f.zoneLow !== undefined ? roundPrice(f.zoneLow, decimals) : undefined,
        zoneHigh: f.zoneHigh !== undefined ? roundPrice(f.zoneHigh, decimals) : undefined,
        ...(f.meanThreshold !== undefined
          ? { meanThreshold: roundPrice(f.meanThreshold, decimals) }
          : {}),
        zoneState: f.zoneState,
        ...(f.touchCount !== undefined ? { touchCount: f.touchCount } : {}),
        ...(f.latestConfirmation ? { latestConfirmation: f.latestConfirmation.label } : {}),
        ...(f.invertedFrom ? { invertedFrom: f.invertedFrom } : {}),
        quality: f.quality,
        ...(f.obOverlap ? { obOverlap: true } : {}),
        ...(f.structuralContext ? { structuralContext: true } : {}),
        ...(f.confluenceTier ? { confluenceTier: f.confluenceTier } : {}),
        ...(f.signalScore !== undefined ? { signalScore: f.signalScore } : {}),
        distanceFromPrice: Number.isFinite(dist) ? roundPrice(dist, decimals) : undefined,
        timestamp: f.timestamp,
      };
    }),
    activeEqualLevels: activeEqualLevels.map((f) => {
      const dist = distanceToZone(f, currentPrice);
      return {
        kind: f.kind,
        direction: f.direction,
        price: f.price !== undefined ? roundPrice(f.price, decimals) : undefined,
        distanceFromPrice: Number.isFinite(dist) ? roundPrice(dist, decimals) : undefined,
      };
    }),
    omittedFindingsCount: Math.max(0, structure.findings.length - keptCount),
  };
}
