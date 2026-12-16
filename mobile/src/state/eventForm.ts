import { buildRRule, type RRuleParts } from '@forge/sdk';
import type { CreateEventRequest } from '@forge/sdk';

// Pure, testable heart of the mobile event editor. No React, no I/O — mirrors the
// state/* vs screens/* split the rest of mobile follows (vitest runs only .test.ts).
// Single-day events only: start/end share one `date` (multi-day spans are out of scope).

export interface EventFormState {
  title: string;
  date: string; // 'YYYY-MM-DD'
  startTime: string; // 'HH:MM' (ignored if allDay)
  endTime: string; // 'HH:MM' (ignored if allDay)
  timezone: string; // IANA
  allDay: boolean;
  repeat: RRuleParts;
  offsets: number[]; // reminder minutes-before
}

export type EventFormResult =
  | { ok: true; body: CreateEventRequest; offsets: number[] }
  | { ok: false; error: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

export function emptyEventForm(dateKey: string, timezone: string): EventFormState {
  return {
    title: '',
    date: dateKey,
    startTime: '09:00',
    endTime: '09:30',
    timezone: timezone || 'UTC',
    allDay: false,
    repeat: { freq: 'none', interval: 1, byDay: [], ends: 'never', until: null, count: null },
    offsets: [],
  };
}

export function validateEventForm(s: EventFormState): EventFormResult {
  if (!s.title.trim()) return { ok: false, error: 'Title is required' };
  if (!DATE_RE.test(s.date)) return { ok: false, error: 'Invalid date (YYYY-MM-DD)' };
  if (!s.allDay) {
    if (!TIME_RE.test(s.startTime) || !TIME_RE.test(s.endTime)) {
      return { ok: false, error: 'Invalid time (HH:MM)' };
    }
    if (s.endTime < s.startTime) return { ok: false, error: 'End must be after start' };
  }
  if (!s.timezone.trim()) return { ok: false, error: 'Timezone required' };

  const startLocal = `${s.date}T${s.allDay ? '00:00' : s.startTime}:00`;
  const endLocal = `${s.date}T${s.allDay ? '23:59' : s.endTime}:00`;
  const body: CreateEventRequest = {
    title: s.title.trim(),
    startLocal,
    endLocal,
    timezone: s.timezone,
    allDay: s.allDay,
    rrule: buildRRule(s.repeat), // string | null — null clears recurrence on edit
  };
  const offsets = [...new Set(s.offsets)].sort((a, b) => a - b);
  return { ok: true, body, offsets };
}
