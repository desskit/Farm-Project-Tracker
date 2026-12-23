/** A stand-in Prometheus answering the queries the server health page makes. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

type Row = [labels: Record<string, string>, value: number];
export type FakeState = { user: string; pass: string; down?: string[]; alerts?: { labels: Record<string, string>; summary: string; state?: string }[]; rules?: boolean; status?: number };

const GB = 1e9;
const guests: [id: string, name: string, up: number][] = [
  ['lxc/100', 'plex', 1], ['lxc/101', 'immo-docker', 0], ['qemu/102', 'FarmTracker', 1],
  ['lxc/103', 'audiobookshelf', 1], ['qemu/104', 'docker', 1], ['qemu/9001', 'restore-test', 0],
];
const nodes = (muisti: number, docker: number): Row[] => [[{ host: 'muisti' }, muisti], [{ host: 'docker' }, docker]];

function instant(q: string, st: FakeState): Row[] {
  const perGuest = (f: (id: string, up: number) => number): Row[] => guests.map(([id, , up]) => [{ id }, f(id, up)]);
  const store: [string, number, number][] = [['local', 45 * GB, 250 * GB], ['media-backup', 1250 * GB, 3000 * GB]];
  if (q === 'up') return [['node', 'muisti'], ['node', 'docker'], ['pve', 'muisti']].map(([job, host]) => [{ job, host }, st.down?.includes(`${job}/${host}`) ? 0 : 1]);
  if (q.includes('node_cpu_seconds_total')) return nodes(12.4, 6.1);
  if (q.startsWith('node_memory_MemAvailable')) return nodes(18 * GB, 12 * GB);
  if (q.startsWith('node_memory_MemTotal')) return nodes(32 * GB, 16 * GB);
  if (q.startsWith('node_filesystem_avail')) return nodes(180 * GB, 46 * GB);
  if (q.startsWith('node_filesystem_size')) return nodes(45 * GB, 14 * GB);
  if (q.includes('node_hwmon')) return [[{ host: 'muisti' }, 47]];
  if (q.includes('node_boot_time')) return nodes(39 * 86400, 7200);
  if (q === 'pve_guest_info') return guests.map(([id, name]) => [{ id, name, template: '0' }, 1]);
  if (q === 'pve_up') return perGuest((_, up) => up);
  if (q === 'pve_cpu_usage_ratio') return perGuest((_, up) => up * 0.03);
  if (q === 'pve_memory_usage_bytes') return perGuest((_, up) => up * 1.5 * GB);
  if (q === 'pve_memory_size_bytes') return perGuest(() => 4 * GB);
  if (q === 'pve_disk_usage_bytes') return [...perGuest((id) => (id.startsWith('lxc') ? 6 * GB : 0)), ...store.map(([n, u]): Row => [{ id: `storage/muisti/${n}` }, u])];
  if (q === 'pve_disk_size_bytes') return [...perGuest(() => 20 * GB), ...store.map(([n, , t]): Row => [{ id: `storage/muisti/${n}` }, t])];
  if (q === 'pve_storage_info') return store.map(([n]) => [{ id: `storage/muisti/${n}`, storage: n }, 1]);
  if (q === 'homelab_backup_last_timestamp_seconds') return guests.map(([id], i) => [{ id: id.split('/')[1] }, i === 4 ? 0 : Date.now() / 1000 - 4 * 3600]);
  throw new Error(`fake Prometheus doesn't know: ${q}`);
}

export async function fakePrometheus(st: FakeState, port = 0): Promise<{ url: string; server: Server; seen: string[] }> {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    const send = (code: number, data: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(code === 200 ? { status: 'success', data } : { status: 'error', error: 'nope' }));
    };
    seen.push(url.pathname);
    if (req.headers.authorization !== `Basic ${Buffer.from(`${st.user}:${st.pass}`).toString('base64')}`) return send(401, null);
    if (st.status) return send(st.status, null);
    if (url.pathname === '/api/v1/rules') {
      const alerts = (st.alerts ?? []).map((a) => ({ state: a.state ?? 'firing', activeAt: new Date(Date.now() - 3 * 3600e3).toISOString(), labels: a.labels, annotations: { summary: a.summary } }));
      return send(200, { groups: st.rules === false ? [] : [{ rules: [{ name: 'HostDiskFull', health: 'ok', alerts }, { name: 'GuestDown', health: 'ok', alerts: [] }] }] });
    }
    const q = url.searchParams.get('query')!;
    if (url.pathname === '/api/v1/query_range') {
      const [start, end, step] = ['start', 'end', 'step'].map((k) => Number(url.searchParams.get(k)));
      const base = q.includes('cpu') ? 12 : 44;
      const values = Array.from({ length: Math.floor((end - start) / step) + 1 }, (_, i) => [start + i * step, String(base + 8 * Math.sin(i / 9) + (i % 31 === 0 && base === 12 ? 45 : 0))]);
      return send(200, { result: [{ metric: { host: 'muisti' }, values }, { metric: { host: 'docker' }, values }] });
    }
    return send(200, { result: instant(q, st).map(([metric, v]) => ({ metric, value: [0, String(v)] })) });
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server, seen };
}
