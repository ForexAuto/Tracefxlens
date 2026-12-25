import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';

export const runtime = 'nodejs';

function matchesSecret(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: NextRequest) {
  const token = (process.env.TRACE_JARVAS_BOT_TOKEN || '').trim();
  const expectedSecret = (process.env.TRACE_JARVAS_WEBHOOK_SECRET || '').trim();

  if (!token || !expectedSecret) {
    return NextResponse.json({ ok: false, error: 'TRACE JARVAS is missing required Render configuration.' }, { status: 503 });
  }

  let body: { secret?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid request.' }, { status: 400 });
  }

  const providedSecret = typeof body.secret === 'string' ? body.secret : '';
  if (!matchesSecret(providedSecret, expectedSecret)) {
    return NextResponse.json({ ok: false, error: 'That secret does not match the value saved in Render.' }, { status: 401 });
  }

  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://tracefxlens.onrender.com/api/telegram/jarvas',
        secret_token: expectedSecret,
        allowed_updates: ['message'],
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });

    const result = await response.json().catch(() => null) as { ok?: boolean; description?: string } | null;
    if (!response.ok || !result?.ok) {
      console.error('[TRACE JARVAS] Telegram webhook registration failed:', result?.description || response.status);
      return NextResponse.json({
        ok: false,
        error: result?.description || 'Telegram rejected the webhook registration. Check that your secret uses only letters, numbers, underscores, or hyphens.',
      }, { status: 502 });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('[TRACE JARVAS] Webhook registration request failed:', error);
    return NextResponse.json({ ok: false, error: 'Could not reach Telegram. Please try again.' }, { status: 502 });
  }
}
