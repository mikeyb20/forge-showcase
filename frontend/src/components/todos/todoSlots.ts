import type { Todo } from '@forge/sdk';

/** Default booking when a to-do is dropped on a day (fix list 33, Michael's pick 4). */
export const DEFAULT_START = '19:00';
export const DEFAULT_END = '20:00';

function localKey(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** "Today 7:00 pm", "Thu Dec 10 7:00 pm": a booked item's day and start time. */
export function slotLabel(t: Pick<Todo, 'scheduledDate' | 'start'>, now: Date = new Date()): string {
  if (!t.scheduledDate) return '';
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const day = t.scheduledDate === localKey(now)
    ? 'Today'
    : t.scheduledDate === localKey(tomorrow)
      ? 'Tomorrow'
      : new Date(`${t.scheduledDate}T12:00:00`).toLocaleDateString('en', {
        weekday: 'short', month: 'short', day: 'numeric',
      });
  return t.start ? `${day} ${timeLabel(t.start)}` : day;
}

/** "19:00" → "7:00 pm". */
export function timeLabel(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  const suffix = h < 12 ? 'am' : 'pm';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

/** An end one hour after `start`, kept inside the day ("23:30" → "23:59"). */
export function endAfter(start: string): string {
  const [h, m] = start.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return DEFAULT_END;
  if (h >= 23) return '23:59';
  return `${String(h + 1).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Drop id of the Calendar page's unbooked list: a booked to-do dropped there is unbooked. */
export const UNBOOKED_DROP_ID = 'todos:unbooked';
/** Drop id of a day cell. */
export const dayDropId = (key: string) => `day:${key}`;

/** What a dragged to-do carries (dnd-kit `data`). */
export interface TodoDragData {
  todo: Todo;
}

/**
 * What dropping a dragged to-do does: on a day, open the time box for that day (book or
 * move); on the unbooked list, unbook a booked one. Anything else does nothing.
 */
export function todoDropAction(
  todo: Todo,
  overId: string | null,
): { kind: 'book'; date: string } | { kind: 'unbook' } | null {
  if (!overId) return null;
  if (overId === UNBOOKED_DROP_ID) return todo.status === 'scheduled' ? { kind: 'unbook' } : null;
  if (overId.startsWith('day:')) {
    const date = overId.slice(4);
    return /^\d{4}-\d{2}-\d{2}$/.test(date) ? { kind: 'book', date } : null;
  }
  return null;
}
