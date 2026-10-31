import { NextResponse } from 'next/server';

/**
 * Bundle-version endpoint (OpenBug 7.4).
 *
 * Returns the build ID baked in at deploy time via NEXT_PUBLIC_APP_BUILD_ID.
 * The checkout client compares this against its own bundled ID on submit;
 * a mismatch means the browser runs a stale bundle and the user gets
 * explicit refresh guidance instead of a generic error.
 */
export async function GET() {
  return NextResponse.json({
    buildId: process.env.NEXT_PUBLIC_APP_BUILD_ID ?? 'unversioned',
  });
}
