import { NextRequest, NextResponse } from 'next/server';
import { createOpenAIResponse, extractOpenAIOutputText, hasOpenAIApiKey, OPENAI_SOL_MODEL } from '@/lib/openai';

export const maxDuration = 45;

type TickAnchor = { id: string; y: number };

function parseDataUrl(value: unknown): { mimeType: string; data: string } | null {
  if (typeof value !== 'string' || value.length > 12_000_000) return null;
  const match = value.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
  return match ? { mimeType: match[1], data: match[2] } : null;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function robustLine(points: Array<{ price: number; y: number }>) {
  const slopes: number[] = [];
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const deltaPrice = points[j].price - points[i].price;
      if (Math.abs(deltaPrice) > 1e-9) slopes.push((points[j].y - points[i].y) / deltaPrice);
    }
  }
  const slope = median(slopes);
  const intercept = median(points.map((point) => point.y - slope * point.price));
  const residuals = points.map((point) => Math.abs(point.y - (intercept + slope * point.price)));
  const residualMedian = median(residuals);
  const threshold = Math.max(7, residualMedian * 3.5);
  const inliers = points.filter((point) => Math.abs(point.y - (intercept + slope * point.price)) <= threshold);
  if (inliers.length < 3) throw new Error('The recognized price labels do not agree on one chart scale.');
  const refinedSlopes: number[] = [];
  for (let i = 0; i < inliers.length; i += 1) {
    for (let j = i + 1; j < inliers.length; j += 1) {
      const deltaPrice = inliers[j].price - inliers[i].price;
      if (Math.abs(deltaPrice) > 1e-9) refinedSlopes.push((inliers[j].y - inliers[i].y) / deltaPrice);
    }
  }
  const refinedSlope = median(refinedSlopes);
  const refinedIntercept = median(inliers.map((point) => point.y - refinedSlope * point.price));
  return { slope: refinedSlope, intercept: refinedIntercept, inliers };
}

export async function POST(request: NextRequest) {
  if (!hasOpenAIApiKey()) {
    return NextResponse.json({ error: 'OpenAI vision is not configured on the server.' }, { status: 503 });
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid calibration request.' }, { status: 400 });
  }

  const original = parseDataUrl(body.imageDataUrl);
  const ruler = parseDataUrl(body.rulerGridDataUrl);
  const zoom = parseDataUrl(body.rightEdgeZoomDataUrl);
  const rawTicks = Array.isArray(body.detectedAxisTicks) ? body.detectedAxisTicks : [];
  const ticks: TickAnchor[] = rawTicks
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({ id: String(item.id || ''), y: Number(item.y) }))
    .filter((item) => /^T\d+$/.test(item.id) && Number.isFinite(item.y) && item.y >= 0 && item.y <= 1000);
  if (!original || !ruler || !zoom || ticks.length < 3) {
    return NextResponse.json({ error: 'The chart must show at least three detectable right-axis tick positions.' }, { status: 400 });
  }

  const tickDirectory = ticks.map((tick) => `${tick.id}@Y=${tick.y}`).join(', ');
  const instructions = `You are reading printed numeric price labels from a trading chart. You are NOT estimating pixel coordinates. Image 1 is the original screenshot. Image 2 is the chart with a coordinate ruler. Image 3 is a magnified right-edge crop where blue [T#] pointers identify exact rows of printed price-axis labels. Match each T identifier to the numeric price printed on that same horizontal row. Return only identifiers you can read clearly. Ignore the live-price colored badge unless it is a normal scale tick. Never invent, interpolate, or guess missing labels. Prices must be numeric strings without commas or currency symbols.`;
  const input = [
    { role: 'user', content: [
      { type: 'input_image', image_url: `data:${original.mimeType};base64,${original.data}`, detail: 'high' },
      { type: 'input_image', image_url: `data:${ruler.mimeType};base64,${ruler.data}`, detail: 'high' },
      { type: 'input_image', image_url: `data:${zoom.mimeType};base64,${zoom.data}`, detail: 'high' },
      { type: 'input_text', text: `Known optical tick positions (normalized Y from top, 0..1000): ${tickDirectory}. Read the corresponding printed price for each T# from Image 3. Output JSON: {"ticks":[{"id":"T1","price":"1234.56"}]}. Include at least three confident labels if possible.` },
    ] },
  ];

  try {
    const response = await createOpenAIResponse({
      model: OPENAI_SOL_MODEL,
      instructions,
      input,
      responseFormat: 'json_object',
      reasoningEffort: 'low',
      maxOutputTokens: 1200,
      gptTimeoutMs: 35000,
      signal: request.signal,
    });
    const raw = extractOpenAIOutputText(response);
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('Vision model returned no usable tick readings.');
    const parsed = JSON.parse(raw.slice(start, end + 1)) as { ticks?: Array<{ id?: string; price?: string | number }> };
    const yById = new Map(ticks.map((tick) => [tick.id, tick.y]));
    const seen = new Set<string>();
    const points = (Array.isArray(parsed.ticks) ? parsed.ticks : [])
      .filter((tick) => tick && typeof tick.id === 'string' && yById.has(tick.id) && !seen.has(tick.id))
      .map((tick) => {
        seen.add(tick.id!);
        const priceText = String(tick.price ?? '').replace(/,/g, '').trim();
        const price = Number(priceText);
        return { price, y: yById.get(tick.id!)! };
      })
      .filter((point) => Number.isFinite(point.price) && point.price > 0);
    if (points.length < 3) throw new Error('The model could not confidently read at least three printed price labels. Try a sharper screenshot with the full right axis visible.');
    points.sort((a, b) => a.y - b.y);
    for (let i = 1; i < points.length; i += 1) {
      if (points[i].y <= points[i - 1].y || points[i].price >= points[i - 1].price) {
        throw new Error('The recognized price labels are not in a consistent top-to-bottom order.');
      }
    }
    const fit = robustLine(points);
    const topY = Math.min(...fit.inliers.map((point) => point.y));
    const bottomY = Math.max(...fit.inliers.map((point) => point.y));
    if (!(fit.slope < 0) || bottomY - topY < 180) {
      throw new Error('The detected price labels do not span enough of the chart to calibrate reliably.');
    }
    const upperPrice = (topY - fit.intercept) / fit.slope;
    const lowerPrice = (bottomY - fit.intercept) / fit.slope;
    if (!Number.isFinite(upperPrice) || !Number.isFinite(lowerPrice) || upperPrice <= lowerPrice) {
      throw new Error('The calculated price scale failed validation.');
    }
    return NextResponse.json({
      calibration: { upperPrice, upperY: topY, lowerPrice, lowerY: bottomY },
      matchedTickCount: fit.inliers.length,
      detectedTickCount: ticks.length,
    });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : 'Axis calibration failed.',
    }, { status: 502 });
  }
}
