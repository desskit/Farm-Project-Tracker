/**
 * Everything on More → Server health. Farm Tracker's own state is read here;
 * the rest of the homelab (the Proxmox host, its guests, storage, backups)
 * comes from Prometheus, which also owns the alert thresholds.
 */
import 'server-only';
import { readFile, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { db } from '@/db';
import type { SessionUser } from '@/lib/auth/session';
import { listBackups } from '@/lib/backup';
import { DataError } from '@/lib/data/errors';
import { deployStatus } from '@/lib/deploy/control';
import { addDays, todayISO } from '@/lib/domain/dates';
import { can } from '@/lib/domain/permissions';
import { alertState, prometheusConfigured, query, queryRange, type Sample, type Series } from './prometheus';
import type { GuestHealth, HostHealth, LocalHealth, Monitoring, ServerHealth, StorageHealth, Trend, Usage } from './types';

const DAY = 24 * 3600;
const STEP = 600;
/** No monitoring agent runs inside this VM, so nothing else would notice its disk filling. */
const DISK_WARN = 0.9;
/** Guest numbers from here up are throwaway restore tests. */
const TEST_GUESTS_FROM = 9000;

export async function serverHealth(user: SessionUser): Promise<ServerHealth> {
  if (!can(user, 'system.admin')) throw new DataError('Only an admin can see the server’s health.', 403);
  const [local, monitoring] = await Promise.all([localHealth(), monitoringHealth()]);
  return { generatedAt: new Date().toISOString(), local, monitoring };
}

async function localHealth(): Promise<LocalHealth> {
  const url = process.env.DATABASE_URL || 'file:./data/app.db';
  const file = url.startsWith('file:') ? url.slice('file:'.length) : null;
  const started = performance.now();
  const dbOk = await db.run(sql`SELECT 1`).then(() => true, (e) => {
    console.error('[server-health] database check failed', e);
    return false;
  });
  const dbMs = dbOk ? Math.round(performance.now() - started) : null;

  const [dbBytes, disk, memory, backups, deploy] = await Promise.all([
    file ? stat(file).then((s) => s.size, () => null) : null,
    file ? diskUsage(path.dirname(file)) : null,
    memoryUsage(),
    listBackups(),
    deployStatus(),
  ]);
  const lastBackup = backups.find((b) => b.dbBytes > 0)?.date ?? null;

  const problems: string[] = [];
  if (!dbOk) problems.push('Farm Tracker’s database isn’t answering.');
  if (disk && disk.used / disk.total >= DISK_WARN) problems.push('Farm Tracker’s disk is over 90% full.');
  if (!lastBackup) problems.push('Farm Tracker has no nightly backup yet.');
  else if (lastBackup < addDays(todayISO(), -1)) problems.push(`Farm Tracker’s last nightly backup was on ${lastBackup}.`);
  if (deploy.state === 'failed') problems.push('The last Farm Tracker update failed, and the previous version was kept.');

  return { dbOk, dbMs, dbBytes, disk, memory, uptimeSec: process.uptime(), version: deploy.current, lastBackup, problems };
}

/** Counted like `df`: space reserved for root isn't free to the app. */
async function diskUsage(dir: string): Promise<Usage | null> {
  const f = await statfs(dir).catch(() => null);
  if (!f || !f.blocks) return null;
  const used = (f.blocks - f.bfree) * f.bsize;
  return { used, total: used + f.bavail * f.bsize };
}

/** The virtual machine's memory: /proc/meminfo isn't limited to the container. */
async function memoryUsage(): Promise<Usage | null> {
  const text = await readFile('/proc/meminfo', 'utf8').catch(() => '');
  const kb = (key: string) => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(text)?.[1]);
  const total = kb('MemTotal') * 1024;
  const free = kb('MemAvailable') * 1024;
  return total && Number.isFinite(free) ? { used: total - free, total } : null;
}

const CPU = '100 * (1 - avg by (host) (rate(node_cpu_seconds_total{job="node",mode="idle"}[5m])))';
const MEMORY = '100 * (1 - node_memory_MemAvailable_bytes{job="node"} / node_memory_MemTotal_bytes{job="node"})';

async function monitoringHealth(): Promise<Monitoring> {
  if (!prometheusConfigured()) return { state: 'off' };
  const now = Math.floor(Date.now() / 1000 / STEP) * STEP;
  try {
    const [
      alerts, up, cpu, memFree, memTotal, diskFree, diskUsed, temp, uptime, cpuTrend, memTrend,
      guestInfo, pveUp, pveCpu, pveMem, pveMemSize, pveDisk, pveDiskSize, storageInfo, backups,
    ] = await Promise.all([
      alertState(),
      query('up'),
      query(CPU),
      query('node_memory_MemAvailable_bytes{job="node"}'),
      query('node_memory_MemTotal_bytes{job="node"}'),
      query('node_filesystem_avail_bytes{job="node",mountpoint="/"}'),
      query('node_filesystem_size_bytes{job="node",mountpoint="/"} - node_filesystem_free_bytes{job="node",mountpoint="/"}'),
      query('max by (host) (node_hwmon_temp_celsius{job="node"})'),
      query('time() - node_boot_time_seconds{job="node"}'),
      queryRange(CPU, now - DAY, now, STEP),
      queryRange(MEMORY, now - DAY, now, STEP),
      query('pve_guest_info'),
      query('pve_up'),
      query('pve_cpu_usage_ratio'),
      query('pve_memory_usage_bytes'),
      query('pve_memory_size_bytes'),
      query('pve_disk_usage_bytes'),
      query('pve_disk_size_bytes'),
      query('pve_storage_info'),
      query('homelab_backup_last_timestamp_seconds'),
    ]);

    const physical = (h: string) => up.some((s) => s.labels.job === 'pve' && s.labels.host === h);
    const hostNames = [...new Set([...up.filter((s) => s.labels.job === 'node'), ...cpu].map((s) => s.labels.host).filter(Boolean))]
      .sort((a, b) => Number(physical(b)) - Number(physical(a)) || a.localeCompare(b)); // the Proxmox server first
    const hosts: HostHealth[] = hostNames.map((host) => {
      const at = (xs: Sample[]) => find(xs, 'host', host);
      const free = at(memFree);
      const total = at(memTotal);
      const dFree = at(diskFree);
      const dUsed = at(diskUsed);
      return {
        host,
        cpuPct: at(cpu),
        memory: free !== null && total ? { used: total - free, total } : null,
        disk: dFree !== null && dUsed !== null ? { used: dUsed, total: dUsed + dFree } : null,
        tempC: at(temp),
        uptimeSec: at(uptime),
        cpuTrend: trend(cpuTrend, host),
        memoryTrend: trend(memTrend, host),
      };
    });

    const usage = (used: Sample[], size: Sample[], id: string): Usage | null => {
      const u = find(used, 'id', id);
      const t = find(size, 'id', id);
      return u !== null && t ? { used: u, total: t } : null;
    };
    const guests: GuestHealth[] = guestInfo
      .filter(({ labels: l }) => l.id && l.template !== '1' && !isTestGuest(l.id))
      .map(({ labels: l }) => {
        const vmid = l.id.split('/').pop()!;
        const isUp = find(pveUp, 'id', l.id);
        const cpuRatio = find(pveCpu, 'id', l.id);
        const backup = find(backups, 'id', vmid);
        const kind = l.id.startsWith('lxc/') ? ('container' as const) : ('vm' as const);
        return {
          id: vmid,
          name: l.name || vmid,
          kind,
          running: isUp === null ? null : isUp === 1,
          cpuPct: cpuRatio === null ? null : cpuRatio * 100,
          memory: usage(pveMem, pveMemSize, l.id),
          disk: kind === 'container' ? usage(pveDisk, pveDiskSize, l.id) : null,
          lastBackup: backup === null ? null : backup === 0 ? ('none' as const) : new Date(backup * 1000).toISOString(),
        };
      })
      .sort((a, b) => Number(a.id) - Number(b.id));

    const storage: StorageHealth[] = storageInfo.flatMap(({ labels: l }) => {
      const u = l.id ? usage(pveDisk, pveDiskSize, l.id) : null;
      return u ? [{ name: l.storage || l.id.split('/').pop()!, usage: u }] : [];
    });

    return {
      state: 'ok',
      rules: alerts.rules,
      brokenRules: alerts.broken,
      alerts: alerts.firing
        .filter((a) => a.severity !== 'none' && !isTestGuest(a.labels.id ?? ''))
        .map((a) => ({ name: a.name, critical: a.severity === 'critical', summary: a.summary, since: a.since }))
        .sort((a, b) => Number(b.critical) - Number(a.critical)),
      silent: up.filter((s) => s.value === 0).map((s) => [s.labels.job, s.labels.host].filter(Boolean).join(' on ')),
      hosts,
      guests,
      storage,
    };
  } catch (e) {
    // The page only says "unreachable"; the reason stays in the server's log.
    console.error('[server-health] could not read Prometheus', e);
    return { state: 'unreachable' };
  }
}

function find(xs: Sample[], label: string, value: string): number | null {
  return xs.find((s) => s.labels[label] === value)?.value ?? null;
}

function isTestGuest(id: string): boolean {
  return Number(id.split('/').pop()) >= TEST_GUESTS_FROM;
}

function trend(series: Series[], host: string): Trend {
  const points = series.find((s) => s.labels.host === host)?.points ?? [];
  return points.map((p) => ({
    label: new Date(p.t * 1000).toLocaleTimeString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' }),
    pct: Math.max(0, Math.min(100, Math.round(p.v))),
  }));
}
