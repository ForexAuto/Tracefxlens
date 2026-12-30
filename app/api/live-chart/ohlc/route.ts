import { NextRequest, NextResponse } from 'next/server';
import { isArchivedMarketSymbol, readArchivedCandles } from '@/lib/market-archive';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const ALLOWED = new Set(['1m','5m','15m','30m','1h','4h','1d']);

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

async function fetchBiQuote(symbol: string, interval: string, limit: number) {
  const url = new URL(`https://biquote.io/api/${encodeURIComponent(symbol)}/ohlc`);
  url.searchParams.set('interval', interval);
  url.searchParams.set('limit', String(limit));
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
  if (bars.length < 2) throw new Error('The provider returned too few valid candles for this market.');
  return bars;
}

export async function GET(request: NextRequest) {
  const symbol = (request.nextUrl.searchParams.get('symbol') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const interval = (request.nextUrl.searchParams.get('interval') || '1h').toLowerCase();
  const limit = Math.min(1000, Math.max(50, Math.floor(Number(request.nextUrl.searchParams.get('limit') || 500))));
  if (!/^[A-Z0-9]{3,20}$/.test(symbol) || !ALLOWED.has(interval) || !Number.isFinite(limit)) {
    return NextResponse.json({ error: 'Choose a valid market symbol and supported timeframe.' }, { status: 400 });
  }

  const archived = isArchivedMarketSymbol(symbol) && Boolean(process.env.NEON_DATABASE_URL);
  let archiveBars: Awaited<ReturnType<typeof readArchivedCandles>> = [];
  let archiveError: string | null = null;
  if (archived) {
    try {
      archiveBars = await readArchivedCandles(symbol, interval, limit);
    } catch (error) {
      archiveError = error instanceof Error ? error.message : 'Neon archive read failed.';
      console.error('[market-archive] read failed', symbol, archiveError);
    }
  }

  let providerBars: Awaited<ReturnType<typeof fetchBiQuote>> = [];
  let providerError: string | null = null;
  try {
    providerBars = await fetchBiQuote(symbol, interval, limit);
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
  const bars = Array.from(merged.values()).sort((a, b) => a.timestamp - b.timestamp).slice(-limit);

  return NextResponse.json({
    symbol, interval,
    source: archived && archiveBars.length ? 'Neon M1 archive + BiQuote history' : 'BiQuote · broker-aggregated mid-price candles',
    bars,
    historyWindow: archived ? 'archive-plus-provider' : 'rolling',
    archive: archived ? { enabled: true, archivedCandles: archiveBars.length, error: archiveError } : { enabled: false },
    fetchedAt: new Date().toISOString(),
  }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
}
