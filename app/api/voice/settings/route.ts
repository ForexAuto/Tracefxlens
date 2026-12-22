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
  const fetchSite = request.headers.get('sec-fetch-site');
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0].trim();
  const expectedHost = forwardedHost || request.headers.get('host');
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0].trim() || 'https';

  // Render terminates TLS at its proxy, so request.url may contain an
  // internal host. Validate against the public forwarded host instead.
  let sameOrigin = false;
  try {
    if (origin && expectedHost) {
      const originUrl = new URL(origin);
      const expectedUrl = new URL(`${forwardedProto}://${expectedHost}`);
      sameOrigin = originUrl.host === expectedUrl.host &&
        originUrl.protocol === expectedUrl.protocol;
    }
  } catch {
    sameOrigin = false;
  }

  if (!sameOrigin || fetchSite === 'cross-site') {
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
