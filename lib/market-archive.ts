import { Pool } from 'pg';

export const ARCHIVED_MARKET_SYMBOLS = ['XAUUSD', 'EURUSD', 'BTCUSD'] as const;
export type ArchivedMarketSymbol = (typeof ARCHIVED_MARKET_SYMBOLS)[number];

const globalForMarketArchive = globalThis as typeof globalThis & { marketArchivePool?: Pool };

export function isArchivedMarketSymbol(symbol: string): symbol is ArchivedMarketSymbol {
  return ARCHIVED_MARKET_SYMBOLS.includes(symbol.replace(/[^A-Z0-9]/gi, '').toUpperCase() as ArchivedMarketSymbol);
}

export function getMarketArchivePool(): Pool {
  const connectionString = process.env.NEON_DATABASE_URL;
  if (!connectionString) throw new Error('NEON_DATABASE_URL is not configured.');
  if (!globalForMarketArchive.marketArchivePool) {
    globalForMarketArchive.marketArchivePool = new Pool({
      connectionString,
      ssl: { rejectUnauthorized: false },
      max: 2,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      application_name: 'tracefx-market-archive',
    });
  }
  return globalForMarketArchive.marketArchivePool;
}

const INTERVAL_SECONDS: Record<string, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
};

export interface ArchiveCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export async function readArchivedCandles(
  symbol: ArchivedMarketSymbol,
  interval: string,
  limit: number,
  before: number | null = null,
  after: number | null = null,
): Promise<ArchiveCandle[]> {
  const seconds = INTERVAL_SECONDS[interval];
  if (!seconds) throw new Error('Unsupported archive timeframe.');
  const scanLimit = Math.min(900_000, Math.max(limit, limit * (seconds / 60)));
  const { rows } = await getMarketArchivePool().query<{
    timestamp: string | number;
    open: string | number;
    high: string | number;
    low: string | number;
    close: string | number;
    volume: string | number;
  }>(
    `WITH recent AS (
       SELECT candle_time, open, high, low, close, volume
       FROM public.market_candles
       WHERE symbol = $1 AND timeframe = '1m' AND is_complete = true
         AND ($4::timestamptz IS NULL OR candle_time < $4)
         AND ($5::timestamptz IS NULL OR candle_time > $5)
       ORDER BY candle_time ${after === null ? 'DESC' : 'ASC'}
       LIMIT $3
     ),
     grouped AS (
       SELECT
         to_timestamp(floor(extract(epoch FROM candle_time) / $2) * $2) AS bucket,
         (array_agg(open ORDER BY candle_time ASC))[1] AS open,
         max(high) AS high,
         min(low) AS low,
         (array_agg(close ORDER BY candle_time DESC))[1] AS close,
         sum(volume) AS volume
       FROM recent
       GROUP BY 1
     )
     SELECT
       (extract(epoch FROM bucket) * 1000)::bigint AS timestamp,
       open, high, low, close, volume
     FROM grouped
     ORDER BY bucket ${after === null ? 'DESC' : 'ASC'}
     LIMIT $6`,
    [symbol, seconds, scanLimit, before === null ? null : new Date(before), after === null ? null : new Date(after), limit],
  );
  return rows.map((row) => ({
    timestamp: Number(row.timestamp),
    open: Number(row.open),
    high: Number(row.high),
    low: Number(row.low),
    close: Number(row.close),
    volume: Number(row.volume) || 0,
  })).filter((bar) =>
    Number.isFinite(bar.timestamp) &&
    [bar.open, bar.high, bar.low, bar.close].every((value) => Number.isFinite(value) && value > 0) &&
    bar.high >= Math.max(bar.open, bar.close, bar.low) &&
    bar.low <= Math.min(bar.open, bar.close, bar.high),
  ).sort((a, b) => a.timestamp - b.timestamp);
}

export async function upsertArchivedM1Candles(
  symbol: ArchivedMarketSymbol,
  candles: ArchiveCandle[],
): Promise<number> {
  if (!candles.length) return 0;
  const pool = getMarketArchivePool();
  let upserted = 0;
  const batchSize = 100;

  for (let offset = 0; offset < candles.length; offset += batchSize) {
    const batch = candles.slice(offset, offset + batchSize);
    const values: unknown[] = [];
    const placeholders = batch.map((bar, index) => {
      const base = index * 8;
      values.push(symbol, new Date(bar.timestamp), bar.open, bar.high, bar.low, bar.close, bar.volume, 'BiQuote');
      return `($${base + 1}, '1m', $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, true, now())`;
    });
    const result = await pool.query(
      `INSERT INTO public.market_candles
       (symbol, timeframe, candle_time, open, high, low, close, volume, source, is_complete, updated_at)
       VALUES ${placeholders.join(',')}
       ON CONFLICT (symbol, timeframe, candle_time) DO UPDATE SET
         open = EXCLUDED.open,
         high = EXCLUDED.high,
         low = EXCLUDED.low,
         close = EXCLUDED.close,
         volume = EXCLUDED.volume,
         source = EXCLUDED.source,
         is_complete = true,
         updated_at = now()`,
      values,
    );
    upserted += result.rowCount || 0;
  }
  return upserted;
}
