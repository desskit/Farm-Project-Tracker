/** Server health: admins only, and it never claims "healthy" about something it couldn't check. */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { useTestDb, makeUser } from './db';
import { fakePrometheus, type FakeState } from './fake-prometheus';
import { todayISO } from '@/lib/domain/dates';
import { ROLES } from '@/lib/domain/permissions';
import { serverHealth } from '@/lib/health/server-health';
import { ago, bytes, duration, verdict } from '@/lib/health/types';

await useTestDb();
const admin = await makeUser('admin');
const st: FakeState = { user: 'farm', pass: 's3cret' };
const fake = await fakePrometheus(st);
vi.spyOn(console, 'error').mockImplementation(() => {});

const today = path.join(process.env.BACKUP_DIR!, todayISO());
mkdirSync(today, { recursive: true });
writeFileSync(path.join(today, 'app.db'), 'x');

beforeEach(() => {
  Object.assign(st, { down: undefined, alerts: undefined, rules: undefined, status: undefined });
  Object.assign(process.env, { PROMETHEUS_URL: fake.url, PROMETHEUS_USER: st.user, PROMETHEUS_PASSWORD: st.pass });
});
afterAll(() => { fake.server.close(); });

async function monitored() {
  const h = await serverHealth(admin);
  if (h.monitoring.state !== 'ok') throw new Error(`monitoring is ${h.monitoring.state}`);
  return { h, m: h.monitoring };
}

describe('server health', () => {
  it('is refused to every role but admin, before anything is looked up', async () => {
    const before = fake.seen.length;
    for (const role of ROLES.filter((r) => r !== 'admin'))
      await expect(serverHealth(await makeUser(role)), role).rejects.toMatchObject({ status: 403 });
    expect(fake.seen.length).toBe(before);
  });

  it('reads hosts, guests, storage and backups', async () => {
    const { h, m } = await monitored();
    expect(verdict(h).tone).toBe('ok');
    expect(m.hosts.map((x) => x.host)).toEqual(['muisti', 'docker']); // the physical server first
    const host = m.hosts[0];
    expect(host).toMatchObject({ cpuPct: 12.4, tempC: 47, memory: { used: 14e9, total: 32e9 }, disk: { used: 45e9, total: 225e9 } });
    expect(host.cpuTrend).toHaveLength(145);
    expect(m.guests.map((g) => [g.id, g.name, g.running])).toEqual([
      ['100', 'plex', true], ['101', 'immo-docker', false], ['102', 'FarmTracker', true],
      ['103', 'audiobookshelf', true], ['104', 'docker', true], // 9001 is a restore test
    ]);
    expect(m.guests.find((g) => g.id === '104')!.lastBackup).toBe('none');
    expect(m.guests.find((g) => g.id === '102')!.disk).toBeNull();
    expect(m.storage.map((s) => s.name)).toEqual(['local', 'media-backup']);
  });

  it('shows firing alerts, worst first, without pending ones or restore tests', async () => {
    st.alerts = [
      { labels: { severity: 'warning' }, summary: 'Backup is old' },
      { labels: { severity: 'critical' }, summary: 'Disk is full' },
      { labels: { severity: 'warning' }, summary: 'Maybe later', state: 'pending' },
      { labels: { severity: 'warning', id: 'qemu/9001' }, summary: 'Test guest' },
    ];
    const { h, m } = await monitored();
    expect(m.alerts.map((a) => a.summary)).toEqual(['Disk is full', 'Backup is old']);
    expect(verdict(h)).toMatchObject({ tone: 'danger', title: '2 things need a look' });
  });

  it('says so when a source has gone quiet', async () => {
    st.down = ['pve/muisti'];
    const { h, m } = await monitored();
    expect(m.silent).toEqual(['pve on muisti']);
    expect(verdict(h).tone).toBe('warn');
  });

  it('never says healthy when it can’t tell', async () => {
    st.rules = false;
    expect(verdict((await monitored()).h).tone).toBe('warn');

    st.status = 500;
    const broken = await serverHealth(admin);
    expect(broken.monitoring).toEqual({ state: 'unreachable' });
    expect(verdict(broken).tone).toBe('warn');

    delete process.env.PROMETHEUS_URL;
    const off = await serverHealth(admin);
    expect(off.monitoring).toEqual({ state: 'off' });
    expect(verdict(off).tone).toBe('info');
  });

  it('a wrong password reads as unreachable, and no address or password reaches the browser', async () => {
    process.env.PROMETHEUS_PASSWORD = 'wrong';
    expect((await serverHealth(admin)).monitoring).toEqual({ state: 'unreachable' });
    process.env.PROMETHEUS_PASSWORD = st.pass;
    const sent = JSON.stringify(await serverHealth(admin));
    expect(sent).not.toContain(st.pass);
    expect(sent).not.toContain(fake.url);
  });

  it('formats sizes and times plainly', () => {
    expect([bytes(0), bytes(999), bytes(1.7e12), bytes(45e9), bytes(250e9)]).toEqual(['0 B', '999 B', '1.7 TB', '45 GB', '250 GB']);
    expect([duration(5), duration(90), duration(7200), duration(39 * 86400)]).toEqual(['under a minute', '1 min', '2 h', '39 days']);
    expect(ago('2026-01-01T00:00:00Z', '2026-01-01T03:00:00Z')).toBe('3 h ago');
  });
});
