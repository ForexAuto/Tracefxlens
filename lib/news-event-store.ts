import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type { MacroCalendarEvent } from '@/lib/macro-news';
import { hasRequiredNewsBenchmarks } from '@/lib/forex-factory-adapter';

let client: SupabaseClient | null = null;

function getNewsEventsClient(): SupabaseClient {
  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url.startsWith('https://') || !key || key.startsWith('MY_SUPABASE_')) {
    throw new Error('News event storage requires server-side Supabase credentials.');
  }
  if (!client) client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

function normalizeTitle(title: string): string {
  return title.toLowerCase()
    .replace(/\bm\/m\b/g, 'mom')
    .replace(/\by\/y\b/g, 'yoy')
    .replace(/\bq\/q\b/g, 'qoq')
    .replace(/[^a-z0-9]/g, '');
}

function getEventFingerprint(event: MacroCalendarEvent): string {
  const providerId = event.eventId.trim();
  const liveId = providerId.match(/^(?:tv_|ff_tv_)(.+)$/)?.[1];
  if (liveId) return `${event.currency.toUpperCase()}:tv:${liveId}`;
  return `${event.currency.toUpperCase()}:${normalizeTitle(event.title)}:${Math.round(event.timestampUtcMs / 60_000)}`;
}

export async function persistCalendarEventIds(events: MacroCalendarEvent[]): Promise<MacroCalendarEvent[]> {
  const eligibleEvents = events.filter(hasRequiredNewsBenchmarks);
  if (!eligibleEvents.length) return [];
  const db = getNewsEventsClient();
  const keyed = eligibleEvents.map((event) => ({ event, fingerprint: getEventFingerprint(event) }));
  const fingerprints = [...new Set(keyed.map(({ fingerprint }) => fingerprint))];
  const providerIds = [...new Set(keyed.map(({ event }) => event.eventId).filter(Boolean))];

  // Check both stable fingerprints and upstream IDs. The database trigger below
  // provides a second guard against a refresh racing with a deletion.
  const [fingerprintTombstones, providerTombstones, existingRows] = await Promise.all([
    db.from('news_calendar_event_tombstones').select('fingerprint').in('fingerprint', fingerprints),
    providerIds.length
      ? db.from('news_calendar_event_tombstones').select('provider_event_id').in('provider_event_id', providerIds)
      : Promise.resolve({ data: [], error: null }),
    db.from('news_calendar_events').select('fingerprint,event_payload').in('fingerprint', fingerprints),
  ]);
  if (fingerprintTombstones.error) throw fingerprintTombstones.error;
  if (providerTombstones.error) throw providerTombstones.error;
  if (existingRows.error) throw existingRows.error;
  const blockedFingerprints = new Set((fingerprintTombstones.data || []).map((row: { fingerprint: string }) => row.fingerprint));
  const blockedProviderIds = new Set((providerTombstones.data || []).map((row: { provider_event_id: string }) => row.provider_event_id));
  const existingByFingerprint = new Map((existingRows.data || []).map((row: { fingerprint: string; event_payload: Record<string, unknown> }) => [row.fingerprint, row.event_payload]));
  const active = keyed.filter(({ event, fingerprint }) =>
    !blockedFingerprints.has(fingerprint) && !blockedProviderIds.has(event.eventId)
  );
  if (!active.length) return [];

  // A transient empty Actual from an upstream feed must never erase a value
  // already captured for a released event. Forecast and Previous always follow
  // the latest calendar feed; only Actual is protected from blank regressions.
  const mergedByFingerprint = new Map<string, MacroCalendarEvent>();
  for (const { event, fingerprint } of active) {
    const existing = existingByFingerprint.get(fingerprint);
    const usableActual = (value: unknown) => {
      const normalized = String(value || '').trim();
      return ['—', '–', '-', 'n/a', 'na', 'null', 'undefined', 'none', 'not available']
        .includes(normalized.toLowerCase()) ? '' : normalized;
    };
    const incomingActual = usableActual(event.actual);
    const existingActual = usableActual(existing?.actual);
    const merged = {
      ...(existing || {}),
      ...event,
      actual: incomingActual || existingActual,
    } as MacroCalendarEvent & Record<string, unknown>;
    if (!incomingActual && existingActual && existing) {
      for (const [key, value] of Object.entries(existing)) {
        if (key.toLowerCase().includes('surprise') && value !== undefined) merged[key] = value;
      }
    }
    mergedByFingerprint.set(fingerprint, merged);
  }

  const rows = active.map(({ event, fingerprint }) => ({
    fingerprint,
    provider_event_id: event.eventId,
    event_payload: mergedByFingerprint.get(fingerprint),
    updated_at: new Date().toISOString(),
  }));
  const { data, error } = await db.from('news_calendar_events')
    .upsert(rows, { onConflict: 'fingerprint' })
    .select('id,fingerprint');
  if (error) throw error;
  const idsByFingerprint = new Map((data || []).map((row: { id: number | string; fingerprint: string }) => [row.fingerprint, String(row.id)]));
  const normalizedByFingerprint = new Map<string, MacroCalendarEvent>();
  for (const { fingerprint } of active) {
    const id = idsByFingerprint.get(fingerprint);
    // A concurrent delete can cause the database guard trigger to skip this row.
    if (id) normalizedByFingerprint.set(fingerprint, { ...mergedByFingerprint.get(fingerprint)!, eventId: id });
  }
  const normalized = [...normalizedByFingerprint.values()];
  if (!normalized.length) return [];
  const payloadRows = active.flatMap(({ event, fingerprint }) => {
    const normalizedEvent = normalizedByFingerprint.get(fingerprint);
    return normalizedEvent ? [{
      fingerprint,
      provider_event_id: event.eventId,
      event_payload: normalizedEvent,
      updated_at: new Date().toISOString(),
    }] : [];
  });
  const { error: updateError } = await db.from('news_calendar_events').upsert(payloadRows, { onConflict: 'fingerprint' });
  if (updateError) throw updateError;
  return normalized;
}

export async function getCalendarEventByNumericId(id: string): Promise<MacroCalendarEvent | null> {
  if (!/^\d{1,18}$/.test(id)) return null;
  const { data, error } = await getNewsEventsClient().from('news_calendar_events')
    .select('event_payload').eq('id', id).maybeSingle();
  if (error) throw error;
  const event = data?.event_payload as MacroCalendarEvent | undefined;
  return event && typeof event === 'object' && event.eventId === id && hasRequiredNewsBenchmarks(event) ? event : null;
}
