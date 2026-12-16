import { describe, expect, test } from 'vitest';
import { emptyEventForm, validateEventForm, type EventFormState } from './eventForm.ts';

function base(over: Partial<EventFormState> = {}): EventFormState {
  return { ...emptyEventForm('2026-06-15', 'America/New_York'), title: 'Standup', ...over };
}

describe('emptyEventForm', () => {
  test('defaults', () => {
    const f = emptyEventForm('2026-06-15', 'Europe/London');
    expect(f.date).toBe('2026-06-15');
    expect(f.startTime).toBe('09:00');
    expect(f.endTime).toBe('09:30');
    expect(f.timezone).toBe('Europe/London');
    expect(f.allDay).toBe(false);
    expect(f.repeat.freq).toBe('none');
    expect(f.offsets).toEqual([]);
  });

  test('falls back to UTC when timezone empty', () => {
    expect(emptyEventForm('2026-06-15', '').timezone).toBe('UTC');
  });
});

describe('validateEventForm', () => {
  test('happy single event', () => {
    const res = validateEventForm(base());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.body.startLocal).toBe('2026-06-15T09:00:00');
    expect(res.body.endLocal).toBe('2026-06-15T09:30:00');
    expect(res.body.rrule).toBeNull();
    expect(res.body.timezone).toBe('America/New_York');
  });

  test('missing title', () => {
    expect(validateEventForm(base({ title: '  ' }))).toEqual({
      ok: false,
      error: 'Title is required',
    });
  });

  test('bad date', () => {
    expect(validateEventForm(base({ date: '06/15/2026' }))).toEqual({
      ok: false,
      error: 'Invalid date (YYYY-MM-DD)',
    });
  });

  test('bad time', () => {
    expect(validateEventForm(base({ startTime: '9am' }))).toEqual({
      ok: false,
      error: 'Invalid time (HH:MM)',
    });
  });

  test('end before start', () => {
    expect(validateEventForm(base({ startTime: '10:00', endTime: '09:00' }))).toEqual({
      ok: false,
      error: 'End must be after start',
    });
  });

  test('all-day ignores times', () => {
    const res = validateEventForm(base({ allDay: true, startTime: 'junk', endTime: 'junk' }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.body.startLocal).toBe('2026-06-15T00:00:00');
    expect(res.body.endLocal).toBe('2026-06-15T23:59:00');
    expect(res.body.allDay).toBe(true);
  });

  test('weekly rrule', () => {
    const res = validateEventForm(
      base({
        repeat: {
          freq: 'weekly',
          interval: 1,
          byDay: ['MO', 'WE'],
          ends: 'never',
          until: null,
          count: null,
        },
      }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.body.rrule).toBe('FREQ=WEEKLY;BYDAY=MO,WE');
  });

  test('dedupes and sorts offsets', () => {
    const res = validateEventForm(base({ offsets: [60, 10, 10] }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.offsets).toEqual([10, 60]);
  });

  test('missing timezone', () => {
    expect(validateEventForm(base({ timezone: '  ' }))).toEqual({
      ok: false,
      error: 'Timezone required',
    });
  });
});
