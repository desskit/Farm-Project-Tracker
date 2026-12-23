import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/session';
import { errorResponse } from '@/lib/api/errors';
import { serverHealth } from '@/lib/health/server-health';

export const dynamic = 'force-dynamic';

/** Fresh figures for the server health page, which polls while it's open. */
export async function GET() {
  try {
    const admin = await requireAdmin();
    return NextResponse.json(await serverHealth(admin), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}
