import { AtSign, Bell, Settings } from 'lucide-react';
import { getSessionUser } from '@/lib/auth/session';
import { listNotifications, notificationLink } from '@/lib/data/notifications';
import { ButtonLink, Card, EmptyState, ListRow, PageHeader, StatusPill } from '@/components/ui';
import { MarkAllRead } from './mark-all-read';
import s from './notifications.module.css';

/** The bell: everything you were told, newest first. Everyone signed in has their own, renters included. */
export default async function NotificationsInbox() {
  const user = await getSessionUser();
  if (!user) return null; // middleware already guards this route
  const list = await listNotifications(user);
  const when = (ts: number) => new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  return (
    <main className={s.wrap}>
      <PageHeader
        title="Notifications"
        actions={<ButtonLink href="/more/notifications" size="sm" variant="ghost" icon={<Settings aria-hidden />}>Settings</ButtonLink>}
      />
      {list.length === 0 ? (
        <Card>
          <EmptyState icon={<Bell aria-hidden />} title="Nothing yet">Work you’re given, tags, reminders and replies show up here.</EmptyState>
        </Card>
      ) : (
        <Card title="Latest" action={list.some((n) => !n.readAt) ? <MarkAllRead /> : undefined} flush>
          {list.map((n) => (
            <ListRow
              key={n.id}
              href={notificationLink(n)}
              lead={n.sourceType === 'event' ? <Bell /> : <AtSign />}
              wrap
              title={<span className={n.readAt ? s.read : undefined}>{n.title}</span>}
              meta={<>{n.body}<br />{when(n.createdAt)}</>}
              trail={n.readAt ? undefined : <StatusPill tone="info">New</StatusPill>}
            />
          ))}
        </Card>
      )}
    </main>
  );
}
