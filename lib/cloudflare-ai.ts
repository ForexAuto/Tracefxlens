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
  input: Array<{ role: 'user'; content: Array<Record<string, string>> }>;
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


/**
 * Moondream 3.1 uses Workers AI's task-based /ai/run endpoint rather than
 * the OpenAI-compatible chat-completions endpoint used by GM and QW.
 */
export async function createMoondreamVisionStream(options: {
  model: string;
  instructions: string;
  input: Array<{ role: 'user'; content: Array<Record<string, string>> }>;
  signal: AbortSignal;
  maxOutputTokens?: number;
}): Promise<AsyncIterable<string>> {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (!accountId || !apiToken) {
    throw new Error('Cloudflare Workers AI is not configured. Add CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in Render.');
  }

  // Verify the selected model against this account's authenticated Workers AI catalogue.
  // This distinguishes an account/catalogue issue from a malformed inference request.
  const catalogueUrl = new URL(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/models/search`);
  catalogueUrl.searchParams.set('search', 'moondream');
  catalogueUrl.searchParams.set('per_page', '100');
  const catalogueResponse = await fetch(catalogueUrl, {
    method: 'GET',
    headers: { Authorization: `Bearer ${apiToken}`, Accept: 'application/json' },
    signal: options.signal,
  });
  const catalogueText = await catalogueResponse.text().catch(() => '');
  if (!catalogueResponse.ok) {
    throw new Error(`Cloudflare Workers AI model catalogue check failed (${catalogueResponse.status}): ${catalogueText.slice(0, 1000) || catalogueResponse.statusText}`);
  }
  let catalogue: any;
  try { catalogue = JSON.parse(catalogueText); } catch {
    throw new Error('Cloudflare Workers AI model catalogue returned invalid JSON.');
  }
  if (catalogue?.success === false) {
    throw new Error(`Cloudflare Workers AI model catalogue rejected the request: ${JSON.stringify(catalogue.errors || catalogue.messages || []).slice(0, 1000)}`);
  }
  const models = Array.isArray(catalogue?.result) ? catalogue.result : [];
  const selected = models.find((entry: any) =>
    typeof entry?.model_id === 'string' && entry.model_id.toLowerCase() === options.model.toLowerCase()
  );
  if (!selected) {
    const matches = models
      .filter((entry: any) => typeof entry?.model_id === 'string')
      .map((entry: any) => entry.model_id)
      .slice(0, 30);
    throw new Error(
      `Moondream is not available in this Cloudflare account's Workers AI model catalogue. Requested: ${options.model}. Catalogue matches: ${matches.join(', ') || 'none'}. Check the account ID and Workers AI token permissions/availability.`
    );
  }
  const resolvedModel = selected.model_id as string;
  console.info('[TraceFX Moondream] Catalogue match confirmed', {
    requestedModel: options.model,
    resolvedModel,
    catalogueMatches: models.length,
  });

  const parts = options.input.flatMap((message) => message.content);
  const image = parts.find((part) => part.type === 'input_image' && part.image_url)?.image_url;
  const question = parts.filter((part) => part.type === 'input_text' || part.type === 'text')
    .map((part) => part.text || '').join('\n\n');
  if (!image) throw new Error('Moondream requires a chart image.');
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({
      model: resolvedModel,
      input: {
        task: 'query',
        image,
        question: `${options.instructions}\n\n${question}\n\nReturn the complete analysis in the exact staged JSON format requested. Do not omit the final signal JSON object.`,
        reasoning: true,
        temperature: 0.2,
        max_tokens: Math.min(options.maxOutputTokens ?? 12000, 28672),
        stream: true,
      },
    }),
    signal: options.signal,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`Cloudflare Moondream request failed (${response.status}): ${detail.slice(0, 1200) || response.statusText}`);
  }
  if (!response.body) throw new Error('Cloudflare Moondream returned an empty stream.');

  return {
    async *[Symbol.asyncIterator]() {
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const parseFrame = (frame: string): string[] => {
        const data = frame.split(/\r?\n/).filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim()).join('');
        if (!data || data === '[DONE]') return [];
        let parsed: any;
        try { parsed = JSON.parse(data); } catch { return []; }
        if (parsed?.error || parsed?.success === false || (Array.isArray(parsed?.errors) && parsed.errors.length > 0)) {
          const errorDetail = {
            error: parsed?.error ?? null,
            errors: parsed?.errors ?? [],
            messages: parsed?.messages ?? [],
            success: parsed?.success,
            result: parsed?.result && typeof parsed.result === 'object' ? {
              error: parsed.result.error ?? null,
              errors: parsed.result.errors ?? [],
              messages: parsed.result.messages ?? [],
            } : undefined,
          };
          console.error('[TraceFX Moondream] Cloudflare inference rejected request', {
            model: resolvedModel,
            endpoint: 'accounts/{account_id}/ai/run',
            httpStatus: response.status,
            contentType: response.headers.get('content-type'),
            detail: errorDetail,
          });
          throw new Error(`Cloudflare Moondream inference rejected model ${resolvedModel}: ${JSON.stringify(errorDetail).slice(0, 1600)}`);
        }
        const chunk = parsed?.chunk ?? parsed?.result?.chunk ?? parsed?.response ?? parsed?.result?.response ?? parsed?.answer ?? parsed?.result?.answer;
        return typeof chunk === 'string' && chunk ? [chunk] : [];
      };
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() || '';
          for (const frame of frames) for (const piece of parseFrame(frame)) yield piece;
        }
        if (buffer.trim()) for (const piece of parseFrame(buffer)) yield piece;
      } finally {
        reader.releaseLock();
      }
    },
  };
}
