/** Activity date ranges (F-25, AC-108). Pure: no clock reads, pass `now`. */
export type ActivityRange = 'today' | '7d' | '30d' | '3m' | '12m' | 'all';

export const ACTIVITY_RANGES: ReadonlyArray<{ value: ActivityRange; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '3m', label: '3 months' },
  { value: '12m', label: '12 months' },
  { value: 'all', label: 'All' },
];

export const DEFAULT_ACTIVITY_RANGE: ActivityRange = '30d';

export const ACTIVITY_RANGE_EMPTY_TEXT = 'No activity in this range';

/**
 * The `from` bound (ISO, UTC) for a range, or undefined for All.
 * Today starts at local midnight; 7/30 days are rolling from `now`;
 * months step back by calendar months (clamped to the month's last day).
 */
export function activityRangeFrom(range: ActivityRange, now: Date): string | undefined {
  switch (range) {
    case 'all':
      return undefined;
    case 'today': {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      return d.toISOString();
    }
    case '7d':
      return new Date(now.getTime() - 7 * 86_400_000).toISOString();
    case '30d':
      return new Date(now.getTime() - 30 * 86_400_000).toISOString();
    case '3m':
      return monthsBack(now, 3).toISOString();
    case '12m':
      return monthsBack(now, 12).toISOString();
  }
}

function monthsBack(now: Date, months: number): Date {
  const y = now.getFullYear();
  const m = now.getMonth() - months;
  const lastDay = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(now.getDate(), lastDay), now.getHours(), now.getMinutes(), now.getSeconds());
}
