import { NextRequest, NextResponse } from 'next/server';
import { fetchNormalizedMacroCalendar } from '@/lib/forex-factory-adapter';
import { persistCalendarEventIds } from '@/lib/news-event-store';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const expected = (process.env.TRACEFX_NEWS_SYNC_SECRET || '').trim();
  const provided = (req.headers.get('x-tracefx-sync-secret') || '').trim();
  if (!expected || !provided || provided !== expected) {
    return NextResponse.json({ error: 'Unauthorized.' }, {
      status: 401,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  try {
    const result = await fetchNormalizedMacroCalendar({ forceRefresh: true });
    const events = await persistCalendarEventIds(result.events);
    return NextResponse.json({
      ok: true,
      syncedAtIso: new Date().toISOString(),
      eventCount: events.length,
      actualCount: events.filter((event) => Boolean(event.actual?.trim())).length,
      activeSource: result.engineMeta.activeSource,
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch {
    return NextResponse.json({ error: 'Economic release sync failed.' }, {
      status: 500,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
}
