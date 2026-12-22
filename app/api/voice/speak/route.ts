import { GoogleGenAI } from '@google/genai';
import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const maxDuration = 90;

const TTS_MODEL = 'gemini-3.8-flash-lite-tts';
const VOICE_STYLE = 'Use a mature, composed British English male delivery with a warm, low-mid resonant tone and clean consonants. Speak at a measured, slightly unhurried pace, around 0.92x conversational speed. Sound intelligent, attentive and quietly confident, with restrained warmth. Use natural British pronunciation. Deliver the opening address, Sir, here is the technical confluence behind this setup, warmly and confidently, then leave a brief, natural, deliberate pause before continuing into the technical explanation. Preserve clear pauses between the three briefing sections. Give important prices clear emphasis without sounding dramatic. Keep the delivery smooth and human, never announcer-like, robotic, breathless or theatrical. This is an original assistant voice; do not imitate or resemble any real actor or fictional character.';

function errorStatus(message: string) {
  return /API_KEY_INVALID|PERMISSION_DENIED|403|not found|404/i.test(message) ? 503
    : /429|quota|RESOURCE_EXHAUSTED/i.test(message) ? 429 : 502;
}

function errorMessage(message: string, status: number) {
  return status === 429
    ? 'Gemini TTS free-tier quota is currently unavailable or exhausted. Try again later.'
    : status === 503
    ? 'Gemini TTS is not enabled for this API key or account. No paid fallback was attempted.'
    : message.slice(0, 500);
}

export async function POST(request: NextRequest) {
  let text: string;
  let requestedProvider: 'auto' | 'piper' | 'gemini' = 'auto';
  try {
    const body = await request.json();
    text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (body?.provider === 'piper' || body?.provider === 'gemini' || body?.provider === 'auto') {
      requestedProvider = body.provider;
    }
  } catch {
    return NextResponse.json({ error: 'Invalid voice briefing request.' }, { status: 400 });
  }

  if (!text) return NextResponse.json({ error: 'There is no analysis text to narrate.' }, { status: 400 });
  if (text.length > 2800) return NextResponse.json({ error: 'The narration is too long. Shorten the analysis and try again.' }, { status: 413 });

  const piperUrl = (process.env.PIPER_TTS_URL || '').trim().replace(/\/$/, '');
  const piperToken = (process.env.PIPER_TTS_TOKEN || '').trim();
  const canUsePiper = Boolean(piperUrl && piperToken);
  const canUseGemini = Boolean((process.env.GEMINI_API_KEY || '').trim() && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY');

  const generateGemini = async () => {
    if (!canUseGemini) {
      return NextResponse.json({ error: 'Gemini TTS is not configured on the server.' }, { status: 503 });
    }
    try {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY!.trim() });
      const response = await ai.models.generateContent({
        model: TTS_MODEL,
        contents: [{
          role: 'user',
          parts: [{ text, speechMetadata: { style: VOICE_STYLE } }],
        }],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { voice: 'Charon' } },
        },
      });
      const audioPart = response.candidates?.[0]?.content?.parts?.find((part) => Boolean(part.inlineData?.data));
      const audio = audioPart?.inlineData?.data;
      if (!audio) return NextResponse.json({ error: 'Gemini TTS returned no audio.' }, { status: 502 });
      return NextResponse.json(
        { audio, mimeType: audioPart?.inlineData?.mimeType || 'audio/pcm;rate=24000', model: TTS_MODEL, provider: 'gemini' },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Voice generation failed.';
      const status = errorStatus(message);
      return NextResponse.json({ error: errorMessage(message, status) }, { status, headers: { 'Cache-Control': 'no-store' } });
    }
  };

  if (requestedProvider === 'gemini') return generateGemini();

  if (requestedProvider === 'piper' && !canUsePiper) {
    return NextResponse.json({ error: 'Piper TTS is not configured on the server.' }, { status: 503 });
  }

  if (canUsePiper && piperUrl && piperToken) {
    const requestId = crypto.randomUUID();
    let response: Response | null = null;
    try {
      response = await fetch(`${piperUrl}/synthesize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${piperToken}` },
        body: JSON.stringify({ text }),
        // Leave room for longer CPU synthesis while staying below Render's request ceiling.
        signal: AbortSignal.timeout(85000),
        cache: 'no-store',
      });
    } catch (error) {
      const cause = error instanceof Error && 'cause' in error ? (error as Error & { cause?: { code?: string } }).cause : undefined;
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      const category = timedOut ? 'timeout' : 'connection';
      console.error('[voice:piper] request failed', {
        requestId,
        category,
        errorName: error instanceof Error ? error.name : 'UnknownError',
        errorCode: cause?.code || null,
      });
      if (requestedProvider === 'piper') {
        return NextResponse.json({
          error: timedOut
            ? 'Piper did not respond before the 85-second limit. The service may be starting or synthesis may be too slow.'
            : 'TraceFX could not connect to the Piper service. Check the Piper service status and network connection.',
          diagnostic: { category, requestId },
        }, { status: timedOut ? 504 : 503, headers: { 'Cache-Control': 'no-store' } });
      }
    }

    if (response) {
      let result: { audio?: unknown; mimeType?: unknown; model?: unknown; detail?: unknown } = {};
      let validJson = true;
      try {
        result = await response.json();
      } catch {
        validJson = false;
      }

      if (response.ok && validJson && typeof result.audio === 'string' && result.audio) {
        return NextResponse.json(
          { audio: result.audio, mimeType: typeof result.mimeType === 'string' ? result.mimeType : 'audio/pcm;rate=24000', model: typeof result.model === 'string' ? result.model : 'piper-en_GB-jarvis-high', provider: 'piper' },
          { headers: { 'Cache-Control': 'no-store' } },
        );
      }

      const category = !validJson ? 'invalid_response' : response.status === 401 || response.status === 403 ? 'authentication'
        : response.status === 429 ? 'busy' : response.status >= 500 ? 'piper_server' : 'http_error';
      console.error('[voice:piper] service response failed', {
        requestId,
        category,
        status: response.status,
        validJson,
        hasAudio: typeof result.audio === 'string' && Boolean(result.audio),
      });

      const detail = typeof result.detail === 'string' ? result.detail : '';
      const safeError = category === 'authentication'
        ? 'Piper rejected the service credentials. Check that PIPER_TTS_TOKEN matches PIPER_API_TOKEN.'
        : category === 'busy'
        ? 'Piper is already processing another narration. Please try again shortly.'
        : category === 'invalid_response'
        ? 'Piper returned an unreadable response. Check the Piper service logs.'
        : category === 'piper_server'
        ? 'Piper encountered an internal error while generating audio.'
        : detail.slice(0, 300) || `Piper returned HTTP ${response.status}.`;

      if (requestedProvider === 'piper') {
        return NextResponse.json({ error: safeError, diagnostic: { category, status: response.status, requestId } }, {
          status: response.status === 429 ? 429 : category === 'authentication' ? 502 : 502,
          headers: { 'Cache-Control': 'no-store' },
        });
      }
    }
  } else if (requestedProvider === 'piper') {
    return NextResponse.json({ error: 'Piper TTS is not configured on the server.' }, { status: 503 });
  }

  // Automatic mode falls back to Gemini when Piper is unavailable or too slow.
  return generateGemini();
}
