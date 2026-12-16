import { localDateKey } from '@forge/sdk';
import type { Todo } from '@forge/sdk';

/** Tailwind `2xl`: the column only exists at 1536 px and up (AC-123, AC-126). */
export const MY_DAY_QUERY = '(min-width: 1536px)';
export const MY_DAY_COLLAPSED_KEY = 'myday_collapsed';
const DAY_MS = 86_400_000;

/** Local midnight today to local midnight the day after tomorrow, as UTC ISO strings. */
export function myDayWindow(now: Date): { from: string; to: string; todayKey: string; tomorrowKey: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
  return {
    from: start.toISOString(),
    to: end.toISOString(),
    todayKey: localDateKey(start.toISOString()),
    tomorrowKey: localDateKey(tomorrow.toISOString()),
  };
}

/** Whole days a to-do has sat untouched ("6d" badge on stale items). */
export function todoAgeDays(t: Pick<Todo, 'createdAt' | 'updatedAt'>, now: Date): number {
  const ms = Date.parse(t.updatedAt ?? t.createdAt);
  return Number.isNaN(ms) ? 0 : Math.max(0, Math.floor((now.getTime() - ms) / DAY_MS));
}

