/** What the server health page shows. Client-safe: types and formatting only. */

export type Usage = { used: number; total: number };
export type Trend = { label: string; pct: number }[];

export type HostHealth = {
  host: string;
  cpuPct: number | null;
  memory: Usage | null;
  disk: Usage | null;
  tempC: number | null;
  uptimeSec: number | null;
  cpuTrend: Trend;
  memoryTrend: Trend;
};

export type GuestHealth = {
  id: string;
  name: string;
  kind: 'vm' | 'container';
  running: boolean | null;
  cpuPct: number | null;
  memory: Usage | null;
  /** Containers only: Proxmox can't see inside a virtual machine's disk. */
  disk: Usage | null;
  /** Newest backup file's time; 'none' when there isn't one, null when unknown. */
  lastBackup: string | 'none' | null;
};

export type StorageHealth = { name: string; usage: Usage };
export type HealthAlert = { name: string; critical: boolean; summary: string; since: string | null };

export type LocalHealth = {
  dbOk: boolean;
  dbMs: number | null;
  dbBytes: number | null;
  disk: Usage | null;
  memory: Usage | null;
  uptimeSec: number;
  version: string | null;
  lastBackup: string | null;
  /** Things about Farm Tracker itself that need a look. */
  problems: string[];
};

export type Monitoring =
  | { state: 'off' }
  | { state: 'unreachable' }
  | {
      state: 'ok';
      alerts: HealthAlert[];
      rules: number;
      brokenRules: number;
      /** Things Prometheus should be hearing from but isn't. */
      silent: string[];
      hosts: HostHealth[];
      guests: GuestHealth[];
      storage: StorageHealth[];
    };

export type ServerHealth = { generatedAt: string; local: LocalHealth; monitoring: Monitoring };

export type Verdict = { tone: 'ok' | 'info' | 'warn' | 'danger'; title: string; detail: string };

/** The one-line answer at the top. Never says "healthy" about something it couldn't check. */
export function verdict(h: ServerHealth): Verdict {
  const m = h.monitoring;
  const alerts = m.state === 'ok' ? m.alerts : [];
  const silent = m.state === 'ok' ? m.silent : [];
  const n = alerts.length + silent.length + h.local.problems.length;
  if (n > 0) {
    const critical = !h.local.dbOk || alerts.some((a) => a.critical);
    return { tone: critical ? 'danger' : 'warn', title: n === 1 ? '1 thing needs a look' : `${n} things need a look`, detail: '' };
  }
  if (m.state === 'off')
    return { tone: 'info', title: 'Farm Tracker is healthy', detail: 'The rest of the server isn’t shown because monitoring isn’t connected yet.' };
  if (m.state === 'unreachable')
    return { tone: 'warn', title: 'Can’t reach the monitoring system', detail: 'Farm Tracker is healthy, but the state of the rest of the server is unknown.' };
  if (m.rules === 0 || m.brokenRules > 0 || m.hosts.length === 0)
    return { tone: 'warn', title: 'Monitoring is only partly working', detail: 'Nothing has raised an alert, but some checks aren’t running, so a problem could go unnoticed.' };
  return { tone: 'ok', title: 'Everything looks healthy', detail: `None of the ${m.rules} alert checks has found a problem.` };
}

export function bytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) { n /= 1000; i++; }
  return `${n >= 100 || i === 0 ? Math.round(n) : Math.round(n * 10) / 10} ${units[i]}`;
}

export const pct = (u: Usage) => (u.total > 0 ? Math.round((u.used / u.total) * 100) : 0);

export function duration(sec: number): string {
  if (sec < 60) return 'under a minute';
  if (sec < 3600) return `${Math.floor(sec / 60)} min`;
  if (sec < 48 * 3600) return `${Math.floor(sec / 3600)} h`;
  return `${Math.floor(sec / 86400)} days`;
}

/** Relative to when the figures were taken, so server and browser agree. */
export function ago(iso: string, nowIso: string): string {
  return `${duration(Math.max(0, (Date.parse(nowIso) - Date.parse(iso)) / 1000))} ago`;
}
