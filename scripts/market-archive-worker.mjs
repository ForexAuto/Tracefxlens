import pg from 'pg';

const { Pool } = pg;
const SYMBOLS = ['XAUUSD', 'EURUSD', 'BTCUSD'];
const POLL_INTERVAL_MS = 60_000;
const LOCK_KEY = '74626183421051';
const pool = new Pool({
  connectionString: process.env.NEON_DATABASE_URL,
  max: 3,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 15_000,
  ssl: { rejectUnauthorized: true },
});

let stopping = false;
let activeTimer;

function parseTimestamp(value) {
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

async function fetchCandles(symbol, limit) {
  const url = new URL(`https://biquote.io/api/${encodeURIComponent(symbol)}/ohlc`);
  url.searchParams.set('interval', '1m');
  url.searchParams.set('limit', String(limit));
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(25_000),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload?.message || `BiQuote HTTP ${response.status}`);
  if (!Array.isArray(payload?.bars)) throw new Error('BiQuote returned an invalid candle payload.');

  const nowMinute = Math.floor(Date.now() / 60_000) * 60_000;
  const byTime = new Map();
  for (const bar of payload.bars) {
    const timestamp = parseTimestamp(bar.openTime ?? bar.timestamp ?? bar.time);
    const open = Number(bar.open);
    const high = Number(bar.high);
    const low = Number(bar.low);
    const close = Number(bar.close);
    const volume = Math.max(0, Number(bar.tickVolume ?? bar.volume) || 0);
    if (bar.isOpen === true || timestamp === null) continue;
    const candleTime = Math.floor(timestamp / 60_000) * 60_000;
    if (candleTime >= nowMinute) continue;
    if (![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) continue;
    if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) continue;
    byTime.set(candleTime, { timestamp: candleTime, open, high, low, close, volume });
  }
  return [...byTime.values()].sort((a, b) => a.timestamp - b.timestamp);
}

async function collectSymbol(symbol) {
  const statusResult = await pool.query(
    'SELECT latest_candle_at, initial_backfill_complete FROM public.market_archive_status WHERE symbol = $1',
    [symbol],
  );
  const status = statusResult.rows[0];
  const latest = status?.latest_candle_at ? new Date(status.latest_candle_at).getTime() : 0;
  const gapMs = latest ? Date.now() - latest : Number.POSITIVE_INFINITY;
  const limit = !status?.initial_backfill_complete || gapMs > 2 * 60 * 60 * 1000 ? 1000 : 120;
  const candles = await fetchCandles(symbol, limit);
  if (candles.length < 2) throw new Error('Fewer than two completed M1 candles returned by BiQuote.');

  const values = [];
  const params = [];
  for (const candle of candles) {
    const offset = params.length;
    params.push(symbol, '1m', new Date(candle.timestamp), candle.open, candle.high, candle.low, candle.close, candle.volume, 'BiQuote');
    values.push(`($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}, $${offset + 8}, $${offset + 9}, true, now())`);
  }
  const upsert = await pool.query(
    `INSERT INTO public.market_candles
      (symbol, timeframe, candle_time, open, high, low, close, volume, source, is_complete, updated_at)
     VALUES ${values.join(', ')}
     ON CONFLICT (symbol, timeframe, candle_time) DO UPDATE SET
       open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
       close = EXCLUDED.close, volume = EXCLUDED.volume,
       source = EXCLUDED.source, is_complete = true, updated_at = now()`,
    params,
  );
  const bounds = await pool.query(
    `SELECT min(candle_time) AS earliest, max(candle_time) AS latest
     FROM public.market_candles
     WHERE symbol = $1 AND timeframe = '1m' AND is_complete = true`,
    [symbol],
  );
  const earliest = bounds.rows[0]?.earliest ?? null;
  const latestCandle = bounds.rows[0]?.latest ?? null;
  const initialComplete = Boolean(status?.initial_backfill_complete || candles.length >= 30);
  await pool.query(
    `INSERT INTO public.market_archive_status
      (symbol, initial_backfill_complete, earliest_candle_at, latest_candle_at,
       last_successful_collection_at, last_error, candles_upserted, updated_at)
     VALUES ($1, $2, $3, $4, now(), null, $5, now())
     ON CONFLICT (symbol) DO UPDATE SET
       initial_backfill_complete = public.market_archive_status.initial_backfill_complete OR EXCLUDED.initial_backfill_complete,
       earliest_candle_at = EXCLUDED.earliest_candle_at,
       latest_candle_at = EXCLUDED.latest_candle_at,
       last_successful_collection_at = now(),
       last_error = null,
       candles_upserted = public.market_archive_status.candles_upserted + EXCLUDED.candles_upserted,
       updated_at = now()`,
    [symbol, initialComplete, earliest, latestCandle, upsert.rowCount ?? candles.length],
  );
  return { symbol, fetched: candles.length, upserted: upsert.rowCount ?? 0, latest: latestCandle };
}

async function runCollection() {
  console.log(`[archive-worker] Collection started: ${new Date().toISOString()}`);
  for (const symbol of SYMBOLS) {
    if (stopping) break;
    try {
      const result = await collectSymbol(symbol);
      console.log('[archive-worker] Collection succeeded:', JSON.stringify(result));
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 500) : 'Unknown collection error';
      console.error(`[archive-worker] ${symbol} failed: ${message}`);
      await pool.query(
        `INSERT INTO public.market_archive_status (symbol, last_error, updated_at)
         VALUES ($1, $2, now())
         ON CONFLICT (symbol) DO UPDATE SET last_error = EXCLUDED.last_error, updated_at = now()`,
        [symbol, message],
      ).catch((statusError) => console.error('[archive-worker] Could not record error:', statusError));
    }
  }
  console.log(`[archive-worker] Collection cycle finished: ${new Date().toISOString()}`);
}

async function sleep(ms) {
  await new Promise((resolve) => {
    activeTimer = setTimeout(resolve, ms);
  });
  activeTimer = undefined;
}

async function main() {
  if (!process.env.NEON_DATABASE_URL) throw new Error('NEON_DATABASE_URL is required.');
  const lockClient = await pool.connect();
  try {
    const lock = await lockClient.query('SELECT pg_try_advisory_lock($1::bigint) AS acquired', [LOCK_KEY]);
    if (!lock.rows[0]?.acquired) {
      throw new Error('Another TraceFX market archive worker already holds the singleton lock.');
    }
    console.log('[archive-worker] Started. Archiving only XAUUSD, EURUSD and BTCUSD.');
    while (!stopping) {
      await runCollection();
      if (!stopping) await sleep(POLL_INTERVAL_MS);
    }
  } finally {
    await lockClient.query('SELECT pg_advisory_unlock($1::bigint)', [LOCK_KEY]).catch(() => undefined);
    lockClient.release();
  }
}

function shutdown(signal) {
  if (stopping) return;
  console.log(`[archive-worker] ${signal} received; shutting down gracefully.`);
  stopping = true;
  if (activeTimer) clearTimeout(activeTimer);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

main()
  .catch((error) => {
    console.error('[archive-worker] Fatal error:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
    console.log('[archive-worker] Database connections closed.');
  });
