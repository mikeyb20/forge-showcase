import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: {
    get: vi.fn(),
    post: vi.fn(),
    getAccessToken: () => 'tok',
    getUrlToken: () => 'tok',
    getBaseUrl: () => 'https://forge.test',
    ensureFreshToken: vi.fn(),
  },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import {
  assistantAction,
  assistantChoices,
  assistantTracks,
  runAssistantPlayerAction,
  waitForTodoJob,
  type AssistantPlayer,
} from './assistantActions.ts';
import {
  assistantCalculate,
  assistantCalculationError,
  assistantCalculationLine,
  calculatorStateWithExpression,
} from './assistantCalculate.ts';
import { assistantItems } from './assistantItems.ts';
import { mapAssistantReply } from './assistant.ts';
import { parseScientific } from '../math/history.ts';
import type { Track } from '../types/media.ts';

function reply(data: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return mapAssistantReply({ status: 'done', skill: 's', tier: 'read', message: 'm', data, ...extra });
}

const rawTrack = (id: number, title: string) => ({
  file_id: id, filename: `${title}.mp3`, title, artist: 'A', album: 'B', duration_seconds: 60, cover_art_url: null,
});

describe('assistantAction', () => {
  test('play maps tracks to the player shape with stream URLs (AC-204)', () => {
    const a = assistantAction(reply({ kind: 'play', tracks: [rawTrack(4, 'So What'), { file_id: 'x' }] }));
    expect(a?.type).toBe('play');
    if (a?.type !== 'play') return;
    expect(a.tracks).toHaveLength(1);
    expect(a.tracks[0]).toMatchObject({ fileId: 4, title: 'So What', streamUrl: 'https://forge.test/api/v1/media/4/stream?token=tok' });
  });
  test('player, calculate, open_report and todo_job', () => {
    expect(assistantAction(reply({ kind: 'player', action: 'next' }))).toEqual({ type: 'player', action: 'next' });
    expect(assistantAction(reply({ kind: 'player', action: 'rewind' }))).toBeNull();
    expect(assistantAction(reply({ kind: 'calculate', expression: 'sin(30)', angle: 'deg' }))).toEqual({
      type: 'calculate', expression: 'sin(30)', angle: 'deg',
    });
    expect(assistantAction(reply({ kind: 'open_report', page: { key: 'brief', path: '/notes/3?kind=report', label: 'Brief' } })))
      .toEqual({ type: 'open', path: '/notes/3?kind=report' });
    // Only in-app paths are followed.
    expect(assistantAction(reply({ kind: 'open_report', page: { key: 'b', path: '//evil.test', label: 'x' } }))).toBeNull();
    expect(assistantAction(reply({ kind: 'todo_job', job_id: 'j1', poll_after_ms: 300 }))).toEqual({
      type: 'todo_job', jobId: 'j1', pollAfterMs: 300,
    });
    expect(assistantAction(reply({ kind: 'notes' }))).toBeNull();
  });
});

describe('assistantChoices (AC-205, AC-210)', () => {
  test('play choices carry their queue; at most 5', () => {
    const choices = Array.from({ length: 7 }, (_, i) => ({ label: `Album ${i}`, tracks: [rawTrack(i + 1, `T${i}`)] }));
    const c = assistantChoices(reply({ kind: 'choices', action: 'play', choices }));
    expect(c).toHaveLength(5);
    expect(c[0]!.tracks?.[0]?.fileId).toBe(1);
  });
  test('to-do choices carry their own confirm token; ones without are dropped', () => {
    const c = assistantChoices(reply({
      kind: 'choices', action: 'todo_done',
      choices: [{ label: 'buy milk', confirm_token: 'a' }, { label: 'milk powder' }],
    }));
    expect(c).toEqual([{ label: 'buy milk', confirmToken: 'a' }]);
  });
});

describe('assistantCalculate (AC-215, AC-216)', () => {
  test('works the expression out with the SDK calculate() entry point', () => {
    expect(assistantCalculate('0.15*80')).toEqual({
      ok: true, expression: '0.15*80', text: '12', value: { kind: 'number', value: 12 },
    });
    const r = assistantCalculate('sin(30)', 'deg');
    expect(r.ok && r.text).toBe('0.5');
  });
  test('complex mode is on: sqrt(-1) is i', () => {
    const r = assistantCalculate('sqrt(-1)');
    expect(r.ok && r.text).toBe('i');
    expect(r.ok && r.value).toEqual({ kind: 'complex', re: 0, im: 1 });
  });
  test('lines joined with ";", lists and matrices', () => {
    const r = assistantCalculate('a = [[1,2],[3,4]]; det(a)');
    expect(r.ok && r.text).toBe('-2');
    expect(assistantCalculate('mean([2, 4, 9])')).toMatchObject({ ok: true, text: '5' });
  });
  test("returns the engine's error kind and message and never throws", () => {
    const r = assistantCalculate('sqrt(-1');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe('Syntax');
      expect(assistantCalculationError(r.error)).toMatch(/^Syntax error: /);
    }
    const d = assistantCalculate('1/0');
    expect(d.ok).toBe(false);
    if (!d.ok) {
      expect(d.error.kind).toBe('DivideByZero');
      expect(assistantCalculationError(d.error)).toMatch(/^Divide by zero/);
    }
    expect(assistantCalculationError({ kind: 'Internal', message: 'boom' })).toBe('Internal error: boom');
    expect(assistantCalculate(undefined as unknown as string).ok).toBe(false);
  });

  test('shows = for an exact answer and ≈ when the engine estimated it', () => {
    const r = assistantCalculate('0.15*80');
    expect(r.ok && assistantCalculationLine(r)).toBe('= 12');
    expect(assistantCalculationLine({ text: '2.718', approximate: true })).toBe('≈ 2.718');
  });
  test('Open in Calculator adds the line to the stored history, keeping the angle setting', () => {
    const raw = calculatorStateWithExpression(null, 'sin(90)', 'deg');
    const state = parseScientific(raw);
    expect(state.session.angle).toBe('rad');
    expect(state.history.at(-1)).toMatchObject({ input: 'sin(90)', ok: true, output: '1' });
  });
});

describe('runAssistantPlayerAction (AC-206)', () => {
  const track = assistantTracks([rawTrack(1, 'A')])[0] as Track;
  function player(over: Partial<AssistantPlayer> = {}): AssistantPlayer {
    return {
      currentTrack: track, queue: [track], isPlaying: true,
      playTrack: vi.fn(), togglePlay: vi.fn(), nextTrack: vi.fn(), ...over,
    };
  }
  test('play starts the queue at its first track', () => {
    const p = player({ currentTrack: null });
    expect(runAssistantPlayerAction(p, { type: 'play', tracks: [track] })).toBe(true);
    expect(p.playTrack).toHaveBeenCalledWith(track, [track]);
  });
  test('pause and resume only toggle when needed; next skips', () => {
    const p = player();
    runAssistantPlayerAction(p, { type: 'player', action: 'resume' });
    expect(p.togglePlay).not.toHaveBeenCalled();
    runAssistantPlayerAction(p, { type: 'player', action: 'pause' });
    expect(p.togglePlay).toHaveBeenCalledTimes(1);
    runAssistantPlayerAction(p, { type: 'player', action: 'next' });
    expect(p.nextTrack).toHaveBeenCalled();
  });
  test('nothing loaded: returns false ("Nothing is playing")', () => {
    const p = player({ currentTrack: null, queue: [] });
    expect(runAssistantPlayerAction(p, { type: 'player', action: 'pause' })).toBe(false);
    expect(p.togglePlay).not.toHaveBeenCalled();
  });
});

describe('waitForTodoJob (AC-209)', () => {
  beforeEach(() => {
    mockClient.get.mockReset();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  test('polls until the item comes back', async () => {
    mockClient.get
      .mockResolvedValueOnce({ pending: true, poll_after_ms: 300 })
      .mockResolvedValueOnce({ id: 't9', text: 'buy milk', status: 'open', source: 'automation' });
    const p = waitForTodoJob('j1', 300);
    await vi.advanceTimersByTimeAsync(700);
    await expect(p).resolves.toMatchObject({ id: 't9', text: 'buy milk' });
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/todos/jobs/j1');
  });
  test('a failed job rejects with the server error', async () => {
    mockClient.get.mockRejectedValueOnce(new Error('Could not save the to-do'));
    const p = waitForTodoJob('j2');
    const caught = p.catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(600);
    await expect(caught).resolves.toBe('Could not save the to-do');
  });
});

describe('assistantItems for the M-26 kinds', () => {
  test('to-dos with stale marked, projects, storage', () => {
    expect(assistantItems(reply({ kind: 'todos', items: [{ text: 'a', stale: true }, { text: 'b' }] })))
      .toEqual([{ title: 'a', subtitle: 'Stale', route: '/' }, { title: 'b', subtitle: undefined, route: '/' }]);
    const p = assistantItems(reply({
      kind: 'projects',
      focus: [{ name: 'forge', status: 'active', maturity: 'product', next_step: 'widgets', note_age_days: 7 }],
      projects: [{ id: 3, title: 'Site', status: 'paused' }],
    }));
    expect(p).toEqual([
      { title: 'forge', subtitle: 'active · product · next: widgets · note 7d old' },
      { title: 'Site', subtitle: 'paused', route: '/projects/3' },
    ]);
    const s = assistantItems(reply({
      kind: 'storage', own: { used_bytes: 1024, quota_bytes: 2048 },
      backup: { last_success: null, overdue: true, recorded: false },
      pointers: { library: { key: 'library', path: '/library/', label: 'Library' }, backups: 'On the 4 TB drive' },
    }));
    expect(s.map((i) => i.subtitle ?? i.title)).toEqual(['Your storage', 'Overdue (over 26 hours)', 'Offline library', 'On the 4 TB drive']);
  });
});
