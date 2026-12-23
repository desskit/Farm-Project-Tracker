import Link from 'next/link';
import type { SessionUser } from '@/lib/auth/session';
import { serverAlertsFor } from '@/lib/notify/server-alerts';
import { Banner } from '@/components/ui';

/** Home server trouble, for admins, at the top of Today until it's fixed. */
export async function ServerAlerts({ user }: { user: SessionUser }) {
  const alerts = await serverAlertsFor(user);
  return (
    <>
      {alerts.map((a, i) => (
        <Banner key={i} tone={a.critical ? 'danger' : 'warn'} title={a.summary}>
          <Link href="/more/server">Open Server health</Link>
        </Banner>
      ))}
    </>
  );
}
