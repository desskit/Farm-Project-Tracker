import { NextResponse } from 'next/server';
import { OIDC_COOKIE, OIDC_COOKIE_MAX_AGE_SEC, OIDC_COOKIE_PATH, authorizeUrl, newAttempt, oidcConfig } from '@/lib/auth/oidc';

export const dynamic = 'force-dynamic';

/** Sends the browser to the single sign-on provider. */
export async function GET(req: Request) {
  const cfg = oidcConfig();
  if (!cfg) return NextResponse.json({ error: 'Single sign-on is not set up.' }, { status: 404 });

  const attempt = newAttempt(new URL(req.url).searchParams.get('next'));
  let target: string;
  try {
    target = await authorizeUrl(cfg, attempt);
  } catch (e) {
    console.error('[sso] could not start sign-in:', e instanceof Error ? e.message : e);
    return NextResponse.redirect(`${cfg.publicUrl}/login?sso=unavailable`);
  }

  const res = NextResponse.redirect(target);
  res.cookies.set(OIDC_COOKIE, JSON.stringify(attempt), {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    // Lax, not strict: the provider's redirect back is a cross-site navigation.
    sameSite: 'lax',
    path: OIDC_COOKIE_PATH,
    maxAge: OIDC_COOKIE_MAX_AGE_SEC,
  });
  return res;
}
