/**
 * Read-only client for the homelab's Prometheus. Only the server talks to it:
 * its address and password come from the environment and never reach a browser,
 * and the queries are fixed in server-health.ts, never taken from a request.
 */
import 'server-only';

export type Sample = { labels: Record<string, string>; value: number };
export type Series = { labels: Record<string, string>; points: { t: number; v: number }[] };
export type FiringAlert = { name: string; severity: string; summary: string; since: string | null; labels: Record<string, string> };

const TIMEOUT_MS = 5000;

export function prometheusConfigured(): boolean {
  return !!process.env.PROMETHEUS_URL;
}

async function get(path: string, params: Record<string, string>): Promise<unknown> {
  const base = (process.env.PROMETHEUS_URL ?? '').replace(/\/+$/, '');
  const { PROMETHEUS_USER: user, PROMETHEUS_PASSWORD: pass } = process.env;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (user && pass) headers.Authorization = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
  const res = await fetch(`${base}${path}?${new URLSearchParams(params)}`, {
    headers,
    cache: 'no-store',
    redirect: 'error', // never carry the password to another address
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Prometheus answered ${res.status} for ${path}`);
  const body = (await res.json()) as { status?: string; data?: unknown; error?: string };
  if (body.status !== 'success') throw new Error(`Prometheus query failed: ${body.error ?? 'unknown error'}`);
  return body.data;
}

type RawResult = { result?: { metric?: Record<string, string>; value?: [number, string]; values?: [number, string][] }[] };

export async function query(q: string): Promise<Sample[]> {
  const data = (await get('/api/v1/query', { query: q })) as RawResult;
  return (data.result ?? [])
    .map((r) => ({ labels: r.metric ?? {}, value: Number(r.value?.[1]) }))
    .filter((s) => Number.isFinite(s.value));
}

export async function queryRange(q: string, startSec: number, endSec: number, stepSec: number): Promise<Series[]> {
  const data = (await get('/api/v1/query_range', {
    query: q, start: String(startSec), end: String(endSec), step: String(stepSec),
  })) as RawResult;
  return (data.result ?? []).map((r) => ({
    labels: r.metric ?? {},
    points: (r.values ?? []).map(([t, v]) => ({ t, v: Number(v) })).filter((p) => Number.isFinite(p.v)),
  }));
}

type RawRules = {
  groups?: { rules?: { name?: string; health?: string; alerts?: { state?: string; activeAt?: string; labels?: Record<string, string>; annotations?: Record<string, string> }[] }[] }[];
};

/**
 * Firing alerts, plus how many alert rules exist: no alerts only means "all
 * well" when there are rules that could have fired. Rules Prometheus can't
 * evaluate are counted too, for the same reason.
 */
export async function alertState(): Promise<{ rules: number; broken: number; firing: FiringAlert[] }> {
  const data = (await get('/api/v1/rules', { type: 'alert' })) as RawRules;
  const rules = (data.groups ?? []).flatMap((g) => g.rules ?? []);
  return {
    rules: rules.length,
    broken: rules.filter((r) => r.health === 'err').length,
    firing: rules.flatMap((r) =>
      (r.alerts ?? []).filter((a) => a.state === 'firing').map((a) => ({
        name: r.name ?? 'Alert',
        severity: a.labels?.severity ?? 'warning',
        summary: a.annotations?.summary || r.name || 'Alert',
        since: a.activeAt ?? null,
        labels: a.labels ?? {},
      })),
    ),
  };
}
