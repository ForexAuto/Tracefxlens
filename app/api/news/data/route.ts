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

export async function GET(req: NextRequest) {
  try {
    const db = getDatabase();
    const params = req.nextUrl.searchParams;
    const page = Math.max(1, Math.min(100000, Number(params.get('page')) || 1));
    const limit = Math.max(10, Math.min(50, Number(params.get('limit')) || 25));
    const q = (params.get('q') || '').trim().slice(0, 100);
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    let eventsQuery = db.from('news_calendar_events').select('id,fingerprint,provider_event_id,event_payload,updated_at', { count: 'exact' }).order('updated_at', { ascending: false });
    if (q) eventsQuery = eventsQuery.ilike('event_payload->>title', `%${q.replace(/[%_]/g, '')}%`);
    let predictionsQuery = db.from('news_predictions').select('id,event_fingerprint,event_id,event_title,event_timestamp,version,prediction_json,evidence_snapshot,generated_at,locked_at,status', { count: 'exact' }).order('generated_at', { ascending: false });
    if (q) predictionsQuery = predictionsQuery.ilike('event_title', `%${q.replace(/[%_]/g, '')}%`);

    const [eventsResult, predictionsResult] = await Promise.all([
      eventsQuery.range(from, to),
      predictionsQuery.range(from, to),
    ]);
    if (eventsResult.error) throw new Error(`Unable to load saved events: ${eventsResult.error.message}`);
    if (predictionsResult.error) throw new Error(`Unable to load saved predictions: ${predictionsResult.error.message}`);

    const predictionRows = predictionsResult.data || [];
    const ids = predictionRows.map((row) => row.id);
    let evaluations: Record<string, unknown>[] = [];
    if (ids.length) {
      const { data, error } = await db.from('news_prediction_evaluations')
        .select('id,prediction_id,actual_value,forecast_value,brier_score,evaluated_at')
        .in('prediction_id', ids);
      if (error) throw new Error(`Unable to load prediction evaluations: ${error.message}`);
      evaluations = (data || []).map((row) => ({
        id: row.id, predictionId: row.prediction_id, actual: row.actual_value,
        forecast: row.forecast_value, brierScore: Number(row.brier_score), evaluatedAt: row.evaluated_at,
      }));
    }

    return NextResponse.json({
      events: eventsResult.data || [],
      predictions: predictionRows.map((row) => ({
        id: String(row.id), eventFingerprint: row.event_fingerprint, eventId: row.event_id,
        eventTitle: row.event_title, eventTimestamp: row.event_timestamp, version: row.version,
        prediction: row.prediction_json, evidenceSnapshot: row.evidence_snapshot || {},
        generatedAt: row.generated_at, lockedAt: row.locked_at, status: row.status,
      })),
      evaluations,
      page,
      pageSize: limit,
      eventTotal: eventsResult.count || 0,
      predictionTotal: predictionsResult.count || 0,
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unable to load News Data.' }, { status: 503 });
  }
}
