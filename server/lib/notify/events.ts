/**
 * Notifications — a nudge the moment something happens to *you*, as opposed to
 * the once-a-day digest in ./digest.ts. Each one is a line in the bell, and a
 * phone push for people who have push on.
 *
 * Design rules, learned from apps that buzz too much:
 *  - Never notify someone about their own action.
 *  - Only notify people with a direct stake (assignee, the person sent back to).
 *  - Respect `eventPush`, which is separate from the digest's `push` switch. It
 *    only quiets the phone; the bell keeps the line.
 *  - Never let a failed send break the mutation that triggered it — these are
 *    fire-and-forget from the data layer's point of view.
 */
import 'server-only';
import { and, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import { db } from '@/db';
import { users, notificationPrefs } from '@/db/schema';
import { sendPushToUser, pushConfigured } from './push';
import { notificationLink, saveNotifications, type NotificationSource } from '@/lib/data/notifications';
import { recipientsWith } from '@/lib/data/recipients';
import { emitEvent } from './webhooks';

/** Everyone named who still exists, is active and isn't the person who caused the event. */
async function reachable(userIds: string[], exceptUserId: string | null): Promise<string[]> {
  const unique = [...new Set(userIds.filter(Boolean))].filter((id) => id !== exceptUserId);
  if (!unique.length) return [];
  const active = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        inArray(users.id, unique),
        eq(users.active, true),
        or(isNull(users.accessExpiresAt), gt(users.accessExpiresAt, Date.now())),
      ),
    );
  return active.map((u) => u.id);
}

/** Of these people, the ones who turned "Push as things happen" off. No prefs row means it's on. */
async function pushOptOuts(userIds: string[]): Promise<Set<string>> {
  const rows = await db
    .select({ userId: notificationPrefs.userId })
    .from(notificationPrefs)
    .where(and(inArray(notificationPrefs.userId, userIds), eq(notificationPrefs.eventPush, false)));
  return new Set(rows.map((r) => r.userId));
}

/**
 * Tells everyone in `userIds` except `exceptUserId` (normally the actor): a line
 * in their bell always, and a phone push if they have that on. The push opens
 * through the bell's link, so opening it marks the line read. Returns who was
 * told. Swallows errors: a notification must never fail the write that caused it.
 */
async function notify(
  userIds: string[],
  exceptUserId: string | null,
  payload: { title: string; body: string; url?: string },
  source?: NotificationSource,
): Promise<string[]> {
  try {
    const targets = await reachable(userIds, exceptUserId);
    if (!targets.length) return [];
    const rows = await saveNotifications(targets, payload, source);
    if (pushConfigured()) {
      const optedOut = await pushOptOuts(targets);
      await Promise.all(
        rows.filter((r) => !optedOut.has(r.userId)).map((r) => sendPushToUser(r.userId, { title: r.title, body: r.body, url: notificationLink(r) })),
      );
    }
    return targets;
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[events] notification failed', e);
    return [];
  }
}

/** Someone tagged you in a note or a request reply. Returns who was told (never the author). */
export async function notifyTagged(
  author: { id: string; name: string },
  userIds: string[],
  d: { on: string; text: string; href: string } & NotificationSource,
): Promise<string[]> {
  return notify(
    userIds,
    author.id,
    { title: `${author.name} tagged you on ${d.on}`, body: d.text.trim().slice(0, 140), url: d.href },
    { sourceType: d.sourceType, sourceId: d.sourceId },
  );
}

/** Someone put you on a chore or task you weren't on before. */
export async function pushAssigned(
  actorId: string,
  userIds: string[],
  what: 'chore' | 'task',
  title: string,
  url: string,
): Promise<void> {
  await notify(userIds, actorId, {
    title: what === 'chore' ? 'New chore for you' : 'New task for you',
    body: title,
    url,
  });
}

/** A manager sent your completed work back for a redo. */
export async function pushSentBack(
  actorId: string,
  workerId: string | null,
  title: string,
  url: string,
  reason?: string,
): Promise<void> {
  if (!workerId) return;
  await notify([workerId], actorId, {
    title: 'Work sent back',
    body: reason ? `${title} — ${reason}` : title,
    url,
  });
}

/** An open item was claimed — the people already on it should know. */
export async function pushClaimed(
  actorId: string,
  actorName: string,
  otherUserIds: string[],
  title: string,
  url: string,
): Promise<void> {
  await notify(otherUserIds, actorId, {
    title: 'Someone joined your job',
    body: `${actorName} picked up ${title}`,
    url,
  });
}

/** Someone got an account by signing in; the people who set roles should know. */
export async function pushNewPerson(newUserId: string, name: string, roleLabel: string): Promise<void> {
  const ids = (await recipientsWith('people.manage')).map((p) => p.id);
  await notify(ids, newUserId, { title: 'New person on the farm app', body: `${name} joined as ${roleLabel}. Tap to change what they can do.`, url: '/people' });
}

/** A supply crossed its reorder point — managers need to know to restock. */
export async function pushLowStock(actorId: string, itemName: string, qty: number, unit: string): Promise<void> {
  const ids = (await recipientsWith('supplies.manage')).map((m) => m.id);
  await emitEvent('stock.low', { title: 'Running low', body: `${itemName} is down to ${qty} ${unit}`, url: '/more/supplies' });
  await notify(ids, actorId, {
    title: 'Running low',
    body: `${itemName} is down to ${qty} ${unit}`,
    url: '/more/supplies',
  });
}

/** Maintenance requests: a new one, a status change, or a reply. */
export async function pushRequest(
  actorId: string,
  userIds: string[],
  payload: { title: string; body: string; url: string },
): Promise<void> {
  await notify(userIds, actorId, payload);
}

/** A plain notification to a set of people (the push honours each person's switch). */
export async function pushToPeople(userIds: string[], payload: { title: string; body: string; url?: string }, exceptUserId: string | null = null): Promise<void> {
  await notify([...new Set(userIds)], exceptUserId, payload);
}

/** Upkeep that has just come due, as one summary push. */
export async function pushUpkeepDue(userIds: string[], names: string[]): Promise<void> {
  if (!names.length) return;
  await notify(userIds, null, {
    title: names.length === 1 ? 'Upkeep due' : `${names.length} upkeep items due`,
    body: names.slice(0, 4).join(', ') + (names.length > 4 ? ` +${names.length - 4} more` : ''),
    url: '/maintenance',
  });
}
