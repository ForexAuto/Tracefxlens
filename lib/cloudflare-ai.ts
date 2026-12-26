export function hasCloudflareCredentials(): boolean {
  return Boolean(process.env.CLOUDFLARE_ACCOUNT_ID?.trim() && process.env.CLOUDFLARE_API_TOKEN?.trim());
}
type CloudflareContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail: 'high' } };
function toChatContent(parts: Array<Record<string, string>>): CloudflareContentPart[] {
  return parts.map((part) => part.type === 'input_image' && part.image_url
    ? { type: 'image_url', image_url: { url: part.image_url, detail: 'high' } }
    : { type: 'text', text: part.text || '' });
}
export async function createCloudflareVisionStream(options: {
  model: string; instructions: string;
  input: Array<{ role: 'user' | 'assistant'; content: Array<Record<string, string>> }>;
  signal: AbortSignal; maxOutputTokens?: number;
  onStreamDiagnostics?: (diagnostics: { finishReason: string | null; sawDoneMarker: boolean; responseId: string | null; responseModel: string | null; completionTokens: number | null }) => void;
}): Promise<AsyncIterable<string>> {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (!accountId || !apiToken) throw new Error('Cloudflare Workers AI is not configured. Add CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in Render.');
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({
      model: options.model, stream: true, max_tokens: options.maxOutputTokens ?? 12000,
      messages: [
        { role: 'system', content: options.instructions },
        ...options.input.map((message) => ({ role: message.role, content: toChatContent(message.content) })),
      ],
    }),
    signal: options.signal,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`Cloudflare Workers AI request failed (${response.status}): ${detail.slice(0, 1200) || response.statusText}`);
  }
  if (!response.body) throw new Error('Cloudflare Workers AI returned an empty stream.');
  return {
    async *[Symbol.asyncIterator]() {
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finishReason: string | null = null;
      let sawDoneMarker = false;
      let responseId: string | null = null;
      let responseModel: string | null = null;
      let completionTokens: number | null = null;
      const reportDiagnostics = () => options.onStreamDiagnostics?.({ finishReason, sawDoneMarker, responseId, responseModel, completionTokens });
      const processPayload = (payload: string): string[] => {
        if (!payload) return [];
        if (payload === '[DONE]') { sawDoneMarker = true; return []; }
        let parsed: any;
        try { parsed = JSON.parse(payload); } catch { return []; }
        if (parsed?.error) throw new Error(typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error));
        if (typeof parsed.id === 'string') responseId = parsed.id;
        if (typeof parsed.model === 'string') responseModel = parsed.model;
        if (typeof parsed.usage?.completion_tokens === 'number') completionTokens = parsed.usage.completion_tokens;
        const choice = parsed?.choices?.[0];
        if (typeof choice?.finish_reason === 'string') finishReason = choice.finish_reason;
        const piece = choice?.delta?.content ?? choice?.message?.content;
        if (typeof piece === 'string' && piece) return [piece];
        if (Array.isArray(piece)) return piece.flatMap((part: any) => typeof part?.text === 'string' ? [part.text] : []);
        return [];
      };
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() || '';
          for (const frame of frames) for (const line of frame.split(/\r?\n/)) {
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            for (const piece of processPayload(payload)) yield piece;
          }
        }
        // Cloudflare may close the stream without a trailing blank-line delimiter.
        // Process any final complete data event still buffered before returning.
        if (buffer.trim()) {
          for (const line of buffer.split(/\r?\n/)) {
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            for (const piece of processPayload(payload)) yield piece;
          }
        }
      } finally { reportDiagnostics(); reader.releaseLock(); }
    },
  };
}


