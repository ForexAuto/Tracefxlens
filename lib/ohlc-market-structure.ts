import type { OhlcBar } from '@/lib/live-ohlc';

type Swing = { index: number; price: number; label: string };
type LiquidityPool = { price: number; state: 'active' | 'swept/reclaimed' | 'broken/accepted'; kind: 'BSL/EQH' | 'SSL/EQL' };
type FairValueGap = { low: number; high: number; state: 'untouched' | 'partially mitigated'; direction: 'bullish' | 'bearish' };

export interface OhlcStructureAnalysis {
  atr14Numeric: number;
  swingHighs: string[];
  swingLows: string[];
  trendContext: string;
  structureEvents: string[];
  equalHighPools: string[];
  equalLowPools: string[];
  bullishFvgs: string[];
  bearishFvgs: string[];
}

function trueRange(current: OhlcBar, previousClose: number): number {
  return Math.max(
    current.high - current.low,
    Math.abs(current.high - previousClose),
    Math.abs(current.low - previousClose)
  );
}

/** Wilder ATR: SMA seed of the first 14 true ranges, then Wilder smoothing. */
export function calculateWilderAtr14(bars: OhlcBar[]): number {
  if (bars.length < 15) return 0;
  const ranges: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    ranges.push(trueRange(bars[i], bars[i - 1].close));
  }
  if (ranges.length < 14) return 0;
  let atr = ranges.slice(0, 14).reduce((sum, value) => sum + value, 0) / 14;
  for (let i = 14; i < ranges.length; i++) {
    atr = ((atr * 13) + ranges[i]) / 14;
  }
  return atr;
}

function classifySwings(
  swings: Array<{ index: number; price: number }>,
  kind: 'high' | 'low',
  tolerance: number
): Swing[] {
  return swings.map((swing, index) => {
    if (index === 0) return { ...swing, label: kind === 'high' ? 'initial high' : 'initial low' };
    const previous = swings[index - 1].price;
    const difference = swing.price - previous;
    const label = Math.abs(difference) <= tolerance
      ? (kind === 'high' ? 'EQH' : 'EQL')
      : kind === 'high'
        ? difference > 0 ? 'HH' : 'LH'
        : difference > 0 ? 'HL' : 'LL';
    return { ...swing, label };
  });
}

function liquidityPools(
  swings: Array<{ index: number; price: number }>,
  bars: OhlcBar[],
  tolerance: number,
  decimals: number,
  side: 'high' | 'low'
): string[] {
  const pools: LiquidityPool[] = [];
  for (let i = 0; i < swings.length; i++) {
    for (let j = i + 1; j < swings.length; j++) {
      const first = swings[i];
      const second = swings[j];
      // Compare actual candle positions, not positions in the swing array.
      if (second.index - first.index < 2 || Math.abs(first.price - second.price) > tolerance) continue;
      const level = (first.price + second.price) / 2;
      let state: LiquidityPool['state'] = 'active';
      for (let k = second.index + 1; k < bars.length; k++) {
        const bar = bars[k];
        if (side === 'high' && bar.high > level + tolerance * 0.15) {
          state = bar.close <= level ? 'swept/reclaimed' : 'broken/accepted';
          break;
        }
        if (side === 'low' && bar.low < level - tolerance * 0.15) {
          state = bar.close >= level ? 'swept/reclaimed' : 'broken/accepted';
          break;
        }
      }
      const exists = pools.some((pool) => Math.abs(pool.price - level) <= tolerance * 0.5);
      if (!exists) pools.push({
        price: level,
        state,
        kind: side === 'high' ? 'BSL/EQH' : 'SSL/EQL',
      });
    }
  }
  return pools.slice(-3).reverse().map((pool) =>
    pool.price.toFixed(decimals) + ' (' + pool.state + ' ' + pool.kind + ')'
  );
}

function fairValueGaps(
  bars: OhlcBar[],
  atr: number,
  decimals: number,
  direction: 'bullish' | 'bearish'
): string[] {
  const minGap = atr * 0.12;
  const gaps: FairValueGap[] = [];
  for (let i = 2; i < bars.length; i++) {
    const first = bars[i - 2];
    const third = bars[i];
    const low = direction === 'bullish' ? first.high : third.high;
    const high = direction === 'bullish' ? third.low : first.low;
    if (high - low < minGap) continue;

    let deepestFill = direction === 'bullish' ? high : low;
    for (let j = i + 1; j < bars.length; j++) {
      if (direction === 'bullish') deepestFill = Math.min(deepestFill, bars[j].low);
      else deepestFill = Math.max(deepestFill, bars[j].high);
    }
    const fullyFilled = direction === 'bullish'
      ? deepestFill <= low
      : deepestFill >= high;
    if (fullyFilled) continue;
    const untouched = direction === 'bullish'
      ? deepestFill >= high
      : deepestFill <= low;
    gaps.push({
      low,
      high,
      state: untouched ? 'untouched' : 'partially mitigated',
      direction,
    });
  }
  return gaps.slice(-4).reverse().map((gap) =>
    gap.low.toFixed(decimals) + '–' + gap.high.toFixed(decimals) + ' (' + gap.state + ')'
  );
}

export function analyzeOhlcStructure(
  bars: OhlcBar[],
  atr: number,
  decimals: number
): OhlcStructureAnalysis {
  const rawHighs: Array<{ index: number; price: number }> = [];
  const rawLows: Array<{ index: number; price: number }> = [];
  for (let i = 2; i < bars.length - 2; i++) {
    const bar = bars[i];
    if (
      bar.high >= bars[i - 1].high && bar.high >= bars[i - 2].high &&
      bar.high > bars[i + 1].high && bar.high > bars[i + 2].high
    ) rawHighs.push({ index: i, price: bar.high });
    if (
      bar.low <= bars[i - 1].low && bar.low <= bars[i - 2].low &&
      bar.low < bars[i + 1].low && bar.low < bars[i + 2].low
    ) rawLows.push({ index: i, price: bar.low });
  }

  const comparisonTolerance = Math.max(atr * 0.1, bars[bars.length - 1].close * 0.00005);
  const highs = classifySwings(rawHighs, 'high', comparisonTolerance);
  const lows = classifySwings(rawLows, 'low', comparisonTolerance);
  const recentHighs = highs.slice(-5).reverse();
  const recentLows = lows.slice(-5).reverse();

  const lastHigh = highs[highs.length - 1];
  const lastLow = lows[lows.length - 1];
  const priorHigh = highs[highs.length - 2];
  const priorLow = lows[lows.length - 2];
  const bullishStructure = Boolean(lastHigh && lastLow && priorHigh && priorLow &&
    lastHigh.label === 'HH' && lastLow.label === 'HL');
  const bearishStructure = Boolean(lastHigh && lastLow && priorHigh && priorLow &&
    lastHigh.label === 'LH' && lastLow.label === 'LL');
  const trendContext = bullishStructure
    ? 'BULLISH STRUCTURE: latest confirmed swing sequence is HH + HL.'
    : bearishStructure
      ? 'BEARISH STRUCTURE: latest confirmed swing sequence is LH + LL.'
      : 'RANGE/TRANSITION: latest confirmed swings do not form a consistent HH+HL or LH+LL sequence.';

  const last = bars[bars.length - 1];
  const breaks: string[] = [];
  const brokeHigh = Boolean(lastHigh && last.close > lastHigh.price + comparisonTolerance);
  const brokeLow = Boolean(lastLow && last.close < lastLow.price - comparisonTolerance);
  if (brokeHigh && !brokeLow) {
    breaks.push((bearishStructure ? 'BULLISH CHoCH' : 'BULLISH BOS') +
      ': candle close confirmed above the latest confirmed swing high (' +
      lastHigh!.price.toFixed(decimals) + ').');
  } else if (brokeLow && !brokeHigh) {
    breaks.push((bullishStructure ? 'BEARISH CHoCH' : 'BEARISH BOS') +
      ': candle close confirmed below the latest confirmed swing low (' +
      lastLow!.price.toFixed(decimals) + ').');
  } else if (brokeHigh && brokeLow) {
    breaks.push('AMBIGUOUS OUTSIDE-BAR BREAK: both latest swing boundaries were exceeded; do not assign directional BOS/CHoCH.');
  } else {
    breaks.push('No confirmed close beyond the latest confirmed swing boundaries.');
  }

  const eqTolerance = Math.max(atr * 0.18, last.close * 0.00015);
  return {
    atr14Numeric: atr,
    swingHighs: recentHighs.map((swing) => swing.price.toFixed(decimals) + ' (' + swing.label + ')'),
    swingLows: recentLows.map((swing) => swing.price.toFixed(decimals) + ' (' + swing.label + ')'),
    trendContext,
    structureEvents: breaks,
    equalHighPools: liquidityPools(rawHighs, bars, eqTolerance, decimals, 'high'),
    equalLowPools: liquidityPools(rawLows, bars, eqTolerance, decimals, 'low'),
    bullishFvgs: fairValueGaps(bars, atr, decimals, 'bullish'),
    bearishFvgs: fairValueGaps(bars, atr, decimals, 'bearish'),
  };
}
