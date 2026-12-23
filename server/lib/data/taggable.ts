/**
 * Who can be @tagged on a piece of work: people on the farm who can see it.
 * The same list drives the name picker, the highlighting and who gets told,
 * so tagging can't point someone at work that's hidden from them.
 */
import 'server-only';
import type { Mentionable } from '@/lib/domain/mentions';
import { canSeeWork, type WorkItem } from '@/lib/domain/scope';
import { recipientsWith } from './recipients';
import { assertWorkVisible, type WorkRef } from './work-access';

const byName = (a: Mentionable, b: Mentionable) => a.name.localeCompare(b.name);

export async function taggableOn(kind: WorkRef, id: string): Promise<Mentionable[]> {
  const people = await recipientsWith('farm.view');
  const sees = await Promise.all(people.map((p) => assertWorkVisible(p, kind, id).then(() => true, () => false)));
  return people.filter((_, i) => sees[i]).map((p) => ({ id: p.id, name: p.name })).sort(byName);
}

/** The same for a page of tasks, without asking the database once per person and task. */
export async function taggableOnTasks(tasks: (WorkItem & { id: string })[]): Promise<Record<string, Mentionable[]>> {
  if (!tasks.length) return {};
  const people = (await recipientsWith('farm.view')).sort(byName);
  return Object.fromEntries(tasks.map((t) => [t.id, people.filter((p) => canSeeWork(p, t)).map((p) => ({ id: p.id, name: p.name }))]));
}
