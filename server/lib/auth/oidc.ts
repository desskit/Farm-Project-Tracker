/**
 * Single sign-on with an OpenID Connect provider (e.g. Authentik), beside the
 * normal email and password login. Off unless OIDC_ISSUER, OIDC_CLIENT_ID,
 * OIDC_CLIENT_SECRET and PUBLIC_URL are all set.
 *
 * Authorization code flow with PKCE, state and nonce. People are matched to an
 * existing account by email. Someone without one gets a Crew account only when
 * OIDC_SIGNUP_GROUP is set and the provider says they are in that group;
 * otherwise a farm admin has to invite them. Only use a provider where people
 * can't change their own email address, since the email decides whose account
 * opens.
 */
import 'server-only';
import { createHash, createPublicKey, randomBytes, verify as verifySignature, type JsonWebKey } from 'node:crypto';

const TIMEOUT_MS = 10_000;
/** Allowed clock difference between this server and the provider. */
const SKEW_SEC = 60;

export const OIDC_COOKIE = 'fpt_oidc';
export const OIDC_COOKIE_PATH = '/api/auth/oidc';
export const OIDC_COOKIE_MAX_AGE_SEC = 10 * 60;

export type OidcConfig = {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Button label: "Sign in with <name>". */
  name: string;
  publicUrl: string;
  redirectUri: string;
  /** People in this group get an account on their first sign-in; null = nobody does. */
  signupGroup: string | null;
};

/** Who the provider says signed in. */
export type OidcPerson = { email: string; name: string | null; groups: string[] };

/** What the browser holds between leaving for the provider and coming back. */
export type OidcAttempt = { state: string; nonce: string; verifier: string; next: string };

type Discovery = { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string };

export function oidcConfig(): OidcConfig | null {
  const issuer = process.env.OIDC_ISSUER?.trim();
  const clientId = process.env.OIDC_CLIENT_ID?.trim();
  const clientSecret = process.env.OIDC_CLIENT_SECRET?.trim();
  const publicUrl = process.env.PUBLIC_URL?.trim().replace(/\/+$/, '');
  if (!issuer || !clientId || !clientSecret || !publicUrl) return null;
  return {
    issuer,
    clientId,
    clientSecret,
    name: process.env.OIDC_NAME?.trim() || 'single sign-on',
    publicUrl,
    redirectUri: `${publicUrl}/api/auth/oidc/callback`,
    signupGroup: process.env.OIDC_SIGNUP_GROUP?.trim() || null,
  };
}

/** Only ever send people to a page of this app, never to another site. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith('/')) return '/';
  try {
    const url = new URL(next, 'http://app.invalid');
    return url.origin === 'http://app.invalid' ? `${url.pathname}${url.search}` : '/';
  } catch {
    return '/';
  }
}

export function newAttempt(next: string | null): OidcAttempt {
  const token = () => randomBytes(32).toString('base64url');
  return { state: token(), nonce: token(), verifier: token(), next: safeNext(next) };
}

export function parseAttempt(value: string | undefined): OidcAttempt | null {
  if (!value) return null;
  try {
    const a = JSON.parse(value) as Partial<OidcAttempt>;
    if (!a.state || !a.nonce || !a.verifier) return null;
    return { state: a.state, nonce: a.nonce, verifier: a.verifier, next: safeNext(a.next) };
  } catch {
    return null;
  }
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Sign-on provider answered ${res.status}.`);
  return (await res.json()) as T;
}

async function discover(cfg: OidcConfig): Promise<Discovery> {
  const doc = await getJson<Discovery>(`${cfg.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`);
  if (doc.issuer !== cfg.issuer) throw new Error('Sign-on provider reports a different issuer than OIDC_ISSUER.');
  return doc;
}

export async function authorizeUrl(cfg: OidcConfig, attempt: OidcAttempt): Promise<string> {
  const url = new URL((await discover(cfg)).authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: 'openid email profile',
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  return url.toString();
}

const decode = <T>(part: string): T => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as T;

type Claims = { iss?: string; aud?: string | string[]; azp?: string; exp?: number; nonce?: string; email?: string; name?: unknown; groups?: unknown };

/** Checks the ID token's signature and claims; returns the person it vouches for. */
export function verifyIdToken(
  idToken: string,
  keys: (JsonWebKey & { kid?: string })[],
  expected: { issuer: string; clientId: string; nonce: string },
  now = Date.now(),
): OidcPerson {
  const [head, body, signature, extra] = idToken.split('.');
  if (!head || !body || !signature || extra !== undefined) throw new Error('Malformed ID token.');

  const header = decode<{ alg?: string; kid?: string }>(head);
  // Fixed algorithm: never let the token choose how it is checked.
  if (header.alg !== 'RS256') throw new Error('ID token must be signed with RS256.');
  const jwk = keys.find((k) => k.kty === 'RSA' && k.kid === header.kid);
  if (!jwk) throw new Error('ID token was signed with an unknown key.');
  const valid = verifySignature(
    'RSA-SHA256',
    Buffer.from(`${head}.${body}`),
    createPublicKey({ key: jwk, format: 'jwk' }),
    Buffer.from(signature, 'base64url'),
  );
  if (!valid) throw new Error('ID token signature is wrong.');

  const claims = decode<Claims>(body);
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== expected.issuer) throw new Error('ID token has the wrong issuer.');
  if (!audience.includes(expected.clientId)) throw new Error('ID token is for another app.');
  if (audience.length > 1 && claims.azp !== expected.clientId) throw new Error('ID token is for another app.');
  if (typeof claims.exp !== 'number' || claims.exp + SKEW_SEC < now / 1000) throw new Error('ID token has expired.');
  if (claims.nonce !== expected.nonce) throw new Error('ID token is from another sign-in.');
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  if (!email) throw new Error('ID token has no email address.');
  return {
    email,
    name: typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim() : null,
    // Anything but a proper list counts as no groups.
    groups: Array.isArray(claims.groups) ? claims.groups.filter((g): g is string => typeof g === 'string') : [],
  };
}

/** Trades the code from the provider for the signed-in person. */
export async function personFromCode(cfg: OidcConfig, attempt: OidcAttempt, code: string): Promise<OidcPerson> {
  const doc = await discover(cfg);
  const tokens = await getJson<{ id_token?: string }>(doc.token_endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: cfg.redirectUri,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code_verifier: attempt.verifier,
    }),
  });
  if (!tokens.id_token) throw new Error('Sign-on provider sent no ID token.');
  const { keys } = await getJson<{ keys: (JsonWebKey & { kid?: string })[] }>(doc.jwks_uri);
  return verifyIdToken(tokens.id_token, keys, { issuer: cfg.issuer, clientId: cfg.clientId, nonce: attempt.nonce });
}
