import type { EventInstance } from '../types/event.ts';

// Pure calendar date-math shared by the web (chunk 70a) and mobile (70b) calendars.
// No React, no I/O. Mirrors the core/photoTimeline.ts precedent.

export interface MonthCell {
  key: string; // 'YYYY-MM-DD'
  day: number; // 1..31
  inMonth: boolean; // false for leading/trailing days of adjacent months
  isToday: boolean;
}

export interface DayGroup {
  key: string; // 'YYYY-MM-DD'
  label: string; // 'June 2, 2026'
  items: EventInstance[];
}

export type Weekday = 'SU' | 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA';

export interface RRuleParts {
  freq: 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';
  interval: number; // >= 1
  byDay: Weekday[]; // weekly only
  ends: 'never' | 'until' | 'count';
  until: string | null; // 'YYYY-MM-DD'
  count: number | null;
}

const DAY_MS = 86_400_000;
const WEEKDAYS: Weekday[] = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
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

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function utcKey(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

// 6×7 grid (always 42 cells) for the given 1-based month. The grid holds calendar dates, so the
// math is done in UTC (tz-agnostic — these are dates, not instants). weekStartsOn: 0=Sun..6=Sat
// (default 1=Mon, matching the chunk-68 WKST). todayKey marks "today" deterministically.
export function monthMatrix(
  year: number,
  month: number,
  weekStartsOn = 1,
  todayKey = '',
): MonthCell[] {
  const first = Date.UTC(year, month - 1, 1);
  const firstWd = new Date(first).getUTCDay(); // 0..6
  const lead = (firstWd - weekStartsOn + 7) % 7;
  const start = first - lead * DAY_MS;
  const cells: MonthCell[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start + i * DAY_MS);
    const key = utcKey(d);
    cells.push({
      key,
      day: d.getUTCDate(),
      inMonth: d.getUTCMonth() + 1 === month,
      isToday: key === todayKey,
    });
  }
  return cells;
}

// 'YYYY-MM-DD' (browser-local) for a UTC ISO instant — where the instance lands on the grid.
export function localDateKey(isoUtc: string): string {
  const d = new Date(isoUtc);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// IANA zone of this device/browser, for new events (the server stores local time + zone).
// Falls back to 'UTC' where Intl cannot say.
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

// 'h:mm AM' style local time label for an instant (all-day events use a flag, not this).
export function localTimeLabel(isoUtc: string): string {
  const d = new Date(isoUtc);
  const h = d.getHours();
  const m = d.getMinutes();
  const period = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${pad(m)} ${period}`;
}

// Human label for a 'YYYY-MM-DD' key, e.g. 'June 2, 2026' (photoTimeline.formatDateLabel shape).
export function formatDayLabel(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  const validParts = Boolean(y && d);
  const validMonth = m !== undefined && m >= 1 && m <= 12;
  if (!validParts || !validMonth) return key;
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

// Group instances by their local day, ascending; items within a day sorted by startUtc.
export function groupInstancesByDay(instances: EventInstance[]): DayGroup[] {
  const map = new Map<string, EventInstance[]>();
  for (const inst of instances) {
    const key = localDateKey(inst.startUtc);
    const bucket = map.get(key);
    if (bucket) bucket.push(inst);
    else map.set(key, [inst]);
  }
  return [...map.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, items]) => ({
      key,
      label: formatDayLabel(key),
      items: items.sort((a, b) => a.startUtc.localeCompare(b.startUtc)),
    }));
}

// UTC [from,to) window over the *visible* month grid (first cell midnight, last cell +1 day),
// to feed eventsApi.instances. Returns ISO-8601-Z strings.
export function monthRangeUtc(
  year: number,
  month: number,
  weekStartsOn = 1,
): { fromUtc: string; toUtc: string } {
  const cells = monthMatrix(year, month, weekStartsOn);
  const fromUtc = new Date(`${cells[0]!.key}T00:00:00`).toISOString(); // local midnight -> UTC
  const toD = new Date(`${cells[41]!.key}T00:00:00`);
  toD.setDate(toD.getDate() + 1);
  return { fromUtc, toUtc: toD.toISOString() };
}

// RRULE subset <-> editor parts. buildRRule returns null for freq:'none'. Mirrors the chunk-68
// parser so the server round-trips (FREQ;INTERVAL;BYDAY for weekly;COUNT|UNTIL=YYYYMMDD).
export function buildRRule(parts: RRuleParts): string | null {
  if (parts.freq === 'none') return null;
  const out = [`FREQ=${parts.freq.toUpperCase()}`];
  if (parts.interval > 1) out.push(`INTERVAL=${parts.interval}`);
  if (parts.freq === 'weekly' && parts.byDay.length) out.push(`BYDAY=${parts.byDay.join(',')}`);
  if (parts.ends === 'count' && parts.count) out.push(`COUNT=${parts.count}`);
  else if (parts.ends === 'until' && parts.until) {
    out.push(`UNTIL=${parts.until.replace(/-/g, '')}`);
  }
  return out.join(';');
}

function emptyParts(): RRuleParts {
  return { freq: 'none', interval: 1, byDay: [], ends: 'never', until: null, count: null };
}

const FREQ_VALUES = ['daily', 'weekly', 'monthly', 'yearly'] as const;

function parseByDay(val: string): Weekday[] {
  return val
    .split(',')
    .map((d) => d.trim().toUpperCase())
    .filter((d): d is Weekday => (WEEKDAYS as string[]).includes(d));
}

// 'YYYYMMDD' or 'YYYYMMDDTHHMMSSZ' -> 'YYYY-MM-DD' (null if it doesn't start with a date).
function parseUntil(val: string): string | null {
  const m = val.match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

// Apply a single 'KEY=VALUE' RRULE token to the accumulating parts (mutates).
function applyRRuleToken(parts: RRuleParts, key: string, val: string): void {
  if (key === 'FREQ') {
    const f = val.toLowerCase();
    if ((FREQ_VALUES as readonly string[]).includes(f)) parts.freq = f as RRuleParts['freq'];
  } else if (key === 'INTERVAL') {
    const n = parseInt(val, 10);
    if (n >= 1) parts.interval = n;
  } else if (key === 'BYDAY') {
    parts.byDay = parseByDay(val);
  } else if (key === 'COUNT') {
    const n = parseInt(val, 10);
    if (n >= 1) {
      parts.count = n;
      parts.ends = 'count';
    }
  } else if (key === 'UNTIL') {
    const until = parseUntil(val);
    if (until) {
      parts.until = until;
      parts.ends = 'until';
    }
  }
}

// Inverse of buildRRule; tolerant of null / unknown tokens (defaults gracefully).
export function parseRRuleParts(rrule: string | null): RRuleParts {
  const parts = emptyParts();
  if (!rrule) return parts;
  for (const tok of rrule.split(';')) {
    const [rawKey, rawVal] = tok.split('=');
    applyRRuleToken(parts, (rawKey ?? '').trim().toUpperCase(), (rawVal ?? '').trim());
  }
  return parts;
}
