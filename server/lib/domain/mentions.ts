/**
 * @tags in notes and comments. "@Sam" or "@Sam Reed" names a person; a first
 * name only counts when exactly one person has it. Pure and client-safe: the
 * server uses it to decide who hears about a tag, screens to highlight it, so
 * what looks tagged is what gets notified.
 */

export type Mentionable = { id: string; name: string };
/** A piece of the text; `ids` is set on the pieces that tag somebody. */
export type MentionPart = { text: string; ids?: string[] };

const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);

/** Does `name` sit at `at` as a whole name ("@Jo" isn't "@Joan", but "@Jo's" is Jo)? */
function nameAt(body: string, at: number, name: string): boolean {
  if (body.slice(at, at + name.length).toLowerCase() !== name.toLowerCase()) return false;
  const rest = body.slice(at + name.length);
  return !/^[\p{L}\p{N}'’-]/u.test(rest) || /^['’]s(?![\p{L}\p{N}])/iu.test(rest);
}

/** Splits text into plain pieces and tags, for finding and for showing them. */
export function splitMentions(body: string, people: Mentionable[]): MentionPart[] {
  const named = people.map((p) => ({ id: p.id, full: p.name.trim() })).filter((p) => p.full);
  const byFirst = new Map<string, string[]>();
  for (const p of named) {
    const first = p.full.split(/\s+/)[0];
    byFirst.set(first.toLowerCase(), [...(byFirst.get(first.toLowerCase()) ?? []), p.id]);
  }
  // Longest first, so "@Sam Reed" isn't taken as just "@Sam". A shared first
  // name is left out: nobody should be told about a tag meant for someone else.
  const names = new Map<string, string[]>();
  for (const [first, ids] of byFirst) if (ids.length === 1) names.set(first, ids);
  const fulls = new Map<string, string[]>();
  for (const p of named) fulls.set(p.full.toLowerCase(), [...(fulls.get(p.full.toLowerCase()) ?? []), p.id]);
  for (const [full, ids] of fulls) names.set(full, ids);
  const ordered = [...names].sort((a, b) => b[0].length - a[0].length);

  const parts: MentionPart[] = [];
  let from = 0;
  for (let i = body.indexOf('@'); i !== -1; i = body.indexOf('@', i + 1)) {
    if (i < from || isWordChar(body[i - 1])) continue; // an email address
    const hit = ordered.find(([name]) => nameAt(body, i + 1, name));
    if (!hit) continue;
    if (i > from) parts.push({ text: body.slice(from, i) });
    from = i + 1 + hit[0].length;
    parts.push({ text: body.slice(i, from), ids: hit[1] });
  }
  if (from < body.length) parts.push({ text: body.slice(from) });
  return parts;
}

/** Everyone tagged in the text, in the order `people` lists them. */
export function findMentions(body: string, people: Mentionable[]): string[] {
  if (!body.includes('@')) return [];
  const found = new Set(splitMentions(body, people).flatMap((p) => p.ids ?? []));
  return people.filter((p) => found.has(p.id)).map((p) => p.id);
}

/** The partial name being typed after an "@" at the end of the text, if any. */
export function mentionQuery(text: string): string | null {
  const m = /(?:^|[\s(])@([\p{L}\p{N}'’-]*(?: [\p{L}\p{N}'’-]*)?)$/u.exec(text);
  return m ? m[1] : null;
}
