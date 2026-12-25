/** @tags: who can be tagged, who hears about it, and the bell that keeps it. */
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { useTestDb, makeUser } from './db';
import type { SessionUser } from '@/lib/auth/session';
import { addChore } from '@/lib/data/chores';
import { addNote, deleteNote } from '@/lib/data/notes';
import { addProject, addTask, projectTasksFor } from '@/lib/data/projects';
import { addRequestComment, createRequest, requestForViewer, setRequestStatus, taggableFor } from '@/lib/data/requests';
import { listNotifications, markRead, notificationLink } from '@/lib/data/notifications';
import { taggableOn, taggableOnTasks } from '@/lib/data/taggable';
import { cleanupAuthTables } from '@/lib/auth/cleanup';
import { splitMentions } from '@/lib/domain/mentions';

const { db, schema } = await useTestDb();
const morgan = await makeUser('manager', 'Morgan Hill');
const sam = await makeUser('worker', 'Sam Reed');
const jo = await makeUser('worker', 'Jo Park');
const rita = await makeUser('renter', 'Rita Moss');
const chore = await addChore(morgan, { name: 'Feed the hens', schedule: { type: 'daily' }, assigneeIds: [sam.id] });
// Being given work also lands in the bell (test/bell.test.ts); these are about tags.
const tags = async (u: SessionUser) => (await listNotifications(u)).filter((n) => n.sourceType !== 'event');
const newTags = async (u: SessionUser) => (await tags(u)).filter((n) => !n.readAt).length;
const names = (list: { name: string }[]) => list.map((p) => p.name);

describe('tags in text', () => {
  const people = [sam, jo];
  it('splits the text without losing any of it', () => {
    const text = 'Hey @sam reed, is it @Jo’s turn? mail jo@Jo.com (@Jo)';
    const parts = splitMentions(text, people);
    expect(parts.map((p) => p.text).join('')).toBe(text);
    expect(parts.filter((p) => p.ids).map((p) => p.text)).toEqual(['@sam reed', '@Jo', '@Jo']);
  });
});

describe('tagging on work', () => {
  it('offers and tells only people who can see it, never the author', async () => {
    expect(names(await taggableOn('chore', chore.id))).toEqual(['Morgan Hill', 'Sam Reed']);
    const note = await addNote(morgan, { parentType: 'chore', parentId: chore.id, body: '@Sam @Jo @Rita @Morgan water is low' });
    const [n] = await tags(sam);
    expect(n).toMatchObject({ title: 'Morgan Hill tagged you on Feed the hens', body: '@Sam @Jo @Rita @Morgan water is low', readAt: null });
    expect(notificationLink(n)).toBe(`/chores/${chore.id}?n=${n.id}#${note.id}`);
    for (const u of [jo, rita, morgan]) expect(await newTags(u)).toBe(0);
  });

  it('is marked read only by its owner, and goes when the note is deleted', async () => {
    const [n] = await tags(sam);
    await markRead(jo.id, n.id);
    await markRead(jo.id, 'all');
    expect(await newTags(sam)).toBe(1);
    await markRead(sam.id, n.id);
    expect(await newTags(sam)).toBe(0);
    await deleteNote(morgan, n.sourceId);
    expect(await tags(sam)).toEqual([]);
  });

  it('is kept for people who turned push off', async () => {
    await db.insert(schema.notificationPrefs).values({ userId: sam.id, eventPush: false });
    await addNote(morgan, { parentType: 'chore', parentId: chore.id, body: '@Sam Reed look' });
    expect(await newTags(sam)).toBe(1);
  });

  it('gives a page of tasks the same answer as asking one by one', async () => {
    const p = await addProject(morgan, { name: 'Barn' });
    await addTask(morgan, p.id, { title: 'Roof', assigneeIds: [jo.id] });
    await addTask(morgan, p.id, { title: 'Paint', open: true });
    const tasks = await projectTasksFor(p.id, morgan);
    const all = await taggableOnTasks(tasks);
    for (const t of tasks) expect(all[t.id]).toEqual(await taggableOn('task', t.id));
    const roof = tasks.find((t) => t.title === 'Roof')!;
    expect(names(all[roof.id])).toEqual(['Jo Park', 'Morgan Hill']);
    await addNote(morgan, { parentType: 'task', parentId: roof.id, body: '@Jo ladder is in the shed' });
    expect((await tags(jo))[0]).toMatchObject({ title: 'Morgan Hill tagged you on Roof', href: `/projects/${p.id}` });
  });
});

describe('tagging on requests', () => {
  it('reaches handlers and the sender, and does not show renters the farm’s people', async () => {
    const id = await createRequest(rita, { title: 'Sink leaking' });
    const as = async (u: typeof rita) => names(await taggableFor(u, (await requestForViewer(u, id))!));
    expect(await as(rita)).toEqual(['Rita Moss']);
    expect(await as(morgan)).toContain('Rita Moss');
    await addRequestComment(morgan, id, '@Rita is it hot or cold? @Sam');
    expect((await tags(rita))[0].title).toBe('Morgan Hill tagged you on Sink leaking');
    expect(await as(rita)).toEqual(['Morgan Hill', 'Rita Moss']);
    await addRequestComment(rita, id, '@Morgan cold');
    expect(await newTags(morgan)).toBe(1);
    await setRequestStatus(morgan, id, 'done', '@Rita all fixed');
    expect(await newTags(rita)).toBe(1); // the status change itself carries the note
    expect((await tags(sam)).some((n) => n.sourceType === 'request_comment')).toBe(false);
  });
});

describe('housekeeping', () => {
  it('drops old read notifications and keeps unread ones', async () => {
    await markRead(rita.id, 'all');
    const long = Date.now() - 40 * 24 * 60 * 60 * 1000;
    await db.update(schema.notifications).set({ readAt: long }).where(eq(schema.notifications.userId, rita.id));
    await db.update(schema.notifications).set({ createdAt: long }).where(eq(schema.notifications.userId, sam.id));
    await cleanupAuthTables();
    expect(await tags(rita)).toEqual([]);
    expect(await newTags(sam)).toBe(1);
  });
});
