/**
 * The bell: each person's own list of what they were told, kept until read.
 * lib/notify/events.ts writes it for everything it sends, whether or not the
 * person has push on; the phone push is a copy of the line here.
 */
import 'server-only';
import { and, count, desc, eq, isNull, ne } from 'drizzle-orm';
import { db } from '@/db';
import { notifications } from '@/db/schema';
import type { SessionUser } from '@/lib/auth/session';
import { uid } from '@/lib/ids';
import { publishChange } from '@/lib/realtime/bus';

export type NotificationRow = typeof notifications.$inferSelect;
/** What it's about, when that's a note or reply: opening it goes to that spot, and deleting the note removes it. */
export type NotificationSource = Pick<NotificationRow, 'sourceType' | 'sourceId'>;

/** The link that opens it: `n` marks it read on arrival, the hash finds the note. */
export function notificationLink(n: Pick<NotificationRow, 'id' | 'href' | 'sourceId'>): string {
  return `${n.href}${n.href.includes('?') ? '&' : '?'}n=${n.id}${n.sourceId ? `#${n.sourceId}` : ''}`;
}

/** One line for each person. Callers go through lib/notify/events.ts, which decides who. */
export async function saveNotifications(
  userIds: string[],
  d: { title: string; body: string; url?: string },
  source: NotificationSource = { sourceType: 'event', sourceId: '' },
): Promise<NotificationRow[]> {
  if (!userIds.length) return [];
  // The column's default only counts whole seconds, too coarse to keep a burst in order.
  const createdAt = Date.now();
  const rows = await db
    .insert(notifications)
    .values(userIds.map((userId) => ({ id: uid('nf'), userId, title: d.title, body: d.body, href: d.url ?? '/', createdAt, ...source })))
    .returning();
  publishChange('notification');
  return rows;
}

/**
 * This person's own lines. An admin previewing as them doesn't get the ones
 * about passwords, the same as the vault itself.
 */
const visibleTo = (viewer: SessionUser) =>
  and(eq(notifications.userId, viewer.id), viewer.previewBy ? ne(notifications.href, '/vault') : undefined);

export async function listNotifications(viewer: SessionUser, limit = 50): Promise<NotificationRow[]> {
  return db.select().from(notifications).where(visibleTo(viewer)).orderBy(desc(notifications.createdAt)).limit(limit);
}

export async function unreadCount(viewer: SessionUser): Promise<number> {
  const [r] = await db.select({ n: count() }).from(notifications).where(and(visibleTo(viewer), isNull(notifications.readAt)));
  return r?.n ?? 0;
}

/** Marks one of this person's notifications read, or all of them. */
export async function markRead(userId: string, id: string | 'all'): Promise<void> {
  const mine = and(eq(notifications.userId, userId), isNull(notifications.readAt));
  await db.update(notifications).set({ readAt: Date.now() }).where(id === 'all' ? mine : and(mine, eq(notifications.id, id)));
}

/** The note is gone, so the line about it goes too. */
export async function dropNotificationsFor(sourceType: NotificationRow['sourceType'], sourceId: string): Promise<void> {
  await db.delete(notifications).where(and(eq(notifications.sourceType, sourceType), eq(notifications.sourceId, sourceId)));
}
