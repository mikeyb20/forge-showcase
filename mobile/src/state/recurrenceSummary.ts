import type { RRuleParts } from '@forge/sdk';

const BYDAY_NAMES: Record<string, string> = {
  MO: 'Monday',
  TU: 'Tuesday',
  WE: 'Wednesday',
  TH: 'Thursday',
  FR: 'Friday',
  SA: 'Saturday',
  SU: 'Sunday',
};

/** Human recurrence line for event detail. Day codes are humanized — the raw
 *  RRULE BYDAY codes ("on TH") leaked straight into the UI before. */
export function recurrenceSummary(parts: RRuleParts): string {
  if (parts.freq === 'none') return 'Does not repeat';
  const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[parts.freq];
  const every = parts.interval > 1 ? `every ${parts.interval} ${unit}s` : `every ${unit}`;
  let base = `Repeats ${every}`;
  if (parts.freq === 'weekly' && parts.byDay.length) {
    const names = parts.byDay.map((code) => BYDAY_NAMES[code] ?? code);
    base += ` on ${names.join(', ')}`;
  }
  if (parts.ends === 'count' && parts.count) base += `, ${parts.count} times`;
  else if (parts.ends === 'until' && parts.until) base += `, until ${parts.until}`;
  return base;
}
