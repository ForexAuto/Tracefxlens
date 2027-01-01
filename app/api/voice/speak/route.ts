import { GoogleGenAI } from '@google/genai';
import { NextRequest, NextResponse } from 'next/server';
import { getGeminiTtsEnabled, type VoiceWorkspace } from '@/lib/voice-engine-settings';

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
  let workspace: VoiceWorkspace;
  let manual: boolean;
  try {
    const body = await request.json();
    text = typeof body?.text === 'string' ? body.text.trim() : '';
    manual = body?.manual === true;
    const requestedWorkspace = body?.workspace;
    if (requestedWorkspace !== undefined && requestedWorkspace !== 'analyze' && requestedWorkspace !== 'live_chart') {
      return NextResponse.json({ error: 'Choose a valid voice workspace.' }, { status: 400 });
    }
    workspace = requestedWorkspace === 'live_chart' ? 'live_chart' : 'analyze';
  } catch {
    return NextResponse.json({ error: 'Invalid voice briefing request.' }, { status: 400 });
  }

  if (!text) return NextResponse.json({ error: 'There is no analysis text to narrate.' }, { status: 400 });
  if (text.length > 2800) return NextResponse.json({ error: 'The narration is too long. Shorten the analysis and try again.' }, { status: 413 });

  try {
    const enabled = await getGeminiTtsEnabled(workspace);
    if (!enabled && !manual) {
      return NextResponse.json(
        { error: workspace === 'live_chart'
          ? 'Gemini TTS is disabled for Live Chart Terminal in Voice Assistant settings.'
          : 'Gemini TTS is disabled for Smart Chart Analysis in Voice Assistant settings.' },
        { status: 423, headers: { 'Cache-Control': 'no-store' } },
      );
    }
  } catch {
    return NextResponse.json(
      { error: 'Voice engine settings are unavailable. Gemini narration is paused until settings can be checked.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  if (!(process.env.GEMINI_API_KEY || '').trim() || process.env.GEMINI_API_KEY === 'MY_GEMINI_API_KEY') {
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
}
