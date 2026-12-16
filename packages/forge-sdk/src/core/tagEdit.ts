/**
 * Tag editing rules shared by web and phone (F-03, AC-10, AC-11). They mirror the
 * server's TagService: names are trimmed, 1-64 characters, at most 32 per item, and
 * compared without case (the spelling already in the list is kept).
 */

export const MAX_TAG_LENGTH = 64;
export const MAX_TAGS_PER_ITEM = 32;

export function sameTag(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function hasTag(tags: readonly string[], name: string): boolean {
  return tags.some((t) => sameTag(t, name));
}

/**
 * Add what was typed: commas split it into several names. Blank, too long and
 * duplicate names are skipped; stops at the per-item limit.
 */
export function addTags(tags: readonly string[], typed: string): string[] {
  const out = [...tags];
  for (const raw of typed.split(',')) {
    const name = raw.trim();
    if (!name || name.length > MAX_TAG_LENGTH || hasTag(out, name)) continue;
    if (out.length >= MAX_TAGS_PER_ITEM) break;
    out.push(name);
  }
  return out;
}

export function removeTag(tags: readonly string[], name: string): string[] {
  return tags.filter((t) => !sameTag(t, name));
}

/** Add the tag when missing, remove it when present (filter chips). */
export function toggleTag(tags: readonly string[], name: string): string[] {
  return hasTag(tags, name) ? removeTag(tags, name) : addTags(tags, name);
}

/** Why the typed text cannot be added, or null. */
export function tagInputError(tags: readonly string[], typed: string): string | null {
  const names = typed.split(',').map((s) => s.trim()).filter(Boolean);
  if (names.some((n) => n.length > MAX_TAG_LENGTH)) return `Tags are at most ${MAX_TAG_LENGTH} characters`;
  if (names.some((n) => !hasTag(tags, n)) && tags.length >= MAX_TAGS_PER_ITEM) {
    return `At most ${MAX_TAGS_PER_ITEM} tags`;
  }
  return null;
}

/** Known tags that start with (then contain) the typed text, not already picked. */
export function suggestTags(
  known: readonly string[],
  picked: readonly string[],
  typed: string,
  limit = 8,
): string[] {
  const q = typed.trim().toLowerCase();
  const free = known.filter((k) => !hasTag(picked, k));
  if (!q) return free.slice(0, limit);
  const starts = free.filter((k) => k.toLowerCase().startsWith(q));
  const contains = free.filter((k) => !k.toLowerCase().startsWith(q) && k.toLowerCase().includes(q));
  return [...starts, ...contains].slice(0, limit);
}
