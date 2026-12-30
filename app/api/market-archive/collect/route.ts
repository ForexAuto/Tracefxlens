import { NextRequest, NextResponse } from 'next/server';
import { collectMarketArchive } from '@/lib/market-archive-collector';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 120;

export async function POST(request: NextRequest) {
  const secret = process.env.MARKET_ARCHIVE_CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: 'Market archive collector is not configured.' }, { status: 503 });
  }
  const authorization = request.headers.get('authorization') || '';
  const supplied = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (supplied.length !== secret.length || supplied !== secret) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }
  try {
    const result = await collectMarketArchive();
    return NextResponse.json(result, { status: result.success ? 200 : 207 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Market archive collection failed.';
    console.error('[market-archive] collection failed', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
