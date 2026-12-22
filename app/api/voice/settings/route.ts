import { NextRequest, NextResponse } from 'next/server';
import { getGeminiTtsEnabled, setGeminiTtsEnabled } from '@/lib/voice-engine-settings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStore = { 'Cache-Control': 'no-store' };

export async function GET() {
  try {
    const enabled = await getGeminiTtsEnabled();
    return NextResponse.json({ enabled }, { headers: noStore });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Voice settings are unavailable.';
    return NextResponse.json({ error: message }, { status: 503, headers: noStore });
  }
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get('origin');
  if (!origin || origin !== new URL(request.url).origin) {
    return NextResponse.json({ error: 'This settings action must come from the TraceFX Lens app.' }, { status: 403, headers: noStore });
  }

  let enabled: unknown;
  try {
    const body = await request.json();
    enabled = body?.enabled;
  } catch {
    return NextResponse.json({ error: 'Invalid voice settings request.' }, { status: 400, headers: noStore });
  }

  if (typeof enabled !== 'boolean') {
    return NextResponse.json({ error: 'Choose whether Gemini TTS should be enabled or disabled.' }, { status: 400, headers: noStore });
  }

  try {
    const saved = await setGeminiTtsEnabled(enabled);
    return NextResponse.json({ enabled: saved }, { headers: noStore });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Voice settings could not be saved.';
    return NextResponse.json({ error: message }, { status: 503, headers: noStore });
  }
}
