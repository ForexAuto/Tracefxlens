type NvidiaRequestOptions = {
  input: unknown;
  model: string;
  instructions?: string;
  signal?: AbortSignal;
  maxOutputTokens?: number;
};

export const NVIDIA_NEMOTRON_SUPER_VL = 'nvidia/nemotron-3.5-super-vl:free';
export const NVIDIA_NEMOTRON_NANO_OMNI = 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning';

export function hasNvidiaApiKey(): boolean {
  const key = (process.env.NVIDIA_API_KEY || '').trim();
  return Boolean(key && key !== 'MY_NVIDIA_API_KEY');
}

export function hasOpenRouterApiKey(): boolean {
  const key = (process.env.OPENROUTER_API_KEY || '').trim();
  return Boolean(key && key !== 'MY_OPENROUTER_API_KEY');
}

function getNvidiaApiKey(): string {
  const key = (process.env.NVIDIA_API_KEY || '').trim();
  if (!key || key === 'MY_NVIDIA_API_KEY') throw new Error('NVIDIA_API_KEY is not configured on the server.');
  return key;
}

function getOpenRouterApiKey(): string {
  const key = (process.env.OPENROUTER_API_KEY || '').trim();
  if (!key || key === 'MY_OPENROUTER_API_KEY') throw new Error('OPENROUTER_API_KEY is not configured on the server.');
  return key;
}

function toNvidiaMessages(input: unknown, instructions?: string): Array<Record<string, unknown>> {
  const messages: Array<Record<string, unknown>> = [];
  if (instructions?.trim()) messages.push({ role: 'system', content: instructions });
  if (!Array.isArray(input)) {
    messages.push({ role: 'user', content: String(input ?? '') });
    return messages;
  }
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const role = item.role === 'assistant' ? 'assistant' : item.role === 'system' ? 'system' : 'user';
    const content = item.content;
    if (typeof content === 'string') {
      messages.push({ role, content });
      continue;
    }
    if (!Array.isArray(content)) continue;
    const parts: Array<Record<string, unknown>> = [];
    for (const part of content) {
      if (!part || typeof part !== 'object') continue;
      const p = part as Record<string, unknown>;
      if (typeof p.text === 'string') parts.push({ type: 'text', text: p.text });
      else if (typeof p.image_url === 'string') parts.push({ type: 'image_url', image_url: { url: p.image_url, ...(p.detail ? { detail: p.detail } : {}) } });
    }
    messages.push({ role, content: parts });
  }
  return messages;
}

export async function createNvidiaVisionStream(options: NvidiaRequestOptions): Promise<AsyncIterable<string>> {
  if (!hasNvidiaApiKey()) throw new Error('NVIDIA_API_KEY is not configured on the server.');
  const response = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${getNvidiaApiKey()}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({
      model: options.model,
      reasoning: { enabled: true },
      messages: toNvidiaMessages(options.input, options.instructions),
      stream: true,
      max_tokens: options.maxOutputTokens ?? 12000,
      temperature: 0.2,
      top_p: 0.7,
    }),
    signal: options.signal,
    cache: 'no-store',
  });
  if (!response.ok) {
    let detail = '';
    try { const body = await response.json(); detail = String(body?.detail || body?.message || body?.error?.message || ''); } catch {}
    throw new Error(`NVIDIA API request failed (HTTP ${response.status}). ${detail}`.trim());
  }
  if (!response.body) throw new Error('NVIDIA API returned an empty response stream.');
  return (async function* () {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          let parsed: any;
          try { parsed = JSON.parse(payload); } catch { continue; }
          const delta = parsed?.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta) yield delta;
          else if (Array.isArray(delta)) {
            for (const part of delta) if (typeof part?.text === 'string') yield part.text;
          }
        }
      }
    } finally { reader.releaseLock(); }
  })();
}


function getRetryDelayMs(response: Response, attempt: number): number {
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    const retryAt = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now();
    if (Number.isFinite(retryAt) && retryAt > 0) return Math.min(10000, Math.max(250, retryAt));
  }
  return Math.min(6000, 1000 * 2 ** attempt);
}

function waitBeforeRetry(ms: number, signal?: AbortSignal): Promise<void> {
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
      reject(new Error('OpenRouter request was cancelled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isRetryableOpenRouterStatus(status: number): boolean {
  return [408, 409, 425, 429, 500, 502, 503, 504].includes(status);
}

async function readOpenRouterError(response: Response): Promise<string> {
  let raw = '';
  try {
    raw = await response.text();
  } catch {
    return '';
  }
  if (!raw) return '';
  try {
    const body = JSON.parse(raw);
    const error = body?.error;
    const detail = error?.message || body?.message || body?.detail;
    const code = error?.code || body?.code;
    return [detail, code ? 'code ' + code : ''].filter(Boolean).join(' · ').slice(0, 700);
  } catch {
    return raw.replace(/\s+/g, ' ').slice(0, 500);
  }
}

export async function createOpenRouterNemotronStream(options: NvidiaRequestOptions): Promise<AsyncIterable<string>> {
  if (!hasOpenRouterApiKey()) throw new Error('OPENROUTER_API_KEY is not configured on the server.');

  const requestBody = JSON.stringify({
    model: NVIDIA_NEMOTRON_SUPER_VL,
    messages: toNvidiaMessages(options.input, options.instructions),
    stream: true,
    max_tokens: options.maxOutputTokens ?? 12000,
    temperature: 0.2,
    top_p: 0.7,
    reasoning: { enabled: true },
    // Keep the :free model variant, but ask OpenRouter to rank its eligible free
    // provider endpoints by throughput. This does not opt into :nitro priority tiers.
    provider: { sort: 'throughput', allow_fallbacks: true },
  });

  let response: Response | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (options.signal?.aborted) throw new Error('OpenRouter request was cancelled.');
    try {
      response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + getOpenRouterApiKey(),
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          'HTTP-Referer': 'https://tracefxlens.onrender.com',
          'X-Title': 'TraceFX Lens',
        },
        body: requestBody,
        signal: options.signal,
        cache: 'no-store',
      });
    } catch (error) {
      if (options.signal?.aborted) throw new Error('OpenRouter request was cancelled.');
      if (attempt >= 2) {
        const message = error instanceof Error ? error.message : 'Network connection failed.';
        throw new Error('OpenRouter connection failed after 3 attempts. ' + message);
      }
      await waitBeforeRetry(Math.min(6000, 1000 * 2 ** attempt), options.signal);
      continue;
    }

    if (response.ok) break;

    const status = response.status;
    const detail = await readOpenRouterError(response);
    if (!isRetryableOpenRouterStatus(status) || attempt >= 2) {
      throw new Error(
        'OpenRouter Nemotron request failed (HTTP ' + status + ')' +
        (detail ? ': ' + detail : '.') +
        (attempt > 0 ? ' Tried ' + (attempt + 1) + ' times.' : '')
      );
    }

    await waitBeforeRetry(getRetryDelayMs(response, attempt), options.signal);
  }

  if (!response?.ok) {
    throw new Error('OpenRouter Nemotron request failed after 3 attempts without a successful response.');
  }
  if (!response.body) throw new Error('OpenRouter returned an empty response stream.');

  return (async function* () {
    const reader = response!.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const parseSseLine = (line: string): string[] => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) return [];
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') return [];
      let parsed: any;
      try {
        parsed = JSON.parse(payload);
      } catch {
        return [];
      }
      if (parsed?.error) {
        const detail = parsed.error?.message || 'Provider stream reported an error.';
        throw new Error('OpenRouter stream error: ' + String(detail).slice(0, 500));
      }
      const delta = parsed?.choices?.[0]?.delta?.content;
      if (typeof delta === 'string' && delta) return [delta];
      if (Array.isArray(delta)) {
        return delta.filter((part: any) => typeof part?.text === 'string').map((part: any) => part.text);
      }
      return [];
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        for (const line of lines) {
          for (const text of parseSseLine(line)) yield text;
        }
      }

      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const line of buffer.split(/\r?\n/)) {
          for (const text of parseSseLine(line)) yield text;
        }
      }
    } finally {
      reader.releaseLock();
    }
  })();
}
