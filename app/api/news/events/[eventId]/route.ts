import { NextResponse } from 'next/server';
import { getCalendarEventByNumericId } from '@/lib/news-event-store';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
  context: { params: Promise<{ eventId: string }> }
) {
  try {
    const { eventId } = await context.params;
    const event = await getCalendarEventByNumericId(eventId);
    if (!event) return NextResponse.json({ error: 'This macro event could not be found. Refresh USD Macro News and try again.' }, { status: 404 });
    return NextResponse.json({ event }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch {
    return NextResponse.json({ error: 'Unable to load this macro event right now.' }, { status: 503 });
  }
}
