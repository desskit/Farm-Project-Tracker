/**
 * Notes — a running logbook attached to a project, task, or asset. Anyone can
 * add a note (optionally with a photo); the author or a manager can delete one.
 * Mirrors the prototype's notes, backed by the `notes` table.
 */
import 'server-only';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { assets, chores, notes, projects, projectTasks, users } from '@/db/schema';
import { uid } from '@/lib/ids';
import { todayISO } from '@/lib/domain/dates';
import type { SessionUser } from '@/lib/auth/session';
import { findMentions } from '@/lib/domain/mentions';
import { notifyTagged } from '@/lib/notify/events';
import { dropNotificationsFor } from './notifications';
import { taggableOn } from './taggable';
import { logActivity } from './activity';
import { publishChange } from '@/lib/realtime/bus';
import { DataError } from './errors';
import { can } from '@/lib/domain/permissions';
import { assertOwnUpload } from './attachment-access';
import { assertWorkVisible } from './work-access';

export type NoteParentType = 'project' | 'task' | 'asset' | 'chore';
export type NoteRow = {
  id: string;
  parentType: NoteParentType;
  parentId: string;
  userId: string | null;
  userName: string;
  date: string;
  ts: number;
  body: string;
  photoId: string | null;
};


export async function listNotes(parentType: NoteParentType, parentId: string): Promise<NoteRow[]> {
  const rows = await db
    .select({
      id: notes.id,
      parentType: notes.parentType,
      parentId: notes.parentId,
      userId: notes.userId,
      userName: users.name,
      date: notes.date,
      ts: notes.ts,
      body: notes.body,
      photoId: notes.photoId,
    })
    .from(notes)
    .leftJoin(users, eq(users.id, notes.userId))
    .where(and(eq(notes.parentType, parentType), eq(notes.parentId, parentId)))
    .orderBy(desc(notes.ts));
  return rows.map((r) => ({ ...r, userName: r.userName ?? 'Someone' }));
}

/**
 * Notes for many parents of the same type in one query, grouped by parent id —
 * used by list views (a project's tasks) that would otherwise fan out.
 */
export async function listNotesForParents(
  parentType: NoteParentType,
  parentIds: string[],
): Promise<Record<string, NoteRow[]>> {
  const out: Record<string, NoteRow[]> = {};
  if (!parentIds.length) return out;
  const rows = await db
    .select({
      id: notes.id,
      parentType: notes.parentType,
      parentId: notes.parentId,
      userId: notes.userId,
      userName: users.name,
      date: notes.date,
      ts: notes.ts,
      body: notes.body,
      photoId: notes.photoId,
    })
    .from(notes)
    .leftJoin(users, eq(users.id, notes.userId))
    .where(and(eq(notes.parentType, parentType), inArray(notes.parentId, parentIds)))
    .orderBy(desc(notes.ts));
  for (const id of parentIds) out[id] = [];
  for (const r of rows) {
    (out[r.parentId] ??= []).push({ ...r, userName: r.userName ?? 'Someone' });
  }
  return out;
}

export async function addNote(
  user: SessionUser,
  data: { parentType: NoteParentType; parentId: string; body?: string; photoId?: string | null },
): Promise<NoteRow> {
  await assertWorkVisible(user, data.parentType, data.parentId);
  await assertOwnUpload(user, data.photoId);
  const body = (data.body || '').trim();
  if (!body && !data.photoId) throw new DataError('Write a note or attach a photo.', 400);
  const id = uid('note');
  await db.insert(notes).values({
    id,
    parentType: data.parentType,
    parentId: data.parentId,
    userId: user.id,
    date: todayISO(),
    body,
    photoId: data.photoId || null,
  });
  await logActivity(user.id, 'added a note');
  publishChange('note');
  await notifyMentions(user, id, data.parentType, data.parentId, body);
  const row = (await listNotes(data.parentType, data.parentId)).find((n) => n.id === id);
  return row!;
}

/** Where a note lives: its page, and what to call it in "Sam tagged you on …". */
async function notePlace(parentType: NoteParentType, parentId: string): Promise<{ href: string; name: string }> {
  if (parentType === 'chore') {
    const [c] = await db.select({ name: chores.name }).from(chores).where(eq(chores.id, parentId)).limit(1);
    return { href: `/chores/${parentId}`, name: c?.name ?? 'a chore' };
  }
  if (parentType === 'project') {
    const [p] = await db.select({ name: projects.name }).from(projects).where(eq(projects.id, parentId)).limit(1);
    return { href: `/projects/${parentId}`, name: p?.name ?? 'a project' };
  }
  if (parentType === 'asset') {
    const [a] = await db.select({ name: assets.name }).from(assets).where(eq(assets.id, parentId)).limit(1);
    return { href: `/maintenance/${parentId}`, name: a?.name ?? 'an asset' };
  }
  const [t] = await db.select({ projectId: projectTasks.projectId, title: projectTasks.title }).from(projectTasks).where(eq(projectTasks.id, parentId)).limit(1);
  return t ? { href: `/projects/${t.projectId}`, name: t.title } : { href: '/projects', name: 'a task' };
}

/** "@Sam" in a note tells Sam, but only if Sam can see the thing the note is on. */
async function notifyMentions(author: SessionUser, noteId: string, parentType: NoteParentType, parentId: string, body: string): Promise<void> {
  if (!body.includes('@')) return;
  const ids = findMentions(body, await taggableOn(parentType, parentId));
  if (!ids.length) return;
  const place = await notePlace(parentType, parentId);
  await notifyTagged(author, ids, { on: place.name, text: body, href: place.href, sourceType: 'note', sourceId: noteId });
}

export async function deleteNote(user: SessionUser, id: string): Promise<void> {
  const rows = await db.select().from(notes).where(eq(notes.id, id)).limit(1);
  const note = rows[0];
  if (!note) throw new DataError('No such note.', 404);
  if (note.userId !== user.id && !can(user, 'work.manage')) {
    throw new DataError('Only the author or a manager can delete this note.', 403);
  }
  await db.delete(notes).where(eq(notes.id, id));
  await dropNotificationsFor('note', id);
  publishChange('note');
}
