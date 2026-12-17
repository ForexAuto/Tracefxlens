import { GoogleGenAI } from '@google/genai';
import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const maxDuration = 60;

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
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return NextResponse.json({ error: 'Gemini API is not configured on the server.' }, { status: 503 });
  }

  let text: string;
  try {
    const body = await request.json();
    text = typeof body?.text === 'string' ? body.text.trim() : '';
  } catch {
    return NextResponse.json({ error: 'Invalid voice briefing request.' }, { status: 400 });
  }

  if (!text) return NextResponse.json({ error: 'There is no analysis text to narrate.' }, { status: 400 });
  if (text.length > 3200) return NextResponse.json({ error: 'The narration is too long. Shorten the analysis and try again.' }, { status: 413 });

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        const ai = new GoogleGenAI({ apiKey });
        const response = await ai.models.generateContentStream({
          model: TTS_MODEL,
          contents: [{
            role: 'user',
            parts: [{ text, speechMetadata: { style: VOICE_STYLE } }],
          }],
          config: {
            responseModalities: ['AUDIO'],
            responseFormat: [{ audio: { mimeType: 'audio/l16', sampleRate: 24000 } }],
            speechConfig: { voiceConfig: { voice: 'Charon' } },
          },
        });

        for await (const chunk of response) {
          const parts = chunk.candidates?.[0]?.content?.parts || [];
          for (const part of parts) {
            const audio = part.inlineData?.data;
            if (audio) {
              controller.enqueue(encoder.encode(JSON.stringify({ audio }) + '\n'));
            }
          }
        }
        controller.enqueue(encoder.encode(JSON.stringify({ done: true, model: TTS_MODEL }) + '\n'));
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Voice generation failed.';
        const status = errorStatus(message);
        controller.enqueue(encoder.encode(JSON.stringify({ error: errorMessage(message, status), status }) + '\n'));
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
