import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireUser } from '@/lib/auth/session';
import { markRead } from '@/lib/data/notifications';
import { errorResponse } from '@/lib/api/errors';

const schema = z.object({ id: z.string().min(1) }); // a notification's id, or "all"

/** Marks your own notifications read. */
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Which notification?' }, { status: 400 });
    await markRead(user.id, parsed.data.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
