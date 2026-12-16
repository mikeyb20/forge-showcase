import { formatBytes } from '@forge/sdk';
import type { FileSort, Folder } from '@forge/sdk';

/** "12 items · 340 MB" (fix item 63); either half drops out when the server didn't send it. */
export function folderSummary(folder: Pick<Folder, 'item_count' | 'size_bytes'>): string {
  const parts: string[] = [];
  if (typeof folder.item_count === 'number') {
    parts.push(`${folder.item_count} ${folder.item_count === 1 ? 'item' : 'items'}`);
  }
  if (typeof folder.size_bytes === 'number' && folder.size_bytes > 0) {
    parts.push(formatBytes(folder.size_bytes, { maxUnit: 'GB' }));
  }
  return parts.join(' · ');
}

/** Folders are all loaded at once, so they sort here; files are sorted by the server (fix 63). */
export function sortFolders<T extends Folder>(folders: readonly T[], sort: FileSort): T[] {
  const byName = (a: T, b: T) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
  return [...folders].sort((a, b) => {
    if (sort === 'date') return b.created_at.localeCompare(a.created_at) || byName(a, b);
    if (sort === 'size') return (b.size_bytes ?? 0) - (a.size_bytes ?? 0) || byName(a, b);
    return byName(a, b);
  });
}
