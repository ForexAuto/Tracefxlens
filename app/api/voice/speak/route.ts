import { GoogleGenAI } from '@google/genai';
import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const maxDuration = 60;

const TTS_MODEL = 'gemini-3.8-flash-tts';
const VOICE_STYLE = 'A mature, refined British English male voice with a smooth resonant baritone, crisp articulation, measured pacing, calm intelligence, understated confidence and subtle warmth. Sound like an original sophisticated AI assistant: composed, precise and reassuring. Natural contemporary British pronunciation. Do not imitate or resemble any real actor or existing fictional character.';

export async function POST(request: NextRequest) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return NextResponse.json({ error: 'Gemini API is not configured on the server.' }, { status: 503 });
  }

  try {
    const body = await request.json();
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text) return NextResponse.json({ error: 'There is no analysis text to narrate.' }, { status: 400 });
    if (text.length > 3200) return NextResponse.json({ error: 'The narration is too long. Shorten the analysis and try again.' }, { status: 413 });

    const ai = new GoogleGenAI({ apiKey });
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

    const audioPart = response.candidates?.[0]?.content?.parts?.find(
      (part) => part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/')
    );
    if (!audioPart?.inlineData?.data) {
      throw new Error('Gemini TTS returned no audio. Check that this model is enabled for your Gemini API account.');
    }

    return NextResponse.json({
      audio: audioPart.inlineData.data,
      mimeType: audioPart.inlineData.mimeType || 'audio/wav',
      model: TTS_MODEL,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Voice generation failed.';
    const status = /API_KEY_INVALID|PERMISSION_DENIED|403|not found|404/i.test(message) ? 503
      : /429|quota|RESOURCE_EXHAUSTED/i.test(message) ? 429 : 502;
    return NextResponse.json({
      error: status === 429
        ? 'Gemini TTS free-tier quota is currently unavailable or exhausted. Try again later.'
        : status === 503
        ? 'Gemini TTS is not enabled for this API key or account. No paid fallback was attempted.'
        : message.slice(0, 500),
    }, { status });
  }
}
