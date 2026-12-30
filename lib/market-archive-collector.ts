import {
  ARCHIVED_MARKET_SYMBOLS,
  getMarketArchivePool,
  upsertArchivedM1Candles,
  type ArchiveCandle,
} from '@/lib/market-archive';

function parseProviderTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric < 1e12 ? numeric * 1000 : numeric;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

async function fetchProviderCandles(symbol: string, limit: number): Promise<ArchiveCandle[]> {
  const url = new URL(`https://biquote.io/api/${encodeURIComponent(symbol)}/ohlc`);
  url.searchParams.set('interval', '1m');
  url.searchParams.set('limit', String(limit));
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(20_000),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload?.message || `BiQuote returned HTTP ${response.status}.`);
  if (!Array.isArray(payload?.bars)) throw new Error('BiQuote returned an invalid candle payload.');

  return payload.bars.map((bar: Record<string, unknown>) => {
    const timestamp = parseProviderTimestamp(bar.openTime ?? bar.timestamp ?? bar.time);
    const open = Number(bar.open);
    const high = Number(bar.high);
    const low = Number(bar.low);
    const close = Number(bar.close);
    const volume = Math.max(0, Number(bar.tickVolume ?? bar.volume) || 0);
    if (bar.isOpen === true || timestamp === null ||
      ![open, high, low, close].every((value) => Number.isFinite(value) && value > 0) ||
      high < Math.max(open, close, low) || low > Math.min(open, close, high)) return null;
    return {
      timestamp: Math.floor(timestamp / 60_000) * 60_000,
      open, high, low, close, volume,
    };
  }).filter((bar: ArchiveCandle | null): bar is ArchiveCandle => bar !== null)
    .sort((a: ArchiveCandle, b: ArchiveCandle) => a.timestamp - b.timestamp)
    .filter((bar: ArchiveCandle, index: number, all: ArchiveCandle[]) =>
      index === 0 || bar.timestamp !== all[index - 1].timestamp);
}

export async function collectMarketArchive() {
  const pool = getMarketArchivePool();
  const results: Array<{
    symbol: string;
    success: boolean;
    fetched?: number;
    upserted?: number;
    latestCandleAt?: string | null;
    error?: string;
  }> = [];

  for (const symbol of ARCHIVED_MARKET_SYMBOLS) {
    try {
      const existing = await pool.query<{ latest_candle_at: Date | null; initial_backfill_complete: boolean }>(
        'SELECT latest_candle_at, initial_backfill_complete FROM public.market_archive_status WHERE symbol = $1',
        [symbol],
      );
      const status = existing.rows[0];
      const latest = status?.latest_candle_at ? new Date(status.latest_candle_at).getTime() : 0;
      const gapMs = latest ? Date.now() - latest : Number.POSITIVE_INFINITY;
      // A full initial pull is performed once. Normal runs overlap the last two hours for recovery.
      const limit = !status?.initial_backfill_complete || gapMs > 2 * 60 * 60 * 1000 ? 1000 : 120;
      const candles = await fetchProviderCandles(symbol, limit);
      if (candles.length < 2) throw new Error('BiQuote returned fewer than two completed M1 candles.');

      const upserted = await upsertArchivedM1Candles(symbol, candles);
      const bounds = await pool.query<{ earliest: Date | null; latest: Date | null }>(
        'SELECT min(candle_time) AS earliest, max(candle_time) AS latest FROM public.market_candles WHERE symbol = $1 AND timeframe = \'1m\' AND is_complete = true',
        [symbol],
      );
      const earliest = bounds.rows[0]?.earliest ?? null;
      const latestCandle = bounds.rows[0]?.latest ?? null;
      const initialComplete = Boolean(status?.initial_backfill_complete || candles.length >= 30);

      await pool.query(
        `INSERT INTO public.market_archive_status
         (symbol, initial_backfill_complete, earliest_candle_at, latest_candle_at, last_successful_collection_at, last_error, candles_upserted, updated_at)
         VALUES ($1, $2, $3, $4, now(), null, $5, now())
         ON CONFLICT (symbol) DO UPDATE SET
           initial_backfill_complete = public.market_archive_status.initial_backfill_complete OR EXCLUDED.initial_backfill_complete,
           earliest_candle_at = EXCLUDED.earliest_candle_at,
           latest_candle_at = EXCLUDED.latest_candle_at,
           last_successful_collection_at = now(),
           last_error = null,
           candles_upserted = public.market_archive_status.candles_upserted + EXCLUDED.candles_upserted,
           updated_at = now()`,
        [symbol, initialComplete, earliest, latestCandle, upserted],
      );
      results.push({
        symbol, success: true, fetched: candles.length, upserted,
        latestCandleAt: latestCandle ? new Date(latestCandle).toISOString() : null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 500) : 'Unknown collection error.';
      await pool.query(
        `INSERT INTO public.market_archive_status (symbol, last_error, updated_at)
         VALUES ($1, $2, now())
         ON CONFLICT (symbol) DO UPDATE SET last_error = EXCLUDED.last_error, updated_at = now()`,
        [symbol, message],
      ).catch(() => undefined);
      results.push({ symbol, success: false, error: message });
    }
  }

  return {
    completedAt: new Date().toISOString(),
    symbols: results,
    success: results.every((item) => item.success),
  };
}
