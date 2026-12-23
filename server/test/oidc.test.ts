import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeUser, useTestDb } from './db';

const jar = new Map<string, string>();
vi.mock('next/headers', () => ({
  headers: () => new Headers(),
  cookies: () => ({
    get: (n: string) => (jar.get(n) ? { value: jar.get(n)! } : undefined),
    set: (n: string, v: string) => void jar.set(n, v),
    delete: (n: string) => void jar.delete(n),
  }),
}));

import { GET as start } from '@/app/api/auth/oidc/start/route';
import { GET as callback } from '@/app/api/auth/oidc/callback/route';
import { OIDC_COOKIE, oidcConfig, safeNext, verifyIdToken } from '@/lib/auth/oidc';
import { hashToken } from '@/lib/auth/tokens';

const ISSUER = 'https://auth.test/application/o/farm/';
const FARM = 'https://farm.test';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1' };

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
function token(claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'RS256', kid: 'k1' }) {
  const body = `${b64(header)}.${b64({ iss: ISSUER, aud: 'farm', exp: Date.now() / 1000 + 300, ...claims })}`;
  return `${body}.${sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`;
}

let db: Awaited<ReturnType<typeof useTestDb>>['db'];
let schema: Awaited<ReturnType<typeof useTestDb>>['schema'];
beforeAll(async () => ({ db, schema } = await useTestDb()));

/** What the fake provider will vouch for, and what the app sent it. */
let idClaims: Record<string, unknown> = {};
let tokenRequest: URLSearchParams | null = null;

beforeEach(() => {
  jar.clear();
  tokenRequest = null;
  vi.stubEnv('OIDC_ISSUER', ISSUER);
  vi.stubEnv('OIDC_CLIENT_ID', 'farm');
  vi.stubEnv('OIDC_CLIENT_SECRET', 's3cret');
  vi.stubEnv('PUBLIC_URL', `${FARM}/`);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === `${ISSUER}.well-known/openid-configuration`)
      return Response.json({ issuer: ISSUER, authorization_endpoint: 'https://auth.test/authorize', token_endpoint: 'https://auth.test/token', jwks_uri: 'https://auth.test/jwks' });
    if (url === 'https://auth.test/jwks') return Response.json({ keys: [jwk] });
    if (url === 'https://auth.test/token') {
      tokenRequest = init!.body as URLSearchParams;
      return Response.json({ id_token: token(idClaims) });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Goes out to the provider and comes back as `email`. */
async function signIn(email: string, opts: { next?: string; state?: string; nonce?: string } = {}) {
  const out = await start(new Request(`${FARM}/api/auth/oidc/start?next=${encodeURIComponent(opts.next ?? '/')}`));
  const sent = new URL(out.headers.get('location')!);
  jar.set(OIDC_COOKIE, out.cookies.get(OIDC_COOKIE)!.value);
  idClaims = { email, nonce: opts.nonce ?? sent.searchParams.get('nonce') };
  const res = await callback(new Request(`${FARM}/api/auth/oidc/callback?code=abc&state=${opts.state ?? sent.searchParams.get('state')}`));
  return { sent, location: res.headers.get('location') };
}

describe('single sign-on', () => {
  it('is off until every setting is there', async () => {
    vi.stubEnv('OIDC_CLIENT_SECRET', '');
    expect(oidcConfig()).toBeNull();
    expect((await start(new Request(`${FARM}/api/auth/oidc/start`))).status).toBe(404);
    expect((await callback(new Request(`${FARM}/api/auth/oidc/callback`))).status).toBe(404);
  });

  it('signs in the account with that email, whatever its case, and returns to the page asked for', async () => {
    const u = await makeUser('worker');
    const { sent, location } = await signIn(u.email.toUpperCase(), { next: '/chores?x=1' });
    expect(location).toBe(`${FARM}/chores?x=1`);
    const rows = await db.select().from(schema.sessions).where(eq(schema.sessions.id, hashToken(jar.get('fpt_session')!)));
    expect(rows[0]?.userId).toBe(u.id);

    expect(sent.searchParams.get('redirect_uri')).toBe(`${FARM}/api/auth/oidc/callback`);
    expect(tokenRequest!.get('redirect_uri')).toBe(`${FARM}/api/auth/oidc/callback`);
    // The code can only be redeemed by whoever started this sign-in (PKCE).
    expect(createHash('sha256').update(tokenRequest!.get('code_verifier')!).digest('base64url')).toBe(sent.searchParams.get('code_challenge'));
  });

  it('never creates an account', async () => {
    const before = (await db.select().from(schema.users)).length;
    expect((await signIn('stranger@test.local')).location).toBe(`${FARM}/login?sso=unknown`);
    expect((await db.select().from(schema.users)).length).toBe(before);
    expect(jar.get('fpt_session')).toBeUndefined();
  });

  it('refuses deactivated people and people whose access has ended', async () => {
    const off = await makeUser('worker');
    await db.update(schema.users).set({ active: false }).where(eq(schema.users.id, off.id));
    expect((await signIn(off.email)).location).toBe(`${FARM}/login?sso=deactivated`);
    const ended = await makeUser('guest');
    await db.update(schema.users).set({ accessExpiresAt: Date.now() - 1 }).where(eq(schema.users.id, ended.id));
    expect((await signIn(ended.email)).location).toBe(`${FARM}/login?sso=ended`);
    expect(jar.get('fpt_session')).toBeUndefined();
  });

  it('refuses a reply that does not belong to this browser’s sign-in, and a second use', async () => {
    const u = await makeUser('worker');
    expect((await signIn(u.email, { state: 'other' })).location).toBe(`${FARM}/login?sso=failed`);
    expect((await signIn(u.email, { nonce: 'other' })).location).toBe(`${FARM}/login?sso=failed`);
    const { sent } = await signIn(u.email);
    const again = await callback(new Request(`${FARM}/api/auth/oidc/callback?code=abc&state=${sent.searchParams.get('state')}`));
    expect(again.headers.get('location')).toBe(`${FARM}/login?sso=failed`);
  });

  it('falls back to the login page when the provider is down', async () => {
    vi.stubGlobal('fetch', async () => { throw new Error('down'); });
    const res = await start(new Request(`${FARM}/api/auth/oidc/start`));
    expect(res.headers.get('location')).toBe(`${FARM}/login?sso=unavailable`);
  });
});

describe('ID token checks', () => {
  const want = { issuer: ISSUER, clientId: 'farm', nonce: 'n' };
  const good = { email: 'a@test.local', nonce: 'n' };
  const check = (t: string) => () => verifyIdToken(t, [jwk], want);

  it('accepts a good token', () => expect(check(token(good))()).toBe('a@test.local'));
  it('rejects a changed body', () => {
    const [h, , sig] = token(good).split('.');
    expect(check(`${h}.${b64({ ...good, iss: ISSUER, aud: 'farm', exp: 9e9, email: 'admin@test.local' })}.${sig}`)).toThrow(/signature/);
  });
  it('rejects unsigned and unknown-key tokens', () => {
    expect(check(token(good, { alg: 'none', kid: 'k1' }))).toThrow(/RS256/);
    expect(check(token(good, { alg: 'HS256', kid: 'k1' }))).toThrow(/RS256/);
    expect(check(token(good, { alg: 'RS256', kid: 'k2' }))).toThrow(/unknown key/);
  });
  it('rejects the wrong issuer, app, or an old token', () => {
    expect(check(token({ ...good, iss: 'https://evil.test/' }))).toThrow(/issuer/);
    expect(check(token({ ...good, aud: 'immich' }))).toThrow(/another app/);
    expect(check(token({ ...good, aud: ['farm', 'x'] }))).toThrow(/another app/);
    expect(check(token({ ...good, exp: Date.now() / 1000 - 120 }))).toThrow(/expired/);
  });
  it('rejects a token without an email', () => expect(check(token({ nonce: 'n' }))).toThrow(/email/));
});

describe('where sign-in may return to', () => {
  it('stays inside the app', () => {
    expect(safeNext('/chores?a=1')).toBe('/chores?a=1');
    for (const bad of ['https://evil.test', '//evil.test', '/\\evil.test', '/\t/evil.test', 'chores', '', null]) expect(safeNext(bad), String(bad)).toBe('/');
  });
});
