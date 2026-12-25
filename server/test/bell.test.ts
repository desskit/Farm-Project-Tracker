/** The bell keeps everything that is sent as an alert, whether or not push is on. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { useTestDb, makeUser } from './db';

const push = vi.hoisted(() => ({ on: false, sent: [] as { userId: string; url?: string }[] }));
vi.mock('@/lib/notify/push', () => ({
  pushConfigured: () => push.on,
  sendPushToUser: async (userId: string, p: { url?: string }) => { push.sent.push({ userId, url: p.url }); },
}));
const { addChore } = await import('@/lib/data/chores');
const { createNotice } = await import('@/lib/data/notices');
const { createRequest, setRequestStatus } = await import('@/lib/data/requests');
const { listNotifications, notificationLink, unreadCount } = await import('@/lib/data/notifications');
const { pushToPeople } = await import('@/lib/notify/events');
const { runRentReminders } = await import('@/lib/notify/rent-reminders');

const { db, schema } = await useTestDb();
const mgr = await makeUser('manager', 'Morgan');
const sam = await makeUser('worker', 'Sam');
const rita = await makeUser('renter', 'Rita');
const titles = async (u: typeof mgr) => (await listNotifications(u)).map((n) => n.title);

beforeEach(async () => {
  push.on = false;
  push.sent = [];
  await db.delete(schema.notifications);
});

describe('the bell', () => {
  it('fills with push not set up at all, and never for your own action', async () => {
    await addChore(mgr, { name: 'Muck out', schedule: { type: 'daily' }, assigneeIds: [sam.id, mgr.id] });
    expect(await titles(sam)).toEqual(['New chore for you']);
    expect(await titles(mgr)).toEqual([]);
    await createNotice(mgr, { title: 'Water off at noon', audience: 'everyone' });
    expect(await titles(rita)).toEqual(['Water off at noon']);
  });

  it('pushes the same line, with a link that marks it read, only to people with push on', async () => {
    push.on = true;
    await db.insert(schema.notificationPrefs).values({ userId: sam.id, eventPush: false });
    await pushToPeople([sam.id, mgr.id], { title: 'Hi', body: '', url: '/more/pay?period=1' });
    expect(await unreadCount(sam)).toBe(1);
    const [n] = await listNotifications(mgr);
    expect(push.sent).toEqual([{ userId: mgr.id, url: `/more/pay?period=1&n=${n.id}` }]);
    expect(notificationLink(n)).toBe(push.sent[0].url);
  });

  it('keeps a burst in order, newest first', async () => {
    for (const title of ['one', 'two', 'three']) {
      await pushToPeople([sam.id], { title, body: '' });
      await new Promise((r) => setTimeout(r, 3));
    }
    expect(await titles(sam)).toEqual(['three', 'two', 'one']);
  });

  it('skips people who have left', async () => {
    const gone = await makeUser('worker', 'Gone');
    await db.update(schema.users).set({ active: false }).where(eq(schema.users.id, gone.id));
    await pushToPeople([gone.id], { title: 'Hi', body: '' });
    expect(await titles(gone)).toEqual([]);
  });

  it('tells a renter about a status change once, even when the note tags them', async () => {
    const id = await createRequest(rita, { title: 'Sink' });
    expect(await titles(mgr)).toEqual(['New request']);
    await setRequestStatus(mgr, id, 'done', '@Rita all fixed');
    expect(await titles(rita)).toEqual(['Request: Done']);
  });

  it('gives a rent reminder once, without email or push', async () => {
    await db.insert(schema.rentCharges).values({ id: 'rc1', userId: rita.id, kind: 'other', label: 'Water', month: '2026-10', amount: 30, dueDate: '2026-10-05' });
    await runRentReminders('2026-10-06');
    await runRentReminders('2026-10-06');
    expect(await titles(rita)).toEqual(['Water overdue']);
  });

  it('waits with the bell line when email is what the person relies on and it fails', async () => {
    await db.insert(schema.rentCharges).values({ id: 'rc2', userId: rita.id, kind: 'other', label: 'Gas', month: '2026-10', amount: 30, dueDate: '2026-10-05' });
    let mailUp = false;
    const told: string[] = [];
    const ch = { emailReady: () => true, pushReady: () => false, sendEmail: async () => mailUp, notify: async (_: string, p: { title: string }) => { told.push(p.title); } };
    await runRentReminders('2026-10-06', ch);
    expect(told).toEqual([]);
    mailUp = true;
    await runRentReminders('2026-10-07', ch);
    expect(told).toEqual(['Gas overdue']);
  });

  it('hides password lines from an admin previewing as someone, like the vault does', async () => {
    await pushToPeople([sam.id], { title: 'A password was shared with you', body: 'Gate', url: '/vault' });
    const preview = { ...sam, previewBy: { id: mgr.id, name: 'Morgan', until: Date.now() + 1000 } };
    expect(await unreadCount(sam)).toBe(1);
    expect(await unreadCount(preview)).toBe(0);
    expect(await listNotifications(preview)).toEqual([]);
  });
});
