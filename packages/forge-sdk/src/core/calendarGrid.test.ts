// Pin TZ so the *-local helpers (localDateKey/localTimeLabel/monthRangeUtc) are deterministic
// across machines. Must be set before any Date is constructed below. The pure grid/RRULE tests
// are TZ-independent.
declare const process: { env: Record<string, string | undefined> }; // no @types/node in the SDK
process.env.TZ = 'America/New_York';

import { describe, expect, test } from 'vitest';
import {
  monthMatrix,
  localDateKey,
  localTimeLabel,
  deviceTimeZone,
  formatDayLabel,
  groupInstancesByDay,
  monthRangeUtc,
  buildRRule,
  parseRRuleParts,
  type RRuleParts,
} from './calendarGrid.ts';
import type { EventInstance } from '../types/event.ts';

function inst(startUtc: string, eventId = 1, title = 'E'): EventInstance {
  return {
    eventId,
    startUtc,
    endUtc: startUtc,
    title,
    description: '',
    allDay: false,
    rrule: null,
  };
}

describe('monthMatrix', () => {
  test('always returns 42 cells', () => {
    expect(monthMatrix(2026, 6).length).toBe(42);
    expect(monthMatrix(2024, 2).length).toBe(42);
  });

  test('June 2026 (Mon start) — first cell is 2026-06-01, July days are out-of-month', () => {
    const cells = monthMatrix(2026, 6, 1);
    expect(cells[0]!.key).toBe('2026-06-01');
    expect(cells[0]!.inMonth).toBe(true);
    // June has 30 days, so cell index 30 is July 1 (out of month)
    expect(cells[30]!.key).toBe('2026-07-01');
    expect(cells[30]!.inMonth).toBe(false);
  });

  test('leap February 2024 includes the 29th, in-month', () => {
    const cells = monthMatrix(2024, 2, 1);
    const feb29 = cells.find((c) => c.key === '2024-02-29');
    expect(feb29).toBeDefined();
    expect(feb29?.inMonth).toBe(true);
  });

  test('weekStartsOn=0 (Sunday) shifts the lead', () => {
    const cells = monthMatrix(2026, 6, 0);
    expect(cells[0]!.key).toBe('2026-05-31'); // Sunday before Mon June 1
    expect(cells[0]!.inMonth).toBe(false);
  });

  test('todayKey marks exactly one cell', () => {
    const cells = monthMatrix(2026, 6, 1, '2026-06-15');
    const today = cells.filter((c) => c.isToday);
    expect(today.length).toBe(1);
    expect(today[0]!.key).toBe('2026-06-15');
  });
});

describe('localDateKey / localTimeLabel (TZ=America/New_York)', () => {
  test('UTC instant maps to local Y-M-D (crosses midnight)', () => {
    // 02:00Z on Jun 2 is 22:00 EDT on Jun 1
    expect(localDateKey('2026-06-02T02:00:00.000Z')).toBe('2026-06-01');
  });

  test('formats hour:minute am/pm', () => {
    expect(localTimeLabel('2026-06-02T14:30:00.000Z')).toBe('10:30 AM'); // EDT
    expect(localTimeLabel('2026-06-02T04:00:00.000Z')).toBe('12:00 AM'); // midnight EDT
  });
});

describe('deviceTimeZone', () => {
  test('returns the pinned IANA zone', () => {
    expect(deviceTimeZone()).toBe('America/New_York');
  });
});

describe('formatDayLabel', () => {
  test('human-readable label', () => {
    expect(formatDayLabel('2026-06-02')).toBe('June 2, 2026');
  });
});

describe('groupInstancesByDay', () => {
  test('groups by local day and sorts within a day by startUtc', () => {
    const groups = groupInstancesByDay([
      inst('2026-06-02T18:00:00.000Z', 1, 'late'),
      inst('2026-06-02T14:00:00.000Z', 2, 'early'),
    ]);
    expect(groups.length).toBe(1);
    expect(groups[0]!.items.map((i) => i.title)).toEqual(['early', 'late']);
  });

  test('empty input yields empty output', () => {
    expect(groupInstancesByDay([])).toEqual([]);
  });
});

describe('monthRangeUtc', () => {
  test('spans the visible grid (first cell midnight → last cell +1 day)', () => {
    const { fromUtc, toUtc } = monthRangeUtc(2026, 6, 1);
    // 2026-06-01 local midnight (EDT, UTC-4) = 04:00Z
    expect(fromUtc).toBe('2026-06-01T04:00:00.000Z');
    // last cell 2026-07-12, +1 day = 2026-07-13 local midnight = 04:00Z
    expect(toUtc).toBe('2026-07-13T04:00:00.000Z');
  });
});

describe('buildRRule', () => {
  test('freq none returns null', () => {
    expect(buildRRule({ ...base(), freq: 'none' })).toBeNull();
  });

  test('weekly with BYDAY and interval', () => {
    expect(
      buildRRule({ ...base(), freq: 'weekly', interval: 2, byDay: ['MO', 'WE'] }),
    ).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE');
  });

  test('ends=count appends COUNT', () => {
    expect(buildRRule({ ...base(), freq: 'daily', ends: 'count', count: 5 })).toBe(
      'FREQ=DAILY;COUNT=5',
    );
  });

  test('ends=until appends UNTIL with dashes stripped', () => {
    expect(buildRRule({ ...base(), freq: 'daily', ends: 'until', until: '2026-12-31' })).toBe(
      'FREQ=DAILY;UNTIL=20261231',
    );
  });

  test('monthly / yearly with interval', () => {
    expect(buildRRule({ ...base(), freq: 'monthly' })).toBe('FREQ=MONTHLY');
    expect(buildRRule({ ...base(), freq: 'yearly', interval: 3 })).toBe('FREQ=YEARLY;INTERVAL=3');
  });
});

describe('parseRRuleParts', () => {
  test('null / garbage defaults to freq:none', () => {
    expect(parseRRuleParts(null)).toEqual(base());
    const p = parseRRuleParts('FREQ=BOGUS;NONSENSE=1');
    expect(p.freq).toBe('none');
  });

  test('round-trips build(parse) for each freq', () => {
    const samples: RRuleParts[] = [
      { freq: 'daily', interval: 1, byDay: [], ends: 'never', until: null, count: null },
      { freq: 'weekly', interval: 2, byDay: ['MO', 'WE'], ends: 'count', count: 5, until: null },
      { freq: 'monthly', interval: 1, byDay: [], ends: 'until', until: '2026-12-31', count: null },
      { freq: 'yearly', interval: 3, byDay: [], ends: 'never', until: null, count: null },
    ];
    for (const parts of samples) {
      const rrule = buildRRule(parts);
      expect(parseRRuleParts(rrule)).toEqual(parts);
    }
  });
});

function base(): RRuleParts {
  return { freq: 'none', interval: 1, byDay: [], ends: 'never', until: null, count: null };
}
