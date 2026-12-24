import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { users } from '@/db/schema';
import { OIDC_COOKIE, OIDC_COOKIE_PATH, oidcConfig, parseAttempt, personFromCode, type OidcPerson } from '@/lib/auth/oidc';
import type { SsoProblem } from '@/lib/auth/oidc-messages';
import { createSession } from '@/lib/auth/session';
import { createUserFromSso, markSsoUsed } from '@/lib/data/users';

export const dynamic = 'force-dynamic';

/** The provider sends people back here; signs in the account with
 * their email, creating it first for people in the sign-up group. */
export async function GET(req: Request) {
  const cfg = oidcConfig();
  if (!cfg) return NextResponse.json({ error: 'Single sign-on is not set up.' }, { status: 404 });

  const attempt = parseAttempt(cookies().get(OIDC_COOKIE)?.value);
  // One use only, whatever happens next.
  cookies().set(OIDC_COOKIE, '', { path: OIDC_COOKIE_PATH, maxAge: 0 });
  const back = (problem: SsoProblem) => NextResponse.redirect(`${cfg.publicUrl}/login?sso=${problem}`);

  const params = new URL(req.url).searchParams;
  const code = params.get('code');
  if (!attempt || !code || params.get('state') !== attempt.state) return back('failed');

  let person: OidcPerson;
  try {
    person = await personFromCode(cfg, attempt, code);
  } catch (e) {
    console.error('[sso] sign-in failed:', e instanceof Error ? e.message : e);
    return back('failed');
  }

  const find = async () => (await db.select().from(users).where(eq(users.email, person.email)).limit(1))[0];
  let user = await find();
  if (!user && cfg.signupGroup && person.groups.includes(cfg.signupGroup)) {
    await createUserFromSso(person, cfg.name);
    user = await find();
  }
  if (!user) return back('unknown');
  if (!user.active) return back('deactivated');
  if (user.accessExpiresAt != null && user.accessExpiresAt <= Date.now()) return back('ended');

  await markSsoUsed(user.id);
  await createSession(user.id);
  return NextResponse.redirect(`${cfg.publicUrl}${attempt.next}`);
}
