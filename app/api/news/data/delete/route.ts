import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const dynamic = 'force-dynamic';

function getDatabase() {
  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url.startsWith('https://') || !key || key.startsWith('MY_SUPABASE_')) {
    throw new Error('News Data requires server-side Supabase credentials.');
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const type = body?.type;
    const ids = Array.isArray(body?.ids) ? body.ids : [];
    if (!['event', 'prediction'].includes(type) || ids.length < 1 || ids.length > 100) {
      return NextResponse.json({ error: 'Choose between 1 and 100 valid records to delete.' }, { status: 400 });
    }

    const db = getDatabase();
    if (type === 'prediction') {
      const predictionIds = [...new Set(ids.filter((id: unknown) => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)))];
      if (!predictionIds.length || predictionIds.length !== new Set(ids).size) {
        return NextResponse.json({ error: 'One or more prediction IDs are invalid.' }, { status: 400 });
      }
      const evaluations = await db.from('news_prediction_evaluations').delete().in('prediction_id', predictionIds).select('id');
      if (evaluations.error) throw new Error(`Unable to remove prediction evaluations: ${evaluations.error.message}`);
      const predictions = await db.from('news_predictions').delete().in('id', predictionIds).select('id');
      if (predictions.error) throw new Error(`Unable to remove predictions: ${predictions.error.message}`);
      return NextResponse.json({ deleted: predictions.data?.length || 0, deletedEvaluations: evaluations.data?.length || 0 });
    }

    const eventIds = [...new Set(ids.map((id: unknown) => Number(id)).filter((id: number) => Number.isSafeInteger(id) && id > 0))];
    if (!eventIds.length || eventIds.length !== new Set(ids.map(String)).size) {
      return NextResponse.json({ error: 'One or more event IDs are invalid.' }, { status: 400 });
    }
    const selectedEvents = await db.from('news_calendar_events').select('id,fingerprint,provider_event_id').in('id', eventIds);
    if (selectedEvents.error) throw new Error(`Unable to verify saved events: ${selectedEvents.error.message}`);
    const selectedRows = selectedEvents.data || [];
    const fingerprints = selectedRows.map((event) => event.fingerprint).filter(Boolean);
    if (fingerprints.length) {
      const tombstones = selectedRows
        .filter((event) => Boolean(event.fingerprint))
        .map((event) => ({
          fingerprint: event.fingerprint,
          provider_event_id: event.provider_event_id || null,
          deleted_at: new Date().toISOString(),
        }));
      const { error: blacklistError } = await db.from('news_calendar_event_tombstones')
        .upsert(tombstones, { onConflict: 'fingerprint' });
      if (blacklistError) throw new Error(`Unable to protect deleted events from being re-fetched: ${blacklistError.message}`);
    }
    let deletedPredictions = 0;
    let deletedEvaluations = 0;
    if (fingerprints.length) {
      const related = await db.from('news_predictions').select('id').in('event_fingerprint', fingerprints);
      if (related.error) throw new Error(`Unable to find related predictions: ${related.error.message}`);
      const predictionIds = (related.data || []).map((row) => row.id);
      if (predictionIds.length) {
        const evaluations = await db.from('news_prediction_evaluations').delete().in('prediction_id', predictionIds).select('id');
        if (evaluations.error) throw new Error(`Unable to remove related evaluations: ${evaluations.error.message}`);
        deletedEvaluations = evaluations.data?.length || 0;
        const predictions = await db.from('news_predictions').delete().in('id', predictionIds).select('id');
        if (predictions.error) throw new Error(`Unable to remove related predictions: ${predictions.error.message}`);
        deletedPredictions = predictions.data?.length || 0;
      }
    }
    const events = await db.from('news_calendar_events').delete().in('id', eventIds).select('id');
    if (events.error) throw new Error(`Unable to remove saved events: ${events.error.message}`);
    return NextResponse.json({
      deleted: events.data?.length || 0,
      deletedPredictions,
      deletedEvaluations,
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unable to delete News Data.' }, { status: 503 });
  }
}
