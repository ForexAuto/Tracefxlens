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
    try {
      const response = await fetch(`${piperUrl}/synthesize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${piperToken}` },
        body: JSON.stringify({ text }),
        // Leave room for longer CPU synthesis while staying below Render's request ceiling.
        signal: AbortSignal.timeout(85000),
        cache: 'no-store',
      });
      const result = await response.json().catch(() => ({}));
      if (response.ok && typeof result.audio === 'string' && result.audio) {
        return NextResponse.json(
          { audio: result.audio, mimeType: result.mimeType || 'audio/pcm;rate=24000', model: result.model || 'piper-en_GB-jarvis-high', provider: 'piper' },
          { headers: { 'Cache-Control': 'no-store' } },
        );
      }
      const detail = typeof result.detail === 'string' ? result.detail : 'Piper could not generate the narration.';
      if (requestedProvider === 'piper') {
        return NextResponse.json({ error: detail.slice(0, 500) }, {
          status: response.status === 429 ? 429 : response.status === 504 ? 504 : 502,
          headers: { 'Cache-Control': 'no-store' },
        });
      }
    } catch {
      if (requestedProvider === 'piper') {
        return NextResponse.json({ error: 'Piper voice service is temporarily unavailable or took too long to respond.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
      }
    }
  } else if (requestedProvider === 'piper') {
    return NextResponse.json({ error: 'Piper TTS is not configured on the server.' }, { status: 503 });
  }

  // Automatic mode falls back to Gemini when Piper is unavailable or too slow.
  return generateGemini();
}
