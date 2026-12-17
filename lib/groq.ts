export const GROQ_QWEN_MODEL = 'qwen/qwen3.8-27b';

export function hasGroqApiKey(): boolean {
  const key = (process.env.GROQ_API_KEY || '').trim();
  return Boolean(key && key !== 'MY_GROQ_API_KEY');
}

type GroqInputPart = { type: string; text?: string; image_url?: string };

function toGroqContent(input: unknown): Array<Record<string, unknown>> {
  if (typeof input === 'string') return [{ type: 'text', text: input }];
  if (!Array.isArray(input)) return [{ type: 'text', text: String(input ?? '') }];
  const content: Array<Record<string, unknown>> = [];
  for (const rawItem of input) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as Record<string, unknown>;
    if (!Array.isArray(item.content)) {
      if (typeof item.content === 'string' && item.content.trim()) content.push({ type: 'text', text: item.content });
      continue;
    }
    for (const rawPart of item.content) {
      if (!rawPart || typeof rawPart !== 'object') continue;
      const part = rawPart as GroqInputPart;
      if ((part.type === 'input_text' || part.type === 'text') && typeof part.text === 'string') {
        content.push({ type: 'text', text: part.text });
      } else if (part.type === 'input_image' && typeof part.image_url === 'string') {
        content.push({ type: 'image_url', image_url: { url: part.image_url } });
      }
    }
  }
  return content;
}

export async function createGroqChatCompletionStream(options: {
  input: unknown;
  instructions?: string;
  signal?: AbortSignal;
}): Promise<AsyncIterable<string>> {
  const apiKey = (process.env.GROQ_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GROQ_API_KEY') throw new Error('GROQ_API_KEY is not configured on the server.');

  const messages: Array<Record<string, unknown>> = [];
  if (options.instructions) messages.push({ role: 'system', content: options.instructions });
  messages.push({ role: 'user', content: toGroqContent(options.input) });

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: GROQ_QWEN_MODEL,
      messages,
      temperature: 0.2,
      max_completion_tokens: 12000,
      stream: true,
    }),
    signal: options.signal,
    cache: 'no-store',
  });

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 1600);
    throw new Error(`Groq API error (${response.status}): ${detail || response.statusText}`);
  }
  if (!response.body) throw new Error('Groq API returned an empty response stream.');

  return (async function* () {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const parsed = JSON.parse(payload) as { choices?: Array<{ delta?: { content?: string | Array<{ text?: string }> } }> };
            const delta = parsed.choices?.[0]?.delta?.content;
            if (typeof delta === 'string' && delta) yield delta;
            else if (Array.isArray(delta)) for (const part of delta) if (part.text) yield part.text;
          } catch {
            // Ignore malformed or partial SSE frames; the next frame remains independently parseable.
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  })();
}
