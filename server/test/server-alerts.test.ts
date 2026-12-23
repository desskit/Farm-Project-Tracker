/** Server alerts on Today: only opted-in ones, only for admins, pushed once and in waking hours. */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDb, makeUser } from './db';
import { fakePrometheus, type FakeState } from './fake-prometheus';
import { ROLES } from '@/lib/domain/permissions';

const push = vi.hoisted(() => vi.fn(async (..._args: [string[], { title: string; body: string; url?: string }]) => {}));
vi.mock('@/lib/notify/events', () => ({ pushToPeople: push }));
const { runServerAlerts, serverAlertsFor } = await import('@/lib/notify/server-alerts');

await useTestDb();
const admin = await makeUser('admin');
const st: FakeState = { user: 'farm', pass: 's3cret' };
const fake = await fakePrometheus(st);
afterAll(() => { fake.server.close(); });

const day = new Date(2026, 11, 23, 10);
const night = new Date(2026, 11, 23, 23, 40);
const full = { labels: { severity: 'critical', notify: 'farm-tracker' }, summary: 'The Backblaze limit is reached' };
const close = (pct: number) => ({ labels: { severity: 'warning', notify: 'farm-tracker', bucket: 'b' }, summary: `Backblaze is ${pct}% full` });
const shown = async () => (await serverAlertsFor(admin)).map((a) => a.summary);

beforeEach(async () => {
  Object.assign(process.env, { PROMETHEUS_URL: fake.url, PROMETHEUS_USER: st.user, PROMETHEUS_PASSWORD: st.pass });
  Object.assign(st, { alerts: undefined, status: undefined });
  await runServerAlerts(day);
  push.mockClear();
});

describe('server alerts', () => {
  it('shows and pushes an opted-in alert once, then clears it when it stops', async () => {
    st.alerts = [full, { labels: { severity: 'critical' }, summary: 'Not for Today' }];
    expect(await runServerAlerts(day)).toEqual({ sent: 1 });
    expect(await runServerAlerts(day)).toEqual({ sent: 0 });
    expect(await shown()).toEqual([full.summary]);
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith([admin.id], { title: 'Server needs a look', body: full.summary, url: '/more/server' });

    st.alerts = [];
    await runServerAlerts(day);
    expect(await shown()).toEqual([]);

    st.alerts = [full]; // reached again later: worth another push
    expect(await runServerAlerts(day)).toEqual({ sent: 1 });
  });

  it('is only for admins', async () => {
    st.alerts = [full];
    const others = await Promise.all(ROLES.filter((r) => r !== 'admin').map((r) => makeUser(r)));
    await runServerAlerts(day);
    for (const u of others) expect(await serverAlertsFor(u), u.role).toEqual([]);
    expect(push.mock.calls[0][0]).toEqual([admin.id]);
  });

  it('updates the wording without pushing again, and lists the worst first', async () => {
    st.alerts = [close(81)];
    await runServerAlerts(day);
    st.alerts = [close(93), full];
    expect(await runServerAlerts(day)).toEqual({ sent: 1 });
    expect(await shown()).toEqual([full.summary, 'Backblaze is 93% full']);
  });

  it('shows at night but leaves the push for the morning', async () => {
    st.alerts = [full];
    expect(await runServerAlerts(night)).toEqual({ sent: 0 });
    expect(await shown()).toEqual([full.summary]);
    expect(await runServerAlerts(day)).toEqual({ sent: 1 });
  });

  it('keeps the notice when Prometheus can’t be reached, and drops it when monitoring is turned off', async () => {
    st.alerts = [full];
    await runServerAlerts(day);
    st.status = 500;
    await expect(runServerAlerts(day)).rejects.toThrow();
    expect(await shown()).toEqual([full.summary]);
    delete process.env.PROMETHEUS_URL;
    await runServerAlerts(day);
    expect(await shown()).toEqual([]);
  });
});
