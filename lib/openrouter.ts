/**
 * OpenRouter streaming adapter for the free Gemma 4 26B A4B endpoint.
 * Analyze is currently GM-only; errors retain upstream routing and rate-limit
 * metadata so quota exhaustion can be distinguished from provider capacity.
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

function parseRetryAfterMs(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('OpenRouter request was cancelled.'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('OpenRouter request was cancelled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function readUpstreamError(response: Response): Promise<Error> {
  let message = response.statusText || 'OpenRouter request failed.';
  let providerCode: string | number | undefined;
  let providerType: string | undefined;
  let providerName: string | undefined;

  try {
    const body = await response.json();
    const error = body?.error ?? body;
    if (typeof error?.message === 'string') message = error.message;
    if (typeof error?.code === 'string' || typeof error?.code === 'number') {
      providerCode = error.code;
    }
    if (typeof error?.type === 'string') providerType = error.type;
    const metadata = error?.metadata ?? body?.metadata;
    if (typeof metadata?.provider_name === 'string') providerName = metadata.provider_name;
    else if (typeof metadata?.provider === 'string') providerName = metadata.provider;
  } catch {
    // Keep HTTP status and headers when the upstream body is not JSON.
  }

  const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
  const rateHeaders = [
    ['limit', response.headers.get('x-ratelimit-limit')],
    ['remaining', response.headers.get('x-ratelimit-remaining')],
    ['reset', response.headers.get('x-ratelimit-reset')],
    ['requests-limit', response.headers.get('x-ratelimit-requests-limit')],
    ['requests-remaining', response.headers.get('x-ratelimit-requests-remaining')],
    ['requests-reset', response.headers.get('x-ratelimit-requests-reset')],
  ]
    .filter((entry): entry is [string, string] => Boolean(entry[1]))
    .map(([key, value]) => `${key}=${value}`);

  const classification =
    response.status === 429
      ? 'Rate limited: OpenRouter quota/rate limit or upstream provider capacity was reached.'
      : response.status >= 500
        ? 'OpenRouter or its upstream provider returned a server error.'
        : 'OpenRouter rejected the request.';

  const details = [
    `HTTP ${response.status}`,
    providerCode !== undefined ? `code ${providerCode}` : '',
    providerType ? `type ${providerType}` : '',
    providerName ? `upstream provider ${providerName}` : '',
    classification,
    `provider message: ${message}`,
    retryAfterMs !== null ? `Retry-After: ${Math.ceil(retryAfterMs / 1000)}s` : '',
    rateHeaders.length ? `rate-limit headers: ${rateHeaders.join(', ')}` : '',
  ].filter(Boolean).join(' — ');

  return new Error(`OpenRouter: ${details}`);
}

async function fetchGemmaResponse(
  request: RequestInit,
  signal?: AbortSignal
): Promise<Response> {
  const maxServerRetries = 2;
  let attempt = 0;

  while (true) {
    if (signal?.aborted) throw new Error('OpenRouter request was cancelled.');
    let response: Response;
    try {
      response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        ...request,
        signal,
        cache: 'no-store',
      });
    } catch (error) {
      if (signal?.aborted) throw new Error('OpenRouter request was cancelled.');
      throw error;
    }

    if (response.ok) return response;

    const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
    const retryableServerError = [500, 502, 503, 504].includes(response.status);
    // A 429 without a short Retry-After is usually a quota/capacity condition.
    // Do not hammer the free endpoint or burn more daily requests in that case.
    const retryableRateLimit = response.status === 429 &&
      retryAfterMs !== null && retryAfterMs > 0 && retryAfterMs <= 8000;

    if (attempt >= maxServerRetries || (!retryableServerError && !retryableRateLimit)) {
      throw await readUpstreamError(response);
    }

    const delayMs = retryableRateLimit
      ? retryAfterMs!
      : Math.min(2000, 500 * (2 ** attempt));
    await response.body?.cancel().catch(() => undefined);
    await wait(delayMs, signal);
    attempt += 1;
  }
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

  const response = await fetchGemmaResponse({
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
  }, options.signal);

  if (!response.body) throw new Error('OpenRouter returned an empty streaming response.');

  return (async function* () {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let yieldedText = false;

    const parseBlock = (block: string): string | null => {
      const data = block
        .split('\\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('\\n');
      if (!data || data === '[DONE]') return null;
      const event = JSON.parse(data);
      if (event?.error) {
        const upstream = event.error;
        const provider = upstream?.metadata?.provider_name || upstream?.metadata?.provider;
        const code = upstream?.code;
        throw new Error([
          'OpenRouter stream error',
          provider ? `upstream provider ${provider}` : '',
          code ? `code ${code}` : '',
          upstream?.message || 'Gemma generation failed.',
        ].filter(Boolean).join(' — '));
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
        buffer += decoder.decode(value, { stream: true }).replace(/\\r\\n/g, '\\n');
        let boundary = buffer.indexOf('\\n\\n');
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const text = parseBlock(block);
          if (text) {
            yieldedText = true;
            yield text;
          }
          boundary = buffer.indexOf('\\n\\n');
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
