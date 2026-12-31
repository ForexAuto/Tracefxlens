import { NextRequest, NextResponse } from 'next/server';
import { isSupportedMarketSymbol } from '@/lib/trading-data';
export const dynamic = 'force-dynamic';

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

export async function GET(request: NextRequest) {
  const symbol = (request.nextUrl.searchParams.get('symbol') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!isSupportedMarketSymbol(symbol)) return NextResponse.json({ error: 'Choose a supported TraceFX market pair.' }, { status: 400 });
  try {
    const response = await fetch(`https://biquote.io/api/${encodeURIComponent(symbol)}`, {
      headers: { Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(8000),
    });
    const payload = await response.json();
    if (!response.ok) return NextResponse.json({ error: payload?.message || 'Quote provider unavailable.' }, { status: response.status === 404 ? 404 : 502 });
    const bid = Number(payload?.bid), ask = Number(payload?.ask);
    const mid = Number(payload?.mid ?? (Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : NaN));
    if (!Number.isFinite(mid) || mid <= 0) return NextResponse.json({ error: 'Provider returned an invalid quote.' }, { status: 502 });

    const timestamp = parseProviderTimestamp(payload?.timestamp ?? payload?.time ?? payload?.date);
    const suppliedAge = payload?.quoteAgeSeconds == null ? NaN : Number(payload.quoteAgeSeconds);
    const quoteAgeSeconds = Number.isFinite(suppliedAge) && suppliedAge >= 0
      ? suppliedAge
      : timestamp === null ? null : Math.max(0, (Date.now() - timestamp) / 1000);
    const stale = payload?.stale === true || timestamp === null || quoteAgeSeconds === null || quoteAgeSeconds > 15 || (timestamp !== null && timestamp - Date.now() > 60000);

    return NextResponse.json({ symbol, bid, ask, mid, timestamp, stale, quoteAgeSeconds, receivedAt: Date.now() }, {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  } catch {
    return NextResponse.json({ error: 'Unable to retrieve the latest market quote.' }, { status: 502 });
  }
}
