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


export async function createOpenRouterNemotronStream(options: NvidiaRequestOptions): Promise<AsyncIterable<string>> {
  if (!hasOpenRouterApiKey()) throw new Error('OPENROUTER_API_KEY is not configured on the server.');
  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${getOpenRouterApiKey()}`, 'Content-Type': 'application/json', Accept: 'text/event-stream', 'HTTP-Referer': 'https://tracefxlens.onrender.com', 'X-Title': 'TraceFX Lens' },
    body: JSON.stringify({
      model: NVIDIA_NEMOTRON_SUPER_VL,
      messages: toNvidiaMessages(options.input, options.instructions),
      stream: true,
      max_tokens: options.maxOutputTokens ?? 12000,
      temperature: 0.2,
      top_p: 0.7,
      reasoning: { enabled: true },
    }),
    signal: options.signal,
    cache: 'no-store',
  });
  if (!response.ok) {
    let detail = '';
    try { const body = await response.json(); detail = String(body?.error?.message || body?.message || ''); } catch {}
    throw new Error(`OpenRouter Nemotron request failed (HTTP ${response.status}). ${detail}`.trim());
  }
  if (!response.body) throw new Error('OpenRouter returned an empty response stream.');
  return (async function* () {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\\r?\\n/);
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
          else if (Array.isArray(delta)) for (const part of delta) if (typeof part?.text === 'string') yield part.text;
        }
      }
    } finally { reader.releaseLock(); }
  })();
}
