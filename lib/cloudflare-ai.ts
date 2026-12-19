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

  const safeJson = (value: unknown, max = 5000) => {
    try { return JSON.stringify(value).slice(0, max); } catch { return String(value).slice(0, max); }
  };
  const responseHeaders = (headers: Headers) => ({
    contentType: headers.get('content-type'),
    cfRay: headers.get('cf-ray'),
    server: headers.get('server'),
    date: headers.get('date'),
  });

  // Verify account visibility first, but retain diagnostics for every failure mode.
  const catalogueUrl = new URL(\`https://api.cloudflare.com/client/v4/accounts/\${accountId}/ai/models/search\`);
  catalogueUrl.searchParams.set('search', 'moondream');
  catalogueUrl.searchParams.set('per_page', '100');
  let catalogueResponse: Response;
  try {
    catalogueResponse = await fetch(catalogueUrl, {
      method: 'GET',
      headers: { Authorization: \`Bearer \${apiToken}\`, Accept: 'application/json' },
      signal: options.signal,
    });
  } catch (error) {
    console.error('[TraceFX Moondream] Catalogue request transport failure', {
      name: error instanceof Error ? error.name : typeof error,
      message: error instanceof Error ? error.message : String(error),
    });
    throw new Error(\`Moondream catalogue request could not reach Cloudflare: \${error instanceof Error ? error.message : String(error)}\`);
  }
  const catalogueText = await catalogueResponse.text().catch((error) =>
    \`[catalogue body read failed: \${error instanceof Error ? error.message : String(error)}]\`
  );
  console.info('[TraceFX Moondream] Catalogue response', {
    httpStatus: catalogueResponse.status,
    ok: catalogueResponse.ok,
    headers: responseHeaders(catalogueResponse.headers),
    bodyPreview: catalogueText.slice(0, 5000),
  });
  if (!catalogueResponse.ok) {
    throw new Error(\`Cloudflare model catalogue HTTP \${catalogueResponse.status}; headers=\${safeJson(responseHeaders(catalogueResponse.headers))}; body=\${catalogueText.slice(0, 3000) || catalogueResponse.statusText}\`);
  }
  let catalogue: any;
  try { catalogue = JSON.parse(catalogueText); } catch {
    throw new Error(\`Cloudflare model catalogue returned non-JSON content (HTTP \${catalogueResponse.status}): \${catalogueText.slice(0, 3000)}\`);
  }
  if (catalogue?.success === false || (Array.isArray(catalogue?.errors) && catalogue.errors.length)) {
    throw new Error(\`Cloudflare model catalogue rejected the request: \${safeJson({ errors: catalogue.errors, messages: catalogue.messages, result: catalogue.result }, 3000)}\`);
  }
  const models = Array.isArray(catalogue?.result) ? catalogue.result : [];
  const selected = models.find((entry: any) =>
    typeof entry?.model_id === 'string' && entry.model_id.toLowerCase() === options.model.toLowerCase()
  );
  if (!selected) {
    const matches = models.filter((entry: any) => typeof entry?.model_id === 'string')
      .map((entry: any) => entry.model_id).slice(0, 50);
    console.error('[TraceFX Moondream] Requested model missing from account catalogue', {
      requestedModel: options.model,
      returnedModelCount: models.length,
      returnedModelIds: matches,
      resultInfo: safeJson(catalogue?.result_info, 2000),
    });
    throw new Error(\`Cloudflare account catalogue does not contain requested model "\${options.model}". Returned \${models.length} model(s): \${matches.join(', ') || 'none'}.\`);
  }

  const resolvedModel = selected.model_id as string;
  console.info('[TraceFX Moondream] Account catalogue confirmed model', {
    requestedModel: options.model,
    resolvedModel,
    returnedModelCount: models.length,
    selectedModelMetadata: safeJson(selected, 3000),
  });

  const parts = options.input.flatMap((message) => message.content);
  const image = parts.find((part) => part.type === 'input_image' && part.image_url)?.image_url;
  const question = parts.filter((part) => part.type === 'input_text' || part.type === 'text')
    .map((part) => part.text || '').join('\n\n');
  if (!image) throw new Error('Moondream requires a chart image.');

  const endpoint = \`https://api.cloudflare.com/client/v4/accounts/\${accountId}/ai/run\`;
  const requestBody = {
    model: resolvedModel,
    input: {
      task: 'query',
      image,
      question: \`\${options.instructions}\n\n\${question}\n\nReturn the complete analysis in the exact staged JSON format requested. Do not omit the final signal JSON object.\`,
      reasoning: true,
      temperature: 0.2,
      max_tokens: Math.min(options.maxOutputTokens ?? 12000, 28672),
      stream: true,
    },
  };
  console.info('[TraceFX Moondream] Starting inference request', {
    endpoint: '/client/v4/accounts/{account_id}/ai/run',
    method: 'POST',
    model: resolvedModel,
    task: requestBody.input.task,
    stream: requestBody.input.stream,
    imageProvided: Boolean(image),
    imageKind: image.startsWith('data:') ? 'data-uri' : /^https:\/\//i.test(image) ? 'https-url' : 'other',
    imageLength: image.length,
    questionLength: requestBody.input.question.length,
    maxTokens: requestBody.input.max_tokens,
  });

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: \`Bearer \${apiToken}\`, 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json, text/plain, */*' },
      body: JSON.stringify(requestBody),
      signal: options.signal,
    });
  } catch (error) {
    console.error('[TraceFX Moondream] Inference transport failure', {
      name: error instanceof Error ? error.name : typeof error,
      message: error instanceof Error ? error.message : String(error),
      endpoint: '/client/v4/accounts/{account_id}/ai/run',
      model: resolvedModel,
    });
    throw new Error(\`Cloudflare Moondream network request failed: \${error instanceof Error ? error.message : String(error)}\`);
  }

  const headers = responseHeaders(response.headers);
  console.info('[TraceFX Moondream] Inference HTTP response', {
    httpStatus: response.status,
    ok: response.ok,
    headers,
    model: resolvedModel,
  });
  if (!response.ok) {
    const detail = await response.text().catch((error) =>
      \`[response body read failed: \${error instanceof Error ? error.message : String(error)}]\`
    );
    console.error('[TraceFX Moondream] Inference HTTP rejection', {
      httpStatus: response.status,
      headers,
      body: detail.slice(0, 12000),
      model: resolvedModel,
    });
    throw new Error(\`Cloudflare Moondream HTTP \${response.status}; headers=\${safeJson(headers)}; body=\${detail.slice(0, 6000) || response.statusText}\`);
  }
  if (!response.body) {
    throw new Error(\`Cloudflare Moondream returned HTTP \${response.status} without a response body; headers=\${safeJson(headers)}\`);
  }

  return {
    async *[Symbol.asyncIterator]() {
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let rawPreview = '';
      let rawBytes = 0;
      let frameCount = 0;
      let parsedCount = 0;
      let emittedChars = 0;
      let lastFramePreview = '';
      let streamError: string | null = null;
      const appendRaw = (value: string) => {
        rawBytes += new TextEncoder().encode(value).length;
        if (rawPreview.length < 12000) rawPreview += value.slice(0, 12000 - rawPreview.length);
      };
      const describeProviderError = (parsed: any): string | null => {
        const candidates = [
          parsed?.error,
          parsed?.errors,
          parsed?.messages,
          parsed?.result?.error,
          parsed?.result?.errors,
          parsed?.result?.messages,
          parsed?.result?.response?.error,
          parsed?.response?.error,
        ].filter((value) => value !== undefined && value !== null && value !== '' &&
          !(Array.isArray(value) && value.length === 0));
        if (parsed?.success === false && candidates.length === 0) candidates.push(parsed);
        return candidates.length ? safeJson(candidates, 5000) : null;
      };
      const parsePayload = (payload: string): string[] => {
        const trimmed = payload.trim();
        if (!trimmed || trimmed === '[DONE]') return [];
        let parsed: any;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          // Plain text error responses were previously discarded by the SSE-only parser.
          if (/invalid model id|model.*not found|unauthorized|forbidden|error|failed/i.test(trimmed)) {
            streamError = trimmed.slice(0, 5000);
            throw new Error(\`Cloudflare returned plain-text inference error: \${streamError}\`);
          }
          return trimmed ? [trimmed] : [];
        }
        parsedCount += 1;
        const providerError = describeProviderError(parsed);
        if (providerError) {
          streamError = providerError;
          console.error('[TraceFX Moondream] Provider error event', {
            model: resolvedModel,
            httpStatus: response.status,
            headers,
            parsedEvent: safeJson(parsed, 10000),
            extractedError: providerError,
          });
          throw new Error(\`Cloudflare rejected Moondream inference: \${providerError}\`);
        }
        const chunk = parsed?.chunk ?? parsed?.result?.chunk ??
          parsed?.response ?? parsed?.result?.response ??
          parsed?.answer ?? parsed?.result?.answer ??
          parsed?.output?.text ?? parsed?.result?.output?.text;
        if (typeof chunk === 'string' && chunk) {
          emittedChars += chunk.length;
          return [chunk];
        }
        if (Array.isArray(chunk)) {
          const text = chunk.map((item: any) => typeof item === 'string' ? item : item?.text || '').join('');
          if (text) { emittedChars += text.length; return [text]; }
        }
        // Preserve unknown structured events for diagnosis rather than silently dropping them.
        console.warn('[TraceFX Moondream] Unrecognised JSON stream event', {
          model: resolvedModel,
          event: safeJson(parsed, 5000),
        });
        return [];
      };
      const parseFrame = (frame: string): string[] => {
        frameCount += 1;
        lastFramePreview = frame.slice(0, 5000);
        const dataLines = frame.split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim());
        if (dataLines.length) return dataLines.flatMap(parsePayload);
        const trimmed = frame.trim();
        if (!trimmed || trimmed.startsWith(':')) return [];
        // Some gateways return JSON/plain text without SSE data: framing.
        return parsePayload(trimmed);
      };
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          const decoded = decoder.decode(value, { stream: true });
          appendRaw(decoded);
          buffer += decoded;
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() || '';
          for (const frame of frames) {
            for (const piece of parseFrame(frame)) yield piece;
          }
        }
        const tail = decoder.decode();
        if (tail) { appendRaw(tail); buffer += tail; }
        if (buffer.trim()) {
          for (const piece of parseFrame(buffer)) yield piece;
        }
        if (!emittedChars && !streamError) {
          const raw = rawPreview.trim();
          console.error('[TraceFX Moondream] Stream ended without model output', {
            model: resolvedModel,
            httpStatus: response.status,
            headers,
            rawBytes,
            frameCount,
            parsedCount,
            lastFramePreview,
            rawResponsePreview: rawPreview,
          });
          throw new Error(\`Cloudflare Moondream returned no model output. HTTP \${response.status}; content-type=\${headers.contentType || 'unknown'}; bytes=\${rawBytes}; frames=\${frameCount}; parsed JSON events=\${parsedCount}; response preview=\${raw.slice(0, 6000) || '[empty]'}\`);
        }
      } catch (error) {
        console.error('[TraceFX Moondream] Stream processing failed', {
          model: resolvedModel,
          httpStatus: response.status,
          headers,
          rawBytes,
          frameCount,
          parsedCount,
          emittedChars,
          lastFramePreview,
          rawResponsePreview: rawPreview,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      } finally {
        reader.releaseLock();
      }
    },
  };
}
