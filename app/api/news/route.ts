import { NextRequest, NextResponse } from 'next/server';
import { fetchNormalizedMacroCalendar } from '@/lib/forex-factory-adapter';
import { persistCalendarEventIds } from '@/lib/news-event-store';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const refresh = req.nextUrl.searchParams.get('refresh') === '1';
    const result = await fetchNormalizedMacroCalendar({ forceRefresh: refresh });
    const events = await persistCalendarEventIds(result.events);
    return NextResponse.json({ ...result, events, engineMeta: { ...result.engineMeta, count: events.length } }, {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  } catch {
    return NextResponse.json({ error: 'Unable to load macroeconomic calendar right now. Please retry.' }, { status: 500 });
  }
}
