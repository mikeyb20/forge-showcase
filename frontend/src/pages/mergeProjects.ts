/**
 * Add `incoming` to `list` keeping one row per id (fix item 66). The API never returns a
 * project twice (checked: one row per project, keyset cursor); repeats came from the page
 * appending a "Load more" answer twice or a just-added project that the next page also held.
 * A newer copy replaces the old one in place.
 */
export function mergeProjects<T extends { id: number }>(list: readonly T[], incoming: readonly T[], where: 'start' | 'end'): T[] {
  const fresh = new Map(incoming.map((p) => [p.id, p]));
  const kept = list.map((p) => fresh.get(p.id) ?? p);
  const seen = new Set(kept.map((p) => p.id));
  const added: T[] = [];
  for (const p of incoming) {
    if (!seen.has(p.id)) {
      seen.add(p.id);
      added.push(p);
    }
  }
  return where === 'start' ? [...added, ...kept] : [...kept, ...added];
}
