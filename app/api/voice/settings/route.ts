import { NextRequest, NextResponse } from 'next/server';
import { getGeminiTtsEnabled, setGeminiTtsEnabled, type VoiceWorkspace } from '@/lib/voice-engine-settings';

function parseWorkspace(value: string | null | undefined): VoiceWorkspace | null {
  return value === 'analyze' || value === 'live_chart' ? value : null;
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStore = { 'Cache-Control': 'no-store' };

export async function GET(request: NextRequest) {
  const workspace = parseWorkspace(request.nextUrl.searchParams.get('workspace') || 'analyze');
  if (!workspace) return NextResponse.json({ error: 'Choose a valid voice workspace.' }, { status: 400, headers: noStore });
  try {
    const enabled = await getGeminiTtsEnabled(workspace);
    return NextResponse.json({ enabled, workspace }, { headers: noStore });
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
  let workspace: VoiceWorkspace | null = null;
  try {
    const body = await request.json();
    enabled = body?.enabled;
    workspace = parseWorkspace(body?.workspace || 'analyze');
  } catch {
    return NextResponse.json({ error: 'Invalid voice settings request.' }, { status: 400, headers: noStore });
  }

  if (!workspace) {
    return NextResponse.json({ error: 'Choose a valid voice workspace.' }, { status: 400, headers: noStore });
  }

  if (typeof enabled !== 'boolean') {
    return NextResponse.json({ error: 'Choose whether Gemini TTS should be enabled or disabled.' }, { status: 400, headers: noStore });
  }

  try {
    const saved = await setGeminiTtsEnabled(workspace, enabled);
    return NextResponse.json({ enabled: saved, workspace }, { headers: noStore });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Voice settings could not be saved.';
    return NextResponse.json({ error: message }, { status: 503, headers: noStore });
  }
}
