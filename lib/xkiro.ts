export const XKIRO_QWEN_MAX_MODEL = 'qwen/qwen3.8-max:free';

export function hasXkiroApiKey(): boolean {
  const key = (process.env.XKIRO_API_KEY || '').trim();
  return Boolean(key && key !== 'YOUR_XKIRO_API_KEY');
}

type XkiroInputPart = Record<string, string>;
type XkiroInput = string | Array<{ role: 'user'; content: XkiroInputPart[] }>;

function toChatMessages(input: XkiroInput, instructions?: string) {
  const messages: Array<{ role: 'system' | 'user'; content: string | Array<Record<string, unknown>> }> = [];
  if (instructions?.trim()) messages.push({ role: 'system', content: instructions });
  if (typeof input === 'string') {
    messages.push({ role: 'user', content: input });
    return messages;
  }
  for (const item of input) {
    const content = item.content.map((part) => {
      if (part.type === 'input_image' && part.image_url) {
        return { type: 'image_url', image_url: { url: part.image_url, detail: part.detail || 'high' } };
      }
      return { type: 'text', text: part.text || '' };
    });
    messages.push({ role: 'user', content });
  }
  return messages;
}

export async function createXkiroChatStream(options: {
  model?: string;
  input: XkiroInput;
  instructions?: string;
  signal?: AbortSignal;
  maxOutputTokens?: number;
}): Promise<AsyncIterable<string>> {
  const apiKey = (process.env.XKIRO_API_KEY || '').trim();
  if (!apiKey || apiKey === 'YOUR_XKIRO_API_KEY') {
    throw new Error('xKiro is not configured. Add XKIRO_API_KEY to the server environment.');
  }
  const response = await fetch('https://api.xkiro.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({
      model: options.model || XKIRO_QWEN_MAX_MODEL,
      messages: toChatMessages(options.input, options.instructions),
      stream: true,
      max_tokens: options.maxOutputTokens || 12000,
      temperature: 0.2,
    }),
    signal: options.signal,
    cache: 'no-store',
  });
  if (!response.ok) {
    let detail = '';
    try {
      const body = await response.json();
      detail = body?.error?.message || body?.error || '';
    } catch {
      detail = await response.text().catch(() => '');
    }
    throw new Error(`xKiro API request failed (HTTP ${response.status}): ${String(detail || response.statusText).slice(0, 1200)}`);
  }
  if (!response.body) throw new Error('xKiro returned an empty streaming response.');
  return (async function* () {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let receivedText = false;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let boundary = buffer.indexOf('\n\n');
        while (boundary >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            let event: any;
            try { event = JSON.parse(payload); } catch { continue; }
            if (event?.error) throw new Error(event.error.message || JSON.stringify(event.error));
            const delta = event?.choices?.[0]?.delta?.content;
            if (typeof delta === 'string' && delta) {
              receivedText = true;
              yield delta;
            } else if (Array.isArray(delta)) {
              for (const part of delta) if (typeof part?.text === 'string' && part.text) {
                receivedText = true;
                yield part.text;
              }
            }
          }
          boundary = buffer.indexOf('\n\n');
        }
      }
      if (!receivedText) throw new Error('xKiro stream ended without generating text.');
    } finally {
      reader.releaseLock();
    }
  })();
}
