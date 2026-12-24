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
import { createUserFromSso, listUsers } from '@/lib/data/users';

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
async function signIn(email: string, opts: { next?: string; state?: string; nonce?: string; claims?: Record<string, unknown> } = {}) {
  const out = await start(new Request(`${FARM}/api/auth/oidc/start?next=${encodeURIComponent(opts.next ?? '/')}`));
  const sent = new URL(out.headers.get('location')!);
  jar.set(OIDC_COOKIE, out.cookies.get(OIDC_COOKIE)!.value);
  idClaims = { ...opts.claims, email, nonce: opts.nonce ?? sent.searchParams.get('nonce') };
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

  it('creates no account unless a sign-up group is set', async () => {
    const before = (await db.select().from(schema.users)).length;
    expect((await signIn('stranger@test.local', { claims: { groups: ['Farm Tracker users', ''] } })).location).toBe(`${FARM}/login?sso=unknown`);
    expect((await db.select().from(schema.users)).length).toBe(before);
    expect(jar.get('fpt_session')).toBeUndefined();
  });

  describe('with a sign-up group', () => {
    const GROUP = 'Farm Tracker users';
    const byEmail = (email: string) => db.select().from(schema.users).where(eq(schema.users.email, email));
    beforeEach(() => vi.stubEnv('OIDC_SIGNUP_GROUP', GROUP));

    it('gives someone in it a Crew account once, and signs them in', async () => {
      const claims = { name: 'New Hand', groups: ['Jellyfin users', GROUP] };
      expect((await signIn('New@test.local', { next: '/chores', claims })).location).toBe(`${FARM}/chores`);
      const [u] = await byEmail('new@test.local');
      expect(u).toMatchObject({ name: 'New Hand', role: 'worker', active: true, passwordHash: null });
      const [session] = await db.select().from(schema.sessions).where(eq(schema.sessions.id, hashToken(jar.get('fpt_session')!)));
      expect(session.userId).toBe(u.id);
      expect((await db.select().from(schema.notificationPrefs).where(eq(schema.notificationPrefs.userId, u.id))).length).toBe(1);
      const [log] = await db.select().from(schema.activity).where(eq(schema.activity.userId, u.id));
      expect(log).toMatchObject({ audience: 'people.manage', href: '/people' });
      // They have no password, but they aren't waiting on an invite either.
      expect((await listUsers()).find((p) => p.id === u.id)?.pending).toBe(false);

      await signIn('new@test.local', { claims });
      expect((await byEmail('new@test.local')).length).toBe(1);
    });

    it('refuses anyone the provider does not put in it', async () => {
      const bad = [undefined, [], ['farm tracker users'], ['Farm Tracker users 2'], GROUP, { 0: GROUP }, [[GROUP]]];
      for (const groups of bad) {
        const { location } = await signIn('outsider@test.local', { claims: { groups } });
        expect(location, JSON.stringify(groups)).toBe(`${FARM}/login?sso=unknown`);
      }
      expect(await byEmail('outsider@test.local')).toEqual([]);
      expect(jar.get('fpt_session')).toBeUndefined();
    });

    it('keeps existing people as they are, and deactivated people out', async () => {
      const claims = { name: 'Other Name', groups: [GROUP] };
      const boss = await makeUser('manager');
      expect((await signIn(boss.email, { claims })).location).toBe(`${FARM}/`);
      expect((await byEmail(boss.email))[0]).toMatchObject({ id: boss.id, name: boss.name, role: 'manager' });

      jar.clear();
      const off = await makeUser('worker');
      await db.update(schema.users).set({ active: false }).where(eq(schema.users.id, off.id));
      expect((await signIn(off.email, { claims })).location).toBe(`${FARM}/login?sso=deactivated`);
      expect((await byEmail(off.email))[0].active).toBe(false);
      expect(jar.get('fpt_session')).toBeUndefined();
    });

    it('makes one account when two sign-ins arrive together', async () => {
      await Promise.all([1, 2].map(() => createUserFromSso({ email: 'twice@test.local', name: null }, 'Authentik')));
      expect((await byEmail('twice@test.local')).map((u) => u.name)).toEqual(['twice']);
    });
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

  it('accepts a good token', () => expect(check(token(good))()).toEqual({ email: 'a@test.local', name: null, groups: [] }));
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
