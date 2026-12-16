// One home for how Forge shows dates (fix item 53). Lists show relative times ("2 h ago");
// anything older than a week, or any absolute date, shows without seconds. Pages switch to
// these instead of their own date-fns / hand-rolled copies.

type DateInput = string | number | Date | null | undefined;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

function toDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

/** "Dec 3" this year, "Dec 3, 2025" another year. */
export function formatDay(value: DateInput, now: Date = new Date()): string {
  const d = toDate(value);
  if (!d) return '';
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** "Dec 3, 2:05 PM" (year added when not this year). Never seconds. */
export function formatDateTime(value: DateInput, now: Date = new Date()): string {
  const d = toDate(value);
  if (!d) return '';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/**
 * Relative time for lists: "just now", "5 min ago", "2 h ago", "3 d ago"; older than a week
 * falls back to the day ("Dec 3"). Future times read "in 5 min" / "in 2 h" / "in 3 d".
 * Returns '' for a missing or invalid date so callers can render nothing.
 */
export function formatRelative(value: DateInput, now: Date = new Date()): string {
  const d = toDate(value);
  if (!d) return '';
  const diff = now.getTime() - d.getTime();
  const abs = Math.abs(diff);
  if (abs < MINUTE) return 'just now';
  if (abs >= WEEK) return formatDay(d, now);
  const amount =
    abs < HOUR
      ? `${Math.floor(abs / MINUTE)} min`
      : abs < DAY
        ? `${Math.floor(abs / HOUR)} h`
        : `${Math.floor(abs / DAY)} d`;
  return diff >= 0 ? `${amount} ago` : `in ${amount}`;
}
