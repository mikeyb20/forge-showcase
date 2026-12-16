import { describe, expect, test } from 'vitest';
import type { Note } from '../types/note.ts';
import {
  formatLastChecked,
  formatReportDate,
  isImportedNote,
  isReportForDay,
  reportDay,
  reportKindLabel,
  reportNeighbours,
  stripLeadingTitle,
  todaysReport,
} from './reports.ts';

function note(id: number, createdAt: string, extra: Partial<Note> = {}): Note {
  return {
    id, ownerId: 1, title: `R${id}`, bodyMd: '', kind: 'report', state: 'filed', url: null,
    source: 'automation:brief', projectId: null, tags: [], createdAt, updatedAt: createdAt, ...extra,
  };
}

describe('isImportedNote (AC-57)', () => {
  test('automation sources are imported; others are not', () => {
    expect(isImportedNote({ source: 'automation:brief' })).toBe(true);
    expect(isImportedNote({ source: 'web' })).toBe(false);
    expect(isImportedNote({ source: null })).toBe(false);
    expect(isImportedNote({ source: 'xautomation:' })).toBe(false);
  });
});

describe('reportKindLabel', () => {
  test('known kinds and fallback', () => {
    expect(reportKindLabel('automation:brief')).toBe('Daily brief');
    expect(reportKindLabel('automation:weekend-brief')).toBe('Weekend brief');
    expect(reportKindLabel('automation:other')).toBe('Report');
    expect(reportKindLabel(null)).toBe('Report');
  });
});

describe('reportDay / formatReportDate (AC-53)', () => {
  test('Toronto midnight in winter (UTC-5) and summer (UTC-4) keeps the file date', () => {
    expect(reportDay('2026-12-08T05:00:00Z')).toEqual({ year: 2026, month: 12, day: 8 });
    expect(reportDay('2026-07-01T04:00:00Z')).toEqual({ year: 2026, month: 7, day: 1 });
    expect(reportDay('2026-12-08T00:00:00-05:00')).toEqual({ year: 2026, month: 12, day: 8 });
  });
  test('formats weekday and month names', () => {
    expect(formatReportDate('2026-12-08T05:00:00Z')).toBe('Tuesday, December 8, 2026');
    expect(formatReportDate('2027-01-01T05:00:00Z')).toBe('Friday, January 1, 2027');
  });
  test('bad input', () => {
    expect(reportDay('nope')).toBeNull();
    expect(formatReportDate('nope')).toBe('');
  });
});

describe('reportNeighbours (AC-56)', () => {
  const list = [note(3, '2026-12-08T05:00:00Z'), note(2, '2026-12-07T05:00:00Z'), note(1, '2026-12-06T05:00:00Z')];
  test('middle has both', () => {
    const n = reportNeighbours(list, 2);
    expect(n.newer?.id).toBe(3);
    expect(n.older?.id).toBe(1);
  });
  test('ends and missing id', () => {
    expect(reportNeighbours(list, 3).newer).toBeNull();
    expect(reportNeighbours(list, 1).older).toBeNull();
    expect(reportNeighbours(list, 99)).toEqual({ newer: null, older: null });
  });
});

describe("todaysReport (AC-58)", () => {
  const now = new Date(2026, 11, 8, 9, 30);
  test("newest report for today", () => {
    const list = [note(3, '2026-12-08T05:00:00Z'), note(2, '2026-12-07T05:00:00Z')];
    expect(todaysReport(list, now)?.id).toBe(3);
    expect(isReportForDay('2026-12-08T05:00:00Z', now)).toBe(true);
  });
  test('none today, or empty list', () => {
    expect(todaysReport([note(2, '2026-12-07T05:00:00Z')], now)).toBeNull();
    expect(todaysReport([], now)).toBeNull();
  });
});

describe('formatLastChecked', () => {
  const now = new Date(2026, 11, 8, 9, 30);
  test('today shows the time only, another day adds the date', () => {
    expect(formatLastChecked(new Date(2026, 11, 8, 5, 20).toISOString(), now)).toBe('Last checked 05:20');
    expect(formatLastChecked(new Date(2026, 11, 7, 12, 20).toISOString(), now)).toBe('Last checked Dec 7, 12:20');
  });
  test('never', () => {
    expect(formatLastChecked(null, now)).toBe('');
    expect(formatLastChecked('bad', now)).toBe('');
  });
});

describe('stripLeadingTitle', () => {
  test('drops a matching first heading only', () => {
    expect(stripLeadingTitle('# Daily Brief\n\nBody', 'Daily Brief')).toBe('Body');
    expect(stripLeadingTitle('\uFEFF# Daily Brief\r\nBody', 'Daily Brief')).toBe('Body');
    expect(stripLeadingTitle('# Other\nBody', 'Daily Brief')).toBe('# Other\nBody');
    expect(stripLeadingTitle('Body\n# Daily Brief', 'Daily Brief')).toBe('Body\n# Daily Brief');
    expect(stripLeadingTitle('## Daily Brief\nBody', 'Daily Brief')).toBe('## Daily Brief\nBody');
  });
});
