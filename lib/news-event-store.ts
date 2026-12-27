import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type { MacroCalendarEvent } from '@/lib/macro-news';

let client: SupabaseClient | null = null;

function getNewsEventsClient(): SupabaseClient {
  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url.startsWith('https://') || !key || key.startsWith('MY_SUPABASE_')) {
    throw new Error('News event storage requires server-side Supabase credentials.');
  }
  if (!client) {
    client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return client;
}

function normalizeTitle(title: string): string {
  return title.toLowerCase().replace(/\\bm\\/m\\b/g, 'mom')
    .replace(/\\by\\/y\\b/g, 'yoy')
    .replace(/\\bq\\/q\\b/g, 'qoq')
    .replace(/[^a-z0-9]/g, '');
}

function getEventFingerprint(event: MacroCalendarEvent): string {
  const providerId = event.eventId.trim();
  const liveId = providerId.match(/^(?:tv_|ff_tv_)(.+)$/)?.[1];
  if (liveId) return `${event.currency.toUpperCase()}:tv:${liveId}`;
  const title = normalizeTitle(event.title);
  const timestamp = Math.round(event.timestampUtcMs / 60_000);
  return `${event.currency.toUpperCase()}:${title}:${timestamp}`;
}

export async function persistCalendarEventIds(events: MacroCalendarEvent[]): Promise<MacroCalendarEvent[]> {
  if (!events.length) return events;
  const db = getNewsEventsClient();
  const rows = events.map((event) => ({
    fingerprint: getEventFingerprint(event),
    provider_event_id: event.eventId,
    event_payload: event,
    updated_at: new Date().toISOString(),
  }));
  const { data, error } = await db.from('news_calendar_events')
    .upsert(rows, { onConflict: 'fingerprint' })
    .select('id,fingerprint');
  if (error) throw error;
  const idsByFingerprint = new Map((data || []).map((row: { id: number | string; fingerprint: string }) => [row.fingerprint, String(row.id)]));
  const normalized = events.map((event) => {
    const fingerprint = getEventFingerprint(event);
    const id = idsByFingerprint.get(fingerprint);
    if (!id) throw new Error('A stable numeric event ID could not be assigned.');
    return { ...event, eventId: id };
  });
  const payloadRows = normalized.map((event) => ({
    fingerprint: getEventFingerprint(events.find((source) => getEventFingerprint(source) === getEventFingerprint(event)) || event),
    provider_event_id: events.find((source) => getEventFingerprint(source) === getEventFingerprint(event))?.eventId || event.eventId,
    event_payload: event,
    updated_at: new Date().toISOString(),
  }));
  const { error: updateError } = await db.from('news_calendar_events')
    .upsert(payloadRows, { onConflict: 'fingerprint' });
  if (updateError) throw updateError;
  return normalized;
}

export async function getCalendarEventByNumericId(id: string): Promise<MacroCalendarEvent | null> {
  if (!/^\\d{1,18}$/.test(id)) return null;
  const { data, error } = await getNewsEventsClient()
    .from('news_calendar_events')
    .select('event_payload')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  const event = data?.event_payload as MacroCalendarEvent | undefined;
  return event && typeof event === 'object' && event.eventId === id ? event : null;
}
