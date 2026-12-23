/**
 * Maintenance requests: renters (and anyone on the farm) report what needs
 * fixing; people with requests.manage triage and close them. Everyone sees
 * their own requests; managers see all.
 */
import 'server-only';
import { desc, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { maintenanceRequests, rentalUnits, requestComments, users, type RequestStatus } from '@/db/schema';
import type { SessionUser } from '@/lib/auth/session';
import { can } from '@/lib/domain/permissions';
import { uid } from '@/lib/ids';
import { publishChange } from '@/lib/realtime/bus';
import { pushRequest } from '@/lib/notify/events';
import { emitEvent } from '@/lib/notify/webhooks';
import { recipientsWith } from './recipients';
import { assertOwnUpload } from './attachment-access';
import { logActivity } from './activity';
import { DataError } from './errors';
import { activeLeaseFor } from './rentals';
import { findMentions, type Mentionable } from '@/lib/domain/mentions';
import { notifyTagged } from './notifications';

export const REQUEST_STATUS_LABEL: Record<RequestStatus, string> = {
  open: 'Open',
  in_progress: 'Being worked on',
  done: 'Done',
  declined: 'Declined',
};

export type RequestRow = typeof maintenanceRequests.$inferSelect & { createdByName: string; unitName: string | null };
export type RequestComment = { id: string; userId: string | null; userName: string; body: string; ts: number };

function seesAll(user: SessionUser) {
  return can(user, 'requests.manage');
}

async function withNames(rows: (typeof maintenanceRequests.$inferSelect)[]): Promise<RequestRow[]> {
  const ids = [...new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x))];
  const names = ids.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)) : [];
  const nameById = new Map(names.map((n) => [n.id, n.name]));
  const unitIds = [...new Set(rows.map((r) => r.unitId).filter((x): x is string => !!x))];
  const units = unitIds.length ? await db.select({ id: rentalUnits.id, name: rentalUnits.name }).from(rentalUnits).where(inArray(rentalUnits.id, unitIds)) : [];
  const unitById = new Map(units.map((u) => [u.id, u.name]));
  return rows.map((r) => ({ ...r, createdByName: (r.createdBy && nameById.get(r.createdBy)) || 'Someone', unitName: (r.unitId && unitById.get(r.unitId)) || null }));
}

export async function listRequests(viewer: SessionUser): Promise<RequestRow[]> {
  const rows = seesAll(viewer)
    ? await db.select().from(maintenanceRequests).orderBy(desc(maintenanceRequests.updatedAt))
    : await db.select().from(maintenanceRequests).where(eq(maintenanceRequests.createdBy, viewer.id)).orderBy(desc(maintenanceRequests.updatedAt));
  return withNames(rows);
}

/** Open requests count, for managers' badges. */
export async function openRequestCount(): Promise<number> {
  const rows = await db.select({ status: maintenanceRequests.status }).from(maintenanceRequests);
  return rows.filter((r) => r.status === 'open').length;
}

export async function requestForViewer(
  viewer: SessionUser,
  id: string,
): Promise<{ request: RequestRow; comments: RequestComment[] } | null> {
  const rows = await db.select().from(maintenanceRequests).where(eq(maintenanceRequests.id, id)).limit(1);
  const r = rows[0];
  if (!r || (!seesAll(viewer) && r.createdBy !== viewer.id)) return null;
  const comments = await db
    .select({ id: requestComments.id, userId: requestComments.userId, userName: users.name, body: requestComments.body, ts: requestComments.ts })
    .from(requestComments)
    .leftJoin(users, eq(users.id, requestComments.userId))
    .where(eq(requestComments.requestId, id))
    .orderBy(requestComments.ts);
  return {
    request: (await withNames([r]))[0],
    comments: comments.map((c) => ({ ...c, userName: c.userName ?? 'Someone' })),
  };
}

export async function createRequest(
  user: SessionUser,
  data: { title: string; details?: string; urgent?: boolean; photoId?: string | null },
): Promise<string> {
  if (!can(user, 'requests.create')) throw new DataError('You can’t send requests.', 403);
  const title = data.title.trim();
  if (!title) throw new DataError('Say briefly what needs fixing.', 400);
  await assertOwnUpload(user, data.photoId);
  const id = uid('rq');
  // A tenant's request is about their place.
  const lease = await activeLeaseFor(user.id);
  await db.insert(maintenanceRequests).values({
    id,
    createdBy: user.id,
    unitId: lease?.unitId ?? null,
    title,
    details: (data.details || '').trim(),
    urgent: !!data.urgent,
    photoId: data.photoId || null,
  });
  await logActivity(user.id, `sent a maintenance request: "${title}"`, { audience: 'requests.manage', href: `/requests/${id}` });
  const managers = (await recipientsWith('requests.manage')).map((m) => m.id);
  // The sender's name stays on the farm; an outside service gets the request itself.
  await emitEvent('request.new', { title: data.urgent ? 'Urgent request' : 'New request', body: title, url: `/requests/${id}` });
  await pushRequest(user.id, managers, {
    title: data.urgent ? 'Urgent request' : 'New request',
    body: `${user.name}: ${title}`,
    url: `/requests/${id}`,
  });
  publishChange('request');
  return id;
}

export async function setRequestStatus(user: SessionUser, id: string, status: RequestStatus, note?: string): Promise<void> {
  if (!seesAll(user)) throw new DataError('Only people who handle requests can change their status.', 403);
  const found = await requestForViewer(user, id);
  if (!found) throw new DataError('No such request.', 404);
  const now = Date.now();
  const text = `${REQUEST_STATUS_LABEL[status]}${note?.trim() ? ` — ${note.trim()}` : ''}`;
  const commentId = uid('rc');
  await db.batch([
    db.update(maintenanceRequests).set({ status, updatedAt: now }).where(eq(maintenanceRequests.id, id)),
    db.insert(requestComments).values({ id: commentId, requestId: id, userId: user.id, body: text, ts: now }),
  ]);
  // The person who asked hears about the new status either way.
  await tagOnRequest(user, found.request, commentId, note ?? '', found.request.createdBy ? [found.request.createdBy] : []);
  if (found.request.createdBy) {
    await pushRequest(user.id, [found.request.createdBy], {
      title: `Request: ${REQUEST_STATUS_LABEL[status]}`,
      body: `${found.request.title}${note?.trim() ? ` — ${note.trim()}` : ''}`,
      url: `/requests/${id}`,
    });
  }
  publishChange('request');
}

export async function addRequestComment(user: SessionUser, id: string, body: string): Promise<void> {
  const found = await requestForViewer(user, id);
  if (!found) throw new DataError('No such request.', 404);
  const text = body.trim();
  if (!text) throw new DataError('Write something first.', 400);
  const now = Date.now();
  const commentId = uid('rc');
  await db.batch([
    db.insert(requestComments).values({ id: commentId, requestId: id, userId: user.id, body: text, ts: now }),
    db.update(maintenanceRequests).set({ updatedAt: now }).where(eq(maintenanceRequests.id, id)),
  ]);
  // Tell the other side: the person who asked, or the people who handle it.
  const to =
    found.request.createdBy === user.id
      ? (await recipientsWith('requests.manage')).map((m) => m.id)
      : [found.request.createdBy].filter((x): x is string => !!x);
  // A tag reaches its person as "tagged you"; everyone else gets the usual line, never both.
  const tagged = await tagOnRequest(user, found.request, commentId, text);
  await pushRequest(user.id, to.filter((x) => !tagged.includes(x)), { title: 'New reply on a request', body: `${user.name}: ${text.slice(0, 120)}`, url: `/requests/${id}` });
  publishChange('request');
}

/** Who can be tagged on a request: the people who handle requests, and whoever sent it. */
async function taggableOnRequest(r: { createdBy: string | null }): Promise<Mentionable[]> {
  const handlers = (await recipientsWith('requests.manage')).map((p) => ({ id: p.id, name: p.name }));
  if (!r.createdBy || handlers.some((h) => h.id === r.createdBy)) return handlers;
  const sender = (await recipientsWith('requests.create')).find((p) => p.id === r.createdBy);
  return sender ? [...handlers, { id: sender.id, name: sender.name }] : handlers;
}

/**
 * The names the reply box offers. Handlers get everyone who can be tagged; a
 * renter only gets people who have already written on their request, so the
 * box doesn't hand out a list of who works on the farm.
 */
export async function taggableFor(viewer: SessionUser, found: { request: RequestRow; comments: RequestComment[] }): Promise<Mentionable[]> {
  const people = await taggableOnRequest(found.request);
  if (seesAll(viewer)) return people;
  const seen = new Set([viewer.id, ...found.comments.map((c) => c.userId)]);
  return people.filter((p) => seen.has(p.id));
}

/** Tells the people tagged in a reply; returns who they were. `quiet` people get no separate push. */
async function tagOnRequest(author: SessionUser, r: RequestRow, commentId: string, text: string, quiet: string[] = []): Promise<string[]> {
  if (!text.includes('@')) return [];
  const ids = findMentions(text, await taggableOnRequest(r));
  return notifyTagged(author, ids, { on: r.title, text, href: `/requests/${r.id}`, sourceType: 'request_comment', sourceId: commentId }, quiet);
}
