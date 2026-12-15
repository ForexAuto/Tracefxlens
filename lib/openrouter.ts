/**
 * OpenRouter streaming adapter for the free Gemma 4 26B A4B endpoint.
 * The route owns provider ordering, retries, attribution and client cancellation.
 */
export const OPENROUTER_GEMMA_MODEL = 'google/gemma-4-26b-a4b-it:free';

export function hasOpenRouterApiKey(): boolean {
  const key = (process.env.OPENROUTER_API_KEY || '').trim();
  return Boolean(key && key !== 'MY_OPENROUTER_API_KEY');
}

function getApiKey(): string {
  const key = (process.env.OPENROUTER_API_KEY || '').trim();
  if (!key || key === 'MY_OPENROUTER_API_KEY') {
    throw new Error('OPENROUTER_API_KEY is not configured on the server.');
  }
  return key;
}

function toChatContent(input: unknown): unknown {
  if (typeof input === 'string') return input;
  if (!Array.isArray(input)) return String(input ?? '');
  const content: Array<Record<string, unknown>> = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const part = item as Record<string, unknown>;
    if ((part.type === 'input_text' || part.type === 'text') && typeof part.text === 'string') {
      content.push({ type: 'text', text: part.text });
    } else if (part.type === 'input_image' && typeof part.image_url === 'string') {
      content.push({ type: 'image_url', image_url: { url: part.image_url } });
    }
  }
  return content;
}

async function readUpstreamError(response: Response): Promise<Error> {
  let message = response.statusText || 'OpenRouter request failed.';
  let providerCode: string | number | undefined;
  let providerType: string | undefined;
  try {
    const body = await response.json();
    if (typeof body?.error?.message === 'string') message = body.error.message;
    else if (typeof body?.message === 'string') message = body.message;
    if (typeof body?.error?.code === 'string' || typeof body?.error?.code === 'number') {
      providerCode = body.error.code;
    }
    if (typeof body?.error?.type === 'string') providerType = body.error.type;
  } catch {
    // Keep the HTTP status and status text when the upstream body is not JSON.
  }
  const details = [
    `HTTP ${response.status}`,
    providerCode !== undefined ? `code ${providerCode}` : '',
    providerType ? `type ${providerType}` : '',
    message,
  ].filter(Boolean).join(' — ');
  return new Error(`OpenRouter: ${details}`);
}

export async function createOpenRouterGemmaStream(options: {
  input: unknown;
  instructions?: string;
  signal?: AbortSignal;
}): Promise<AsyncIterable<string>> {
  const messages: Array<Record<string, unknown>> = [];
  if (options.instructions?.trim()) {
    messages.push({ role: 'system', content: options.instructions });
  }
  messages.push({ role: 'user', content: toChatContent(options.input) });

  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${getApiKey()}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'HTTP-Referer': process.env.APP_URL || 'https://tracefxlens.onrender.com',
      'X-Title': 'TraceFX Lens',
    },
    body: JSON.stringify({
      model: OPENROUTER_GEMMA_MODEL,
      messages,
      stream: true,
      temperature: 0.2,
      max_tokens: 12000,
    }),
    signal: options.signal,
    cache: 'no-store',
  });

  if (!response.ok) throw await readUpstreamError(response);
  if (!response.body) throw new Error('OpenRouter returned an empty streaming response.');

  return (async function* () {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let yieldedText = false;

    const parseBlock = (block: string): string | null => {
      const data = block
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('\n');
      if (!data || data === '[DONE]') return null;
      const event = JSON.parse(data);
      if (event?.error) {
        throw new Error(event.error.message || 'OpenRouter model request failed.');
      }
      const choice = event?.choices?.[0];
      if (choice?.finish_reason === 'length') {
        throw new Error('OPENROUTER_TRUNCATED: Gemma reached its output token limit before completing the signal.');
      }
      const content = choice?.delta?.content;
      if (typeof content === 'string' && content.length > 0) return content;
      if (Array.isArray(content)) {
        return content.map((part) => typeof part?.text === 'string' ? part.text : '').join('');
      }
      return null;
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let boundary = buffer.indexOf('\n\n');
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const text = parseBlock(block);
          if (text) {
            yieldedText = true;
            yield text;
          }
          boundary = buffer.indexOf('\n\n');
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        const text = parseBlock(buffer);
        if (text) {
          yieldedText = true;
          yield text;
        }
      }
      if (!yieldedText) throw new Error('OpenRouter stream ended without generating analysis text.');
    } finally {
      reader.releaseLock();
    }
  })();
}
