import { NextRequest, NextResponse } from "next/server";
import { resolveRedirect } from "../../lib/resolveRedirect";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

function handle(request: NextRequest): NextResponse {
  const result = resolveRedirect(request.nextUrl.pathname, request.nextUrl.search);
  if (result.status === 404) {
    return new NextResponse("Not found", { status: 404, headers: NO_STORE });
  }
  return new NextResponse(null, {
    status: 302,
    headers: { Location: result.location, ...NO_STORE },
  });
}

export function GET(request: NextRequest): NextResponse {
  return handle(request);
}

export function HEAD(request: NextRequest): NextResponse {
  return handle(request);
}
