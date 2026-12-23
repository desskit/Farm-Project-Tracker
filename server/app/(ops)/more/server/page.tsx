import { notFound } from 'next/navigation';
import { getSessionUser } from '@/lib/auth/session';
import { can } from '@/lib/domain/permissions';
import { serverHealth } from '@/lib/health/server-health';
import { Screen } from '@/components/patterns/screen';
import { HealthView } from './health-view';

export const metadata = { title: 'Server health · Farm Project Tracker' };

export default async function ServerHealthPage() {
  const user = await getSessionUser();
  if (!user || !can(user, 'system.admin')) notFound();
  return (
    <Screen title="Server health" subtitle="The home server and everything on it. Only admins see this." back="/more">
      <HealthView initial={await serverHealth(user)} />
    </Screen>
  );
}
