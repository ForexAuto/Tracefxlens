import { NextRequest, NextResponse } from 'next/server';
import { isSupportedMarketPair } from '@/lib/trading-data';

export const dynamic = 'force-dynamic';

const VALID_TIMEFRAMES = new Set(['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1']);
const VALID_SIGNALS = new Set(['BUY', 'SELL']);
const VALID_MODES = new Set(['ms', 'snd']);
const VALID_ALERT_KINDS = new Set(['signal', 'invalidated', 'bias_flipped']);

function cleanField(value: unknown, maxLen = 120): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export async function POST(request: NextRequest) {
  const token = (process.env.TRACE_JARVAS_BOT_TOKEN || '').trim();
  const chatId = (
    process.env.TRACE_JARVAS_ALERT_CHAT_ID ||
    process.env.TRACE_JARVAS_ALLOWED_USER_ID ||
    ''
  ).trim();

  if (!token || !chatId) {
    return NextResponse.json(
      {
        ok: false,
        configured: false,
        error: 'Telegram bot credentials are not configured on the server.',
      },
      { status: 503 },
    );
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ ok: false, error: 'Invalid alert payload.' }, { status: 400 });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  const pair = cleanField(body.pair, 16).toUpperCase();
  const timeframe = cleanField(body.timeframe, 8).toUpperCase();
  const strategyMode = cleanField(body.strategyMode, 8).toLowerCase();
  const alertKindRaw = cleanField(body.alertKind, 20).toLowerCase() || 'signal';

  if (!isSupportedMarketPair(pair) || !VALID_TIMEFRAMES.has(timeframe)) {
    return NextResponse.json({ ok: false, error: 'Unsupported pair or timeframe.' }, { status: 400 });
  }
  if (!VALID_MODES.has(strategyMode)) {
    return NextResponse.json({ ok: false, error: 'Invalid strategy mode.' }, { status: 400 });
  }
  if (!VALID_ALERT_KINDS.has(alertKindRaw)) {
    return NextResponse.json({ ok: false, error: 'Invalid alert kind.' }, { status: 400 });
  }

  const modeLabel = strategyMode === 'snd' ? 'Supply & Demand' : 'Market Structure';
  const triggerReason = cleanField(body.triggerReason, 120) || 'Thesis review';
  const stamp = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  let lines: string[];

  if (alertKindRaw === 'invalidated' || alertKindRaw === 'bias_flipped') {
    const prevBias = cleanField(body.previousBias, 24) || 'Neutral';
    const nextBias = cleanField(body.nextBias, 24) || 'Neutral';
    const deltaNote = cleanField(body.deltaNote, 240);
    const waitingFor = cleanField(body.waitingFor, 200);
    const summary = cleanField(body.summary, 240);
    const invPrice = cleanField(body.invalidationPrice, 32);

    const headline =
      alertKindRaw === 'invalidated'
        ? `THESIS INVALIDATED · ${pair} · ${timeframe}`
        : `BIAS FLIPPED · ${pair} · ${timeframe}`;

    lines = [
      headline,
      `Strategy: ${modeLabel}`,
      alertKindRaw === 'invalidated'
        ? `Previous bias: ${prevBias} -> ${nextBias}`
        : `Shift: ${prevBias} -> ${nextBias}`,
      `Trigger: ${triggerReason}`,
    ];
    if (deltaNote) lines.push('', `What changed: ${deltaNote}`);
    if (summary) lines.push(`Thesis: ${summary}`);
    if (waitingFor) lines.push(`Watching next: ${waitingFor}`);
    if (invPrice) lines.push(`Invalidation: ${invPrice}`);
    lines.push('', stamp);
  } else {
    const signalType = cleanField(body.signalType, 8).toUpperCase();
    if (!VALID_SIGNALS.has(signalType)) {
      return NextResponse.json(
        { ok: false, error: 'Only BUY and SELL signals are sent to Telegram.' },
        { status: 400 },
      );
    }

    const orderType = cleanField(body.orderType, 24).toUpperCase() || signalType;
    const entryPrice = cleanField(body.entryPrice, 32) || '—';
    const stopLoss = cleanField(body.stopLoss, 32) || '—';
    const tp1 = cleanField(body.takeProfit1, 32) || '—';
    const tp2 = cleanField(body.takeProfit2, 32) || '—';
    const tp3 = cleanField(body.takeProfit3, 32) || '—';
    const rr = cleanField(body.riskRewardRatio, 24) || '—';
    const invalidation = cleanField(body.invalidationCondition, 220);
    const deltaNote = cleanField(body.deltaNote, 180);
    const preferredTp =
      body.preferredTakeProfit === 1 ||
      body.preferredTakeProfit === 2 ||
      body.preferredTakeProfit === 3
        ? body.preferredTakeProfit
        : null;
    const confidenceRaw = Number(body.signalConfidence);
    const confidence =
      Number.isFinite(confidenceRaw) && confidenceRaw >= 0 && confidenceRaw <= 100
        ? `${Math.round(confidenceRaw)}%`
        : '—';

    const markTp = (n: number, value: string) => (preferredTp === n ? `${value} (Primary)` : value);

    lines = [
      `${orderType} · ${pair} · ${timeframe}`,
      `Strategy: ${modeLabel}`,
      `Trigger: ${triggerReason}`,
      `Confidence: ${confidence} · R:R ${rr}`,
      '',
      `Entry: ${entryPrice}`,
      `Stop Loss: ${stopLoss}`,
      `TP1: ${markTp(1, tp1)}`,
      `TP2: ${markTp(2, tp2)}`,
      `TP3: ${markTp(3, tp3)}`,
    ];

    if (deltaNote) lines.push('', `Thesis note: ${deltaNote}`);
    if (invalidation) lines.push('', `Invalidation: ${invalidation}`);
    lines.push('', stamp);
  }

  const text = lines.join('\n');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return NextResponse.json(
        {
          ok: false,
          configured: true,
          error: `Telegram delivery failed (${response.status}).`,
        },
        { status: 502 },
      );
    }

    const result = (await response.json().catch(() => null)) as {
      ok?: boolean;
      result?: { message_id?: number };
    } | null;

    if (!result?.ok) {
      return NextResponse.json(
        { ok: false, configured: true, error: 'Telegram rejected the alert message.' },
        { status: 502 },
      );
    }

    return NextResponse.json({
      ok: true,
      configured: true,
      messageId: result.result?.message_id ?? null,
    });
  } catch (error) {
    const isAbort = error instanceof Error && error.name === 'AbortError';
    return NextResponse.json(
      {
        ok: false,
        configured: true,
        error: isAbort ? 'Telegram delivery timed out.' : 'Unable to reach Telegram.',
      },
      { status: 502 },
    );
  } finally {
    clearTimeout(timeout);
  }
}
