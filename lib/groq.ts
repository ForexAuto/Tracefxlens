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
      if (typeof item.content === 'string' && item.content.trim()) {
        content.push({ type: 'text', text: item.content });
      }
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

function retryDelay(response: Response, attempt: number): number {
  const retryAfter = response.headers.get('retry-after');
  const seconds = retryAfter ? Number(retryAfter) : NaN;
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 3000);
  return attempt === 0 ? 700 : 1400;
}

function friendlyGroqError(status: number, message: string): Error {
  const detail = message.replace(/\s+/g, ' ').trim().slice(0, 900);
  if (status === 401 || status === 403) {
    return new Error('GROQ_AUTH_ERROR: Groq rejected the API key. Check GROQ_API_KEY in Render Environment.');
  }
  if (status === 429 && /quota|insufficient_quota|daily limit|billing/i.test(detail)) {
    return new Error('GROQ_QUOTA_EXCEEDED: Your Groq account has reached its available quota. Check Groq Console usage and limits before retrying.');
  }
  if (status === 429) {
    return new Error('GROQ_RATE_LIMIT: Groq is rate-limiting requests. Wait briefly, then retry.');
  }
  if (status === 413 || /20 ?MB|payload too large|image.*too large/i.test(detail)) {
    return new Error('GROQ_IMAGE_TOO_LARGE: One of the chart images exceeds Groq’s 20 MB request limit. Reduce the image size and retry.');
  }
  if (/maximum.*3 images|three images|too many images|images per request/i.test(detail)) {
    return new Error('GROQ_IMAGE_LIMIT: Qwen 3.8 accepts at most three images per request. Remove optional ruler images and retry.');
  }
  if (status === 400) {
    return new Error(`GROQ_BAD_REQUEST: Groq rejected the analysis request. Check the chart image format and request limits. ${detail}`.trim());
  }
  if (status >= 500) {
    return new Error(`GROQ_UPSTREAM_ERROR: Groq is temporarily unavailable (HTTP ${status}). Please retry shortly.`);
  }
  return new Error(`GROQ_API_ERROR: Groq returned HTTP ${status}. ${detail || 'No further details were provided.'}`);
}

export async function createGroqChatCompletionStream(options: {
  input: unknown;
  instructions?: string;
  signal?: AbortSignal;
}): Promise<AsyncIterable<string>> {
  const apiKey = (process.env.GROQ_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GROQ_API_KEY') {
    throw new Error('GROQ_NOT_CONFIGURED: Add GROQ_API_KEY to the Render service environment.');
  }

  const userContent = toGroqContent(options.input);
  const imageCount = userContent.filter((part) => part.type === 'image_url').length;
  if (imageCount > 3) {
    throw new Error(`GROQ_IMAGE_LIMIT: This analysis contains ${imageCount} images, but Qwen 3.8 accepts at most three. Remove optional ruler images and retry.`);
  }

  const messages: Array<Record<string, unknown>> = [];
  if (options.instructions) messages.push({ role: 'system', content: options.instructions });
  messages.push({ role: 'user', content: userContent });
  const requestBody = JSON.stringify({
    model: GROQ_QWEN_MODEL,
    messages,
    temperature: 0.2,
    reasoning_effort: 'none',
    max_completion_tokens: 16384,
    stream: false,
  });
  const requestBytes = new TextEncoder().encode(requestBody).byteLength;
  if (requestBytes > 19 * 1024 * 1024) {
    throw new Error('GROQ_IMAGE_PAYLOAD_TOO_LARGE: Combined chart images exceed the safe 19 MB request size. Use smaller screenshots or remove optional ruler images.');
  }

  // Qwen's non-streaming response avoids partial SSE termination. The route still
  // consumes an AsyncIterable, but receives the complete model response as one chunk.
  let response: Response | null = null;
  let lastNetworkError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: requestBody,
        signal: options.signal,
        cache: 'no-store',
      });
      if (response.ok) break;

      const body = await response.text();
      const rateLimited = response.status === 429 && !/quota|insufficient_quota|daily limit|billing/i.test(body);
      if (attempt === 0 && (rateLimited || [500, 502, 503, 504].includes(response.status))) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, retryDelay(response as Response, attempt));
          if (options.signal) {
            const onAbort = () => {
              clearTimeout(timer);
              reject(new Error('GROQ_REQUEST_ABORTED: Analysis was cancelled.'));
            };
            if (options.signal.aborted) onAbort();
            else options.signal.addEventListener('abort', onAbort, { once: true });
          }
        });
        continue;
      }
      throw friendlyGroqError(response.status, body);
    } catch (error) {
      if (options.signal?.aborted) throw new Error('GROQ_REQUEST_ABORTED: Analysis was cancelled.');
      if (error instanceof Error && error.message.startsWith('GROQ_')) throw error;
      lastNetworkError = error;
      if (attempt === 1) break;
      await new Promise<void>((resolve) => setTimeout(resolve, 700));
    }
  }

  if (!response?.ok) {
    const message = lastNetworkError instanceof Error ? lastNetworkError.message : 'Network request failed.';
    throw new Error(`GROQ_NETWORK_ERROR: Could not complete the request to Groq. ${message}`);
  }

  let payload: {
    choices?: Array<{
      finish_reason?: string | null;
      message?: { content?: string | null; refusal?: string | null };
    }>;
    error?: { message?: string; type?: string; code?: string };
  };
  try {
    payload = await response.json() as typeof payload;
  } catch {
    throw new Error('GROQ_INVALID_RESPONSE: Groq returned an unreadable response. Please retry.');
  }

  if (payload.error) {
    throw new Error(`GROQ_PROVIDER_ERROR: ${payload.error.message || payload.error.code || 'Groq could not complete the analysis.'}`);
  }

  const choice = payload.choices?.[0];
  const finishReason = choice?.finish_reason || 'unknown';
  const content = choice?.message?.content?.trim();
  if (finishReason === 'length') {
    throw new Error('GROQ_OUTPUT_TRUNCATED: Qwen reached its maximum output length before completing the analysis. Retry with a simpler chart or fewer optional image aids.');
  }
  if (choice?.message?.refusal) {
    throw new Error(`GROQ_REFUSAL: Qwen could not process this request. ${choice.message.refusal}`);
  }
  if (!content) {
    throw new Error(`GROQ_EMPTY_RESPONSE: Qwen returned no analysis text (finish reason: ${finishReason}). Please retry.`);
  }

  return (async function* () {
    yield content;
  })();
}
