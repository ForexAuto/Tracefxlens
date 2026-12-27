import { NextRequest, NextResponse } from 'next/server';
import { diagnoseOhlcFeed } from '@/lib/live-ohlc';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const TIMEFRAMES = new Set(['M1','M5','M15','M30','H1','H4','D1','W1']);

export async function GET(request: NextRequest) {
  const pair = (request.nextUrl.searchParams.get('pair') || 'EUR/USD').trim().toUpperCase();
  const timeframe = (request.nextUrl.searchParams.get('timeframe') || 'H1').trim().toUpperCase();
  if (!/^[A-Z0-9]{2,12}\\/[A-Z0-9]{2,12}$/.test(pair) || !TIMEFRAMES.has(timeframe)) {
    return NextResponse.json({ error: 'Use a valid pair such as EUR/USD and a supported timeframe.' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } });
  }
  try {
    const result = await diagnoseOhlcFeed(pair, timeframe);
    return NextResponse.json(result, { status: result.overall === 'passed' ? 200 : 502, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });
  } catch {
    return NextResponse.json({ error: 'OHLC diagnostics could not complete.' }, { status: 502, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });
  }
}
