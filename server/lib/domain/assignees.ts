/**
 * How a set of assignees reads in a list row: one name, two joined by "&", and
 * beyond that a lead name plus a count so the line stays short on a phone.
 * Lives here rather than next to the picker because server pages call it, and
 * a server page can't call a function exported from a 'use client' file.
 */
export function assigneeLabel(ids: string[], nameById: Map<string, string>): string {
  const names = ids.map((id) => nameById.get(id)).filter((n): n is string => !!n);
  if (!names.length) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} & ${names[1]}`;
  return `${names[0]} +${names.length - 1}`;
}
