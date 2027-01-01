import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { buildFxMacroDataSessionSnapshot, FxMacroDataSessionResponse } from '@/lib/trading-sessions';

function getSupabase() {
  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim();
  if ((!url.startsWith('https://') && !url.startsWith('http://')) || !key || key.startsWith('MY_SUPABASE_')) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

const VALID_MODEL_ROUTES = new Set(['GS', 'GA', 'GH', 'GM', 'HY', 'NV1', 'NV2', 'QW', 'QM']);

function normalizeModelRoute(value: unknown): string | null {
  const route = String(value || '').trim().toUpperCase();
  const normalized = route === 'FB' ? 'GH' : route === 'XK' ? 'QM' : route;
  return VALID_MODEL_ROUTES.has(normalized) ? normalized : null;
}

function mapRow(row: Record<string, any>) {
  const modelRoute = normalizeModelRoute(row.model_route) || 'UNRECORDED';
  return { id: String(row.id), publicId: `tracefxlens-signal${row.journal_number}`, journalNumber: Number(row.journal_number), sourceSignalId: String(row.source_signal_id), pair: String(row.pair), signalType: row.signal_type, timeframe: String(row.timeframe), modelRoute, payload: { ...(row.payload || {}), modelRoute }, status: row.status || 'OPEN', createdAt: row.created_at };
}

export async function GET(req: NextRequest) {
  const supabase = getSupabase();
  if (!supabase) return NextResponse.json({ records: [], error: 'Trace Journal database is not configured.' }, { status: 503 });
  const id = req.nextUrl.searchParams.get('id');
  try {
    let query = supabase.from('trace_journal').select('*');
    if (id) {
      const publicIdMatch = /^tracefxlens-signal([1-9]\d*)$/.exec(id);
      query = publicIdMatch ? query.eq('journal_number', Number(publicIdMatch[1])) : query.eq('id', id);
    }
    else query = query.order('journal_number', { ascending: false });
    const { data, error } = await query;
    if (error) throw error;
    const records = (data || []).map((row) => mapRow(row as Record<string, any>));
    return id ? records[0] ? NextResponse.json({ record: records[0] }) : NextResponse.json({ error: 'Trade not found.' }, { status: 404 }) : NextResponse.json({ records });
  } catch {
    return NextResponse.json({ error: 'Unable to load Trace Journal.' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const supabase = getSupabase();
  if (!supabase) return NextResponse.json({ error: 'Trace Journal database is not configured.' }, { status: 503 });
  try {
    const body = await req.json();
    const id = String(body?.id || '').trim();
    const status = String(body?.status || '').trim().toUpperCase();
    if (!id || id.length > 128) return NextResponse.json({ error: 'A valid trade ID is required.' }, { status: 400 });
    if (!['PENDING', 'OPEN', 'WON', 'LOST', 'CLOSED', 'CANCELLED', 'EXPIRED'].includes(status)) return NextResponse.json({ error: 'Choose a valid order or trade status.' }, { status: 400 });
    const { data: current, error: currentError } = await supabase.from('trace_journal').select('*').eq('id', id).maybeSingle();
    if (currentError) throw currentError;
    if (!current) return NextResponse.json({ error: 'Trade not found.' }, { status: 404 });
    const currentStatus = String(current.status || 'OPEN').toUpperCase();
    const allowedTransition = currentStatus === 'PENDING'
      ? ['OPEN', 'CANCELLED', 'EXPIRED'].includes(status)
      : currentStatus === 'OPEN'
        ? ['WON', 'LOST', 'CLOSED'].includes(status)
        : false;
    if (!allowedTransition) {
      return NextResponse.json({ error: currentStatus === 'PENDING'
        ? 'A pending order can only be marked filled, cancelled, or expired.'
        : 'Only an open trade can be marked WON, LOST, or CLOSED.' }, { status: 409 });
    }
    const isClosingTransition = currentStatus === 'OPEN' && ['WON', 'LOST', 'CLOSED'].includes(status);
    const capturesFill = currentStatus === 'PENDING' && status === 'OPEN';
    const fillPrice = Number(body?.fillPrice);
    if (capturesFill && (!Number.isFinite(fillPrice) || fillPrice <= 0)) {
      return NextResponse.json({ error: 'Enter the actual fill price to mark this pending order as filled.' }, { status: 400 });
    }
    if (!capturesFill && body?.fillPrice != null) {
      return NextResponse.json({ error: 'A fill price can only be recorded when a pending order is marked filled.' }, { status: 400 });
    }
    const emotionalState = String(body?.emotionalState || '').trim();
    const notes = typeof body?.notes === 'string' ? body.notes.trim().slice(0, 4000) : '';
    const usedLotSize = Number(body?.usedLotSize);
    const numberOfPositions = Number(body?.numberOfPositions);
    const capturesResult = currentStatus === 'OPEN' && ['WON', 'LOST'].includes(status);
    const realizedAmount = Number(body?.realizedAmount);
    const realizedCurrency = String(body?.realizedCurrency || 'USD').trim().toUpperCase();
    const allowedEmotions = ['Calm', 'Confident', 'Focused', 'Patient', 'Anxious', 'Fearful', 'Frustrated', 'Greedy', 'FOMO', 'Revenge trading', 'Overconfident', 'Uncertain'];
    if (isClosingTransition && !allowedEmotions.includes(emotionalState)) {
      return NextResponse.json({ error: 'Choose an emotional state before closing this trade.' }, { status: 400 });
    }
    if (isClosingTransition && (!Number.isFinite(usedLotSize) || usedLotSize <= 0)) {
      return NextResponse.json({ error: 'Enter a valid used lot size greater than zero.' }, { status: 400 });
    }
    if (isClosingTransition && (!Number.isInteger(numberOfPositions) || numberOfPositions < 1)) {
      return NextResponse.json({ error: 'Enter a whole number of positions (at least 1).' }, { status: 400 });
    }
    if (capturesResult && realizedCurrency !== 'USD') {
      return NextResponse.json({ error: 'Realized profit or loss must be recorded in USD.' }, { status: 400 });
    }
    if (capturesResult && (!Number.isFinite(realizedAmount) || realizedAmount <= 0)) {
      return NextResponse.json({ error: 'Enter a valid profit or loss amount greater than zero.' }, { status: 400 });
    }
    if (!capturesResult && body?.realizedAmount != null) {
      return NextResponse.json({ error: 'A realized profit or loss amount can only be recorded when moving an OPEN trade to WON or LOST.' }, { status: 400 });
    }
    if (!isClosingTransition && (body?.emotionalState || body?.notes || body?.usedLotSize != null || body?.numberOfPositions != null)) {
      return NextResponse.json({ error: 'Trade reflection and execution details can only be recorded when moving an OPEN trade to WON, LOST, or CLOSED.' }, { status: 400 });
    }
    const payload = { ...(current.payload || {}) };
    const recordedAt = new Date().toISOString();
    const priorOrderEvents = Array.isArray(payload.orderLifecycle) ? payload.orderLifecycle : [{ status: currentStatus, recordedAt: current.created_at, source: 'LEGACY_RECORD' }];
    payload.orderLifecycle = [...priorOrderEvents, { status, recordedAt, ...(capturesFill ? { fillPrice } : {}) }].slice(-20);
    if (capturesFill) {
      payload.orderFill = { fillPrice, plannedEntryPrice: payload.entryPrice ?? null, filledAt: recordedAt };
    }
    if (isClosingTransition) {
      payload.tradeReflection = { emotionalState, notes, recordedAt };
      payload.tradeExecution = { usedLotSize, numberOfPositions, recordedAt };
      if (capturesResult) payload.tradeResult = { amount: realizedAmount, currency: 'USD', recordedAt };
    }
    const { data, error } = await supabase.from('trace_journal').update({ status, payload }).eq('id', id).eq('status', current.status || 'OPEN').select('*').maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ error: 'This trade was updated elsewhere. Refresh and try again.' }, { status: 409 });
    return NextResponse.json({ record: mapRow(data as Record<string, any>) });
  } catch {
    return NextResponse.json({ error: 'Unable to update trade status.' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const supabase = getSupabase();
  if (!supabase) return NextResponse.json({ error: 'Trace Journal database is not configured.' }, { status: 503 });
  try {
    const body = await req.json();
    const id = String(body?.id || '').trim();
    if (!id || id.length > 128) return NextResponse.json({ error: 'A valid trade ID is required.' }, { status: 400 });
    const { data, error } = await supabase.from('trace_journal').delete().eq('id', id).select('id').maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ error: 'Trade not found.' }, { status: 404 });
    return NextResponse.json({ deleted: true, id: String(data.id) });
  } catch {
    return NextResponse.json({ error: 'Unable to delete Trace Journal trade.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const supabase = getSupabase();
  if (!supabase) return NextResponse.json({ error: 'Trace Journal database is not configured.' }, { status: 503 });
  try {
    const body = await req.json();
    const signalId = String(body?.signalId || '').trim();
    if (!signalId || signalId.length > 128) return NextResponse.json({ error: 'A valid signal is required.' }, { status: 400 });
    const { data: signal, error: signalError } = await supabase.from('signal_history').select('*').eq('id', signalId).maybeSingle();
    if (signalError) throw signalError;
    if (!signal) return NextResponse.json({ error: 'The original signal could not be found.' }, { status: 404 });
    if (signal.signal_type !== 'BUY' && signal.signal_type !== 'SELL') return NextResponse.json({ error: 'Only BUY and SELL signals can be logged as trades.' }, { status: 400 });
    const modelRoute = normalizeModelRoute(signal.model_route);
    if (!modelRoute) return NextResponse.json({ error: 'This signal has no valid model attribution. It cannot be logged until its originating model is recorded.' }, { status: 409 });

    const { data: existing, error: existingError } = await supabase.from('trace_journal').select('*').eq('source_signal_id', signalId).maybeSingle();
    if (existingError) throw existingError;
    if (existing) return NextResponse.json({ record: mapRow(existing as Record<string, any>), alreadyLogged: true });

    // The journal entry represents this archived signal, so preserve the signal's
    // original creation time instead of stamping the moment the user clicks Log Trade.
    const parsedSignalCreatedAt = Date.parse(String(signal.created_at || ''));
    const signalCreatedAt = Number.isFinite(parsedSignalCreatedAt)
      ? new Date(parsedSignalCreatedAt).toISOString()
      : new Date().toISOString();
    const sessionCapturedAt = signalCreatedAt;
    const sessionAtMs = parsedSignalCreatedAt || Date.parse(signalCreatedAt);
    const sessionResponse = await fetch(
      `https://api.fxmacrodata.com/v1/market_sessions?at=${encodeURIComponent(sessionCapturedAt)}`,
      { headers: { Accept: 'application/json' }, cache: 'no-store' }
    );
    if (!sessionResponse.ok) {
      return NextResponse.json(
        { error: 'FXMacroData could not provide the session snapshot for this signal. No local session estimate was used; try again later.' },
        { status: 502 }
      );
    }
    const sessionData = (await sessionResponse.json()) as FxMacroDataSessionResponse;
    if (!sessionData.now_utc || !Number.isFinite(sessionData.now_unix) || !Array.isArray(sessionData.sessions) || !Array.isArray(sessionData.overlaps)) {
      return NextResponse.json(
        { error: 'FXMacroData returned an invalid historical session snapshot. The trade was not logged.' },
        { status: 502 }
      );
    }
    const sessionSnapshot = buildFxMacroDataSessionSnapshot(
      sessionData,
      sessionAtMs,
      sessionData.now_unix * 1000,
      'UTC',
      signal.pair
    );
    const activeSessions = sessionSnapshot.sessions.filter((session) => session.isOpen);
    const tradingSession = {
      headline: sessionSnapshot.headline,
      activeSessions: activeSessions.map((session) => session.name),
      stateKind: sessionSnapshot.stateKind,
      capturedAt: sessionCapturedAt,
      clockZone: 'UTC',
    };

    const resolvedOrderType = String(signal.order_type || '').toUpperCase();
    const isPendingOrder = ['BUY_LIMIT', 'SELL_LIMIT', 'BUY_STOP', 'SELL_STOP'].includes(resolvedOrderType)
      || ['Pending Limit', 'Pending Stop'].includes(String(signal.execution_category || ''));
    const loggedAt = new Date().toISOString();
    const payload = {
      tradingSession,
      orderLifecycle: [{ status: isPendingOrder ? 'PENDING' : 'OPEN', recordedAt: loggedAt, source: 'SIGNAL_LOGGED' }],
      id: signal.id, pair: signal.pair, timeframe: signal.timeframe, modelRoute,
      signalType: signal.signal_type, orderType: signal.order_type || null, executionCategory: signal.execution_category,
      signalConfidence: typeof signal.signal_confidence === 'number' ? signal.signal_confidence : null,
      currentMarketPrice: signal.current_market_price, entryPrice: signal.entry_price, stopLoss: signal.stop_loss,
      takeProfit1: signal.take_profit_1, takeProfit2: signal.take_profit_2, takeProfit3: signal.take_profit_3,
      preferredTakeProfit: signal.preferred_take_profit ?? null, preferredTakeProfitReason: signal.preferred_take_profit_reason ?? null,
      riskRewardRatio: signal.risk_reward_ratio, marketStructure: signal.market_structure, confidenceSummary: signal.confidence_summary,
      entryTriggerNote: signal.entry_trigger_note, invalidationCondition: signal.invalidation_condition,
      technicalRationale: signal.technical_rationale || [], keyLevels: signal.key_levels || [],
      chartImageUrl: signal.chart_image_url || null, signalCreatedAt: signal.created_at, originalOutcome: signal.outcome || null,
    };
    const { data: inserted, error: insertError } = await supabase.from('trace_journal').insert({
      id: crypto.randomUUID(), source_signal_id: signalId, pair: signal.pair, signal_type: signal.signal_type,
      timeframe: signal.timeframe, model_route: modelRoute, payload, status: isPendingOrder ? 'PENDING' : 'OPEN',
      created_at: signalCreatedAt,
    }).select('*').single();
    if (insertError) {
      const { data: concurrent } = await supabase.from('trace_journal').select('*').eq('source_signal_id', signalId).maybeSingle();
      if (concurrent) return NextResponse.json({ record: mapRow(concurrent as Record<string, any>), alreadyLogged: true });
      throw insertError;
    }
    return NextResponse.json({ record: mapRow(inserted as Record<string, any>) }, { status: 201 });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error || 'Unknown database error');
    console.error('[Trace Journal] Log Trade failed:', detail);
    return NextResponse.json(
      { error: `Unable to log this trade: ${detail.slice(0, 500)}` },
      { status: 500 }
    );
  }
}
