import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const endpoint = process.env.SMC_PYTHON_API_URL;
  const token = process.env.SMC_PYTHON_API_TOKEN;
  if (!endpoint || !token) {
    return NextResponse.json({ error: 'Python SMC service is not configured.' }, { status: 503 });
  }
  try {
    const body = await request.json();
    if (!Array.isArray(body?.candles) || body.candles.length < 20 || body.candles.length > 1500) {
      return NextResponse.json({ error: 'At least 20 and at most 1500 detected candles are required.' }, { status: 400 });
    }
    const response = await fetch(endpoint.replace(/\/$/, '') + '/analyze', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(45000),
    });
    const data = await response.json().catch(() => ({}));
    return NextResponse.json(data, { status: response.status });
  } catch {
    return NextResponse.json({ error: 'Python SMC service could not be reached. It may be starting after inactivity; please retry shortly.' }, { status: 502 });
  }
}
