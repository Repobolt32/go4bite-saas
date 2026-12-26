import { NextResponse, type NextRequest } from 'next/server';
import { normalizeMetricPayload } from '@/lib/metrics';

const MAX_METRIC_BODY_CHARS = 1024;

function reject(): NextResponse {
  return NextResponse.json(
    { success: false, error: 'Invalid metric payload' },
    { status: 400 },
  );
}

export async function POST(req: NextRequest) {
  let raw: unknown;
  try {
    const body = await req.text();
    if (body.length === 0 || body.length > MAX_METRIC_BODY_CHARS) return reject();
    raw = JSON.parse(body);
  } catch {
    return reject();
  }

  const payload = normalizeMetricPayload(raw);
  if (!payload) return reject();

  console.log(`[metric] ${JSON.stringify(payload)}`);
  return new NextResponse(null, { status: 204 });
}
