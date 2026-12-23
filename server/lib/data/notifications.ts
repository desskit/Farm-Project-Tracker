/**
 * The bell: each person's own list of times they were tagged. The row is the
 * record; the phone push is a copy of it for people who have push on.
 */
import 'server-only';
import { and, count, desc, eq, isNull } from 'drizzle-orm';
import { db } from '@/db';
import { notifications } from '@/db/schema';
import type { SessionUser } from '@/lib/auth/session';
import { uid } from '@/lib/ids';
import { pushToPeople } from '@/lib/notify/events';
import { publishChange } from '@/lib/realtime/bus';

export type NotificationRow = typeof notifications.$inferSelect;
type Source = NotificationRow['sourceType'];

/** The link that opens it: `n` marks it read on arrival, the hash finds the note. */
export function notificationLink(n: Pick<NotificationRow, 'id' | 'href' | 'sourceId'>): string {
  return `${n.href}?n=${n.id}#${n.sourceId}`;
}

/**
 * Tells people they were tagged; returns who was told (never the author).
 * `quiet` people get the bell but no push, for when another push covers it.
 * A failure here must not fail the note that caused it.
 */
export async function notifyTagged(
  author: SessionUser,
  userIds: string[],
  d: { on: string; text: string; href: string; sourceType: Source; sourceId: string },
  quiet: string[] = [],
): Promise<string[]> {
  const to = [...new Set(userIds)].filter((id) => id !== author.id);
  if (!to.length) return [];
  const rows = to.map((userId) => ({
    id: uid('nf'),
    userId,
    title: `${author.name} tagged you on ${d.on}`,
    body: d.text.trim().slice(0, 140),
    href: d.href,
    sourceType: d.sourceType,
    sourceId: d.sourceId,
  }));
  try {
    await db.insert(notifications).values(rows);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[notifications] could not save', e);
    return [];
  }
  publishChange('notification');
  await Promise.all(
    rows.filter((r) => !quiet.includes(r.userId)).map((r) => pushToPeople([r.userId], { title: r.title, body: r.body, url: notificationLink(r) })),
  );
  return to;
}

export async function listNotifications(userId: string, limit = 50): Promise<NotificationRow[]> {
  return db.select().from(notifications).where(eq(notifications.userId, userId)).orderBy(desc(notifications.createdAt)).limit(limit);
}

export async function unreadCount(userId: string): Promise<number> {
  const [r] = await db.select({ n: count() }).from(notifications).where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  return r?.n ?? 0;
}

/** Marks one of this person's notifications read, or all of them. */
export async function markRead(userId: string, id: string | 'all'): Promise<void> {
  const mine = and(eq(notifications.userId, userId), isNull(notifications.readAt));
  await db.update(notifications).set({ readAt: Date.now() }).where(id === 'all' ? mine : and(mine, eq(notifications.id, id)));
}

/** The note is gone, so the line about it goes too. */
export async function dropNotificationsFor(sourceType: Source, sourceId: string): Promise<void> {
  await db.delete(notifications).where(and(eq(notifications.sourceType, sourceType), eq(notifications.sourceId, sourceId)));
}
