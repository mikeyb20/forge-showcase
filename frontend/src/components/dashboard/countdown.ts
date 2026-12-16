const DAY_MS = 24 * 60 * 60 * 1000;

/** Parse "YYYY-MM-DD" as a local calendar date (midnight, browser time zone). */
export function parseLocalDate(ymd: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // Reject roll-overs such as 2026-02-31.
  if (d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
  return d;
}

/** Whole calendar days from `now`'s local date to `target` (negative = past).
 *  Compares local midnights and rounds, so a 23 h or 25 h DST day still
 *  counts as one day. */
export function daysUntil(target: Date, now: Date): number {
  const a = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const b = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  return Math.round((b.getTime() - a.getTime()) / DAY_MS);
}

/** "3 days until Trip", "1 day until Trip", "Today: Trip"; null once it has
 *  passed or when unset/invalid. */
export function countdownText(label: string, targetYmd: string, now: Date): string | null {
  const name = label.trim();
  const target = parseLocalDate(targetYmd);
  if (!name || !target) return null;
  const days = daysUntil(target, now);
  if (days < 0) return null;
  if (days === 0) return `Today: ${name}`;
  return `${days} ${days === 1 ? 'day' : 'days'} until ${name}`;
}

/** Milliseconds until the next wall-clock minute starts. */
export function msUntilNextMinute(now: Date): number {
  return 60_000 - (now.getSeconds() * 1000 + now.getMilliseconds());
}
