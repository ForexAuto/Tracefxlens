import { NextRequest, NextResponse } from 'next/server';
import { isArchivedMarketSymbol, readArchivedCandles } from '@/lib/market-archive';
import { isSupportedMarketSymbol } from '@/lib/trading-data';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const ALLOWED = new Set(['1m','5m','15m','30m','1h','4h','1d']);
const BIQUOTE_OHLC_LIMITS: Record<string, number> = {
  '1m': 300,
  '5m': 288,
  '15m': 192,
  '30m': 192,
  '1h': 168,
  '4h': 180,
  '1d': 500,
};

function parseProviderTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value < 1e12 ? value * 1000 : value;
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric < 1e12 ? numeric * 1000 : numeric;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

async function fetchBiQuote(symbol: string, interval: string, limit: number, before: number | null, after: number | null) {
  const url = new URL(`https://biquote.io/api/${encodeURIComponent(symbol)}/ohlc`);
  url.searchParams.set('interval', interval);
  url.searchParams.set('limit', String(limit));
  if (before !== null) url.searchParams.set('to', new Date(before - 1).toISOString());
  if (after !== null) url.searchParams.set('from', new Date(after + 1).toISOString());
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(12_000),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload?.message || 'The market data provider could not return historical candles.');
  const bars = Array.isArray(payload?.bars) ? payload.bars.map((bar: Record<string, unknown>) => {
    const timestamp = parseProviderTimestamp(bar.openTime ?? bar.timestamp ?? bar.time);
    const open = Number(bar.open), high = Number(bar.high), low = Number(bar.low), close = Number(bar.close);
    if (timestamp === null || ![open, high, low, close].every((value) => Number.isFinite(value) && value > 0) ||
      high < Math.max(open, close, low) || low > Math.min(open, close, high)) return null;
    return { timestamp, open, high, low, close, volume: Number(bar.tickVolume ?? bar.volume) || 0, isOpen: Boolean(bar.isOpen) };
  }).filter((bar: unknown) => bar !== null).sort((a: { timestamp: number }, b: { timestamp: number }) => a.timestamp - b.timestamp) : [];
  const filtered = bars.filter((bar: { timestamp: number }) => (before === null || bar.timestamp < before) && (after === null || bar.timestamp > after));
  if (filtered.length < (before !== null || after !== null ? 1 : 2)) throw new Error('The provider returned too few valid candles for this market.');
  return filtered;
}

export async function GET(request: NextRequest) {
  const symbol = (request.nextUrl.searchParams.get('symbol') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const interval = (request.nextUrl.searchParams.get('interval') || '1h').toLowerCase();
  const requestedLimit = Math.max(50, Math.floor(Number(request.nextUrl.searchParams.get('limit') || BIQUOTE_OHLC_LIMITS[interval] || 168)));
  const limit = Math.min(BIQUOTE_OHLC_LIMITS[interval] || 168, 1000, requestedLimit);
  const parseBoundary = (value: string | null) => { if (!value) return null; const number = Number(value); return Number.isFinite(number) && number > 0 ? number : null; };
  const before = parseBoundary(request.nextUrl.searchParams.get('before'));
  const after = parseBoundary(request.nextUrl.searchParams.get('after'));
  if (!isSupportedMarketSymbol(symbol) || !ALLOWED.has(interval) || !Number.isFinite(limit)) {
    return NextResponse.json({ error: 'Choose a valid market symbol and supported timeframe.' }, { status: 400 });
  }

  const archived = isArchivedMarketSymbol(symbol) && Boolean(process.env.NEON_DATABASE_URL);
  let archiveBars: Awaited<ReturnType<typeof readArchivedCandles>> = [];
  let archiveError: string | null = null;
  if (archived) {
    try {
      archiveBars = await readArchivedCandles(symbol, interval, limit, before, after);
    } catch (error) {
      archiveError = error instanceof Error ? error.message : 'Neon archive read failed.';
      console.error('[market-archive] read failed', symbol, archiveError);
    }
  }

  let providerBars: Awaited<ReturnType<typeof fetchBiQuote>> = [];
  let providerError: string | null = null;
  try {
    providerBars = await fetchBiQuote(symbol, interval, limit, before, after);
  } catch (error) {
    providerError = error instanceof Error ? error.message : 'BiQuote history unavailable.';
  }

  if (!providerBars.length && !archiveBars.length) {
    return NextResponse.json({ error: providerError || archiveError || 'No valid candles are available for this market.' }, { status: 502 });
  }

  const merged = new Map<number, { timestamp: number; open: number; high: number; low: number; close: number; volume: number; isOpen?: boolean }>();
  for (const bar of providerBars) merged.set(bar.timestamp, bar);
  // Neon is the durable record for the three approved pairs and takes precedence on overlap.
  for (const bar of archiveBars) merged.set(bar.timestamp, bar);
  const ordered = Array.from(merged.values()).filter((bar) => (before === null || bar.timestamp < before) && (after === null || bar.timestamp > after)).sort((a, b) => a.timestamp - b.timestamp);
  const bars = after !== null ? ordered.slice(0, limit) : ordered.slice(-limit);
  const moreBefore = before !== null ? bars.length >= limit : ordered.length >= limit;
  const moreAfter = after !== null ? ordered.length >= limit : false;

  return NextResponse.json({
    symbol, interval,
    source: archived && archiveBars.length ? 'Neon M1 archive + BiQuote history' : 'BiQuote · broker-aggregated mid-price candles',
    bars,
    more: { forward: moreBefore, backward: moreAfter },
    historyWindow: archived ? 'archive-plus-provider' : 'rolling',
    archive: archived ? { enabled: true, archivedCandles: archiveBars.length, error: archiveError } : { enabled: false },
    fetchedAt: new Date().toISOString(),
  }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
}
