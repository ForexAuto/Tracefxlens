import { NextResponse } from 'next/server';
import type { FxMacroDataSessionResponse } from '@/lib/trading-sessions';

export async function GET() {
  try {
    const response = await fetch('https://api.fxmacrodata.com/v1/market_sessions', {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    if (!response.ok) {
      return NextResponse.json({ error: 'FXMacroData session service is unavailable.' }, { status: 502 });
    }
    const data = (await response.json()) as FxMacroDataSessionResponse;
    if (!data.now_utc || !Array.isArray(data.sessions) || !Array.isArray(data.overlaps)) {
      return NextResponse.json({ error: 'FXMacroData returned an unexpected session response.' }, { status: 502 });
    }
    return NextResponse.json(data, {
      headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' },
    });
  } catch {
    return NextResponse.json({ error: 'Unable to reach FXMacroData.' }, { status: 502 });
  }
}
