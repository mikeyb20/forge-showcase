import type { ImageListItem } from '../types/image.ts';

export interface PhotoDateGroup {
  key: string; // 'YYYY-MM-DD'
  label: string; // 'June 2, 2026'
  items: ImageListItem[];
}

// EXIF capture date if present, else upload date.
export function photoTimestamp(item: ImageListItem): string {
  return item.takenAt ?? item.createdAt;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function formatDateLabel(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  const validParts = Boolean(y && d);
  const validMonth = m !== undefined && m >= 1 && m <= 12;
  if (!validParts || !validMonth) return key;
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

// Group an already-sorted (desc) list into consecutive date sections, order preserved.
export function groupImagesByDate(items: ImageListItem[]): PhotoDateGroup[] {
  const groups: PhotoDateGroup[] = [];
  for (const item of items) {
    const key = photoTimestamp(item).slice(0, 10); // 'YYYY-MM-DD' prefix of ISO string
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, label: formatDateLabel(key), items: [item] });
  }
  return groups;
}
