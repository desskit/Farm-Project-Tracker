/**
 * Tells admins when something on the home server needs them, such as the
 * off-site backup storage being full. Prometheus decides what counts: an alert
 * rule labelled `notify: farm-tracker` shows as a notice on Today while it
 * fires, and is pushed once. Every other alert stays on the Server health page.
 *
 * Today reads the saved copy, so it never waits on Prometheus.
 */
import 'server-only';
import { getSetting, setSetting } from '@/lib/data/settings';
import { recipientsWith } from '@/lib/data/recipients';
import type { SessionUser } from '@/lib/auth/session';
import { can } from '@/lib/domain/permissions';
import { alertState, prometheusConfigured, type FiringAlert } from '@/lib/health/prometheus';
import { pushToPeople } from './events';

const KEY = 'server-alerts';

export type ServerAlert = { summary: string; critical: boolean; pushed: boolean };
type Saved = Record<string, ServerAlert>;

/** An alert is the same one while its name and labels are; its summary may carry a changing number. */
function keyOf(a: FiringAlert): string {
  return JSON.stringify([a.name, ...Object.entries(a.labels).sort(([x], [y]) => x.localeCompare(y))]);
}

export async function runServerAlerts(now = new Date()): Promise<{ sent: number }> {
  const saved = (await getSetting<Saved>(KEY)) ?? {};
  if (!prometheusConfigured()) {
    if (Object.keys(saved).length) await setSetting(KEY, {});
    return { sent: 0 };
  }
  // If this throws, the saved alerts stay: not hearing back doesn't mean it's fixed.
  const { firing } = await alertState();

  const next: Saved = {};
  for (const a of firing) {
    if (a.labels.notify !== 'farm-tracker') continue;
    const key = keyOf(a);
    next[key] = { summary: a.summary, critical: a.severity === 'critical', pushed: saved[key]?.pushed ?? false };
  }

  // The nightly jobs run late; the notice shows at once, the phone waits for waking hours.
  const awake = now.getHours() >= 6 && now.getHours() <= 21;
  const fresh = awake ? Object.values(next).filter((a) => !a.pushed) : [];
  if (fresh.length) {
    const ids = (await recipientsWith('system.admin')).map((r) => r.id);
    for (const a of fresh) {
      await pushToPeople(ids, { title: 'Server needs a look', body: a.summary, url: '/more/server' });
      a.pushed = true;
    }
  }
  await setSetting(KEY, next);
  return { sent: fresh.length };
}

/** What to show at the top of this person's Today, worst first. Nothing for anyone but admins. */
export async function serverAlertsFor(user: SessionUser): Promise<ServerAlert[]> {
  if (!can(user, 'system.admin')) return [];
  const saved = (await getSetting<Saved>(KEY)) ?? {};
  return Object.values(saved).sort((a, b) => Number(b.critical) - Number(a.critical));
}
