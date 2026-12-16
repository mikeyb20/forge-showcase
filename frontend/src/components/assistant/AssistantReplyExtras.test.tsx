import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { CALC_MODE_KEY, CALC_STORAGE_KEY, assistantApi, configureSdk, mapAssistantReply, parseScientific, waitForTodoJob } from '@forge/sdk';
import type { AssistantReply, AuthStore } from '@forge/sdk';
import { AssistantPanel } from '../common/AssistantPanel.tsx';
import { PlayerContext } from '../../context/PlayerContext.tsx';
import type { PlayerContextValue } from '../../context/PlayerContext.tsx';
import { PLAY_CHECK_MS } from './AssistantReplyExtras.tsx';

vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  assistantApi: { ask: vi.fn(), confirm: vi.fn(), usage: vi.fn() },
  waitForTodoJob: vi.fn(),
}));

vi.mock('../../hooks/useAuth.ts', () => ({
  useAuth: () => ({ user: { id: 1, username: 'u', role: 'member' } }),
}));

const api = vi.mocked(assistantApi);
const waitJob = vi.mocked(waitForTodoJob);

function reply(skill: string, message: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}): AssistantReply {
  return mapAssistantReply({ status: 'done', skill, tier: 'read', message, data, ...extra });
}

const track = (id: number, title: string) => ({ file_id: id, filename: `${title}.mp3`, title, artist: null, album: null, duration_seconds: null, cover_art_url: null });

function fakePlayer(over: Partial<PlayerContextValue> = {}): PlayerContextValue {
  return {
    currentTrack: null, queue: [], isPlaying: false,
    playTrack: vi.fn(), togglePlay: vi.fn(), nextTrack: vi.fn(),
    ...over,
  } as unknown as PlayerContextValue;
}

function Where() {
  const loc = useLocation();
  return <p>at {loc.pathname}{loc.search}</p>;
}

function renderPanel(player: PlayerContextValue) {
  return render(
    <PlayerContext.Provider value={player}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<AssistantPanel />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </PlayerContext.Provider>,
  );
}

async function ask(text: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
  fireEvent.change(screen.getByLabelText('Message the assistant'), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByLabelText('Send'));
  });
}

// Track stream URLs are built from the configured client, as in the app.
configureSdk({
  baseUrl: 'https://forge.test',
  credentialsMode: 'omit',
  authStore: { getAccessToken: () => 'tok', getMediaToken: () => null, getToken: () => 'tok' } as unknown as AuthStore,
});

beforeEach(() => {
  api.ask.mockReset();
  api.confirm.mockReset();
  api.usage.mockReset();
  api.usage.mockRejectedValue(new Error('no usage'));
  waitJob.mockReset();
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Assistant client actions (M-26)', () => {
  test('play starts the queue in the web player (AC-204)', async () => {
    const player = fakePlayer();
    api.ask.mockResolvedValue(reply('play_music', 'Playing the album "kind of blue" (2 tracks).', {
      kind: 'play', name: 'Kind of Blue', tracks: [track(1, 'So What'), track(2, 'Freddie')],
    }));
    renderPanel(player);
    await ask('play the album kind of blue');
    await screen.findByText('Playing the album "kind of blue" (2 tracks).');
    expect(player.playTrack).toHaveBeenCalledTimes(1);
    const [first, queue] = vi.mocked(player.playTrack).mock.calls[0]!;
    expect(first.fileId).toBe(1);
    expect(queue?.map((t) => t.title)).toEqual(['So What', 'Freddie']);
  });

  test('a Play button appears when the browser does not start sound (AC-207)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const player = fakePlayer();
    // The player loads the track but stays paused (autoplay refused).
    vi.mocked(player.playTrack).mockImplementation((t) => {
      (player as { currentTrack: unknown }).currentTrack = t;
    });
    api.ask.mockResolvedValue(reply('play_music', 'Playing the track "so what".', { kind: 'play', tracks: [track(1, 'So What')] }));
    renderPanel(player);
    await ask('play so what');
    await screen.findByText('Playing the track "so what".');
    await act(async () => {
      vi.advanceTimersByTime(PLAY_CHECK_MS + 10);
    });
    const play = await screen.findByRole('button', { name: 'Play' });
    fireEvent.click(play);
    expect(player.playTrack).toHaveBeenCalledTimes(2);
  });

  test('pause with nothing loaded says "Nothing is playing" (AC-206)', async () => {
    const player = fakePlayer();
    api.ask.mockResolvedValue(reply('music_control', 'Pausing.', { kind: 'player', action: 'pause' }));
    renderPanel(player);
    await ask('pause');
    expect(await screen.findByText('Nothing is playing.')).toBeTruthy();
    expect(player.togglePlay).not.toHaveBeenCalled();
  });

  test('several matches: tapping a choice plays it (AC-205)', async () => {
    const player = fakePlayer();
    api.ask.mockResolvedValue(reply('play_music', 'Several albums match "blue". Tap the one to play.', {
      kind: 'choices', action: 'play',
      choices: [{ label: 'Blue Train', tracks: [track(5, 'Moment')] }, { label: 'Kind of Blue', tracks: [track(1, 'So What')] }],
    }));
    renderPanel(player);
    await ask('play blue');
    fireEvent.click(await screen.findByText('Play: Kind of Blue'));
    expect(vi.mocked(player.playTrack).mock.calls[0]![0].fileId).toBe(1);
  });

  test('calculate: answer worked out on the device, Open in Calculator carries it (AC-215)', async () => {
    api.ask.mockResolvedValue(reply('calculate', 'Working out 0.15*80.', {
      kind: 'calculate', expression: '0.15*80', angle: 'rad', page: { key: 'calculator', path: '/calculator', label: 'Calculator' },
    }));
    renderPanel(fakePlayer());
    await ask("what's 15% of 80");
    expect(await screen.findByText('= 12')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open in Calculator' }));
    expect(await screen.findByText('at /calculator')).toBeTruthy();
    expect(localStorage.getItem(CALC_MODE_KEY)).toBe('scientific');
    expect(parseScientific(localStorage.getItem(CALC_STORAGE_KEY)).history.at(-1)?.input).toBe('0.15*80');
  });

  test("calculate: the engine's named error shows, nothing crashes (AC-216)", async () => {
    api.ask.mockResolvedValue(reply('calculate', 'Working out 1/0.', { kind: 'calculate', expression: '1/0' }));
    renderPanel(fakePlayer());
    await ask('1/0');
    const err = await screen.findByText(/^Divide by zero/);
    expect(err.getAttribute('data-error-kind')).toBe('DivideByZero');
  });

  test('calculate: complex mode is on, so sqrt(-1) is i (AC-162, AC-215)', async () => {
    api.ask.mockResolvedValue(reply('calculate', 'Working out sqrt(-1).', { kind: 'calculate', expression: 'sqrt(-1)' }));
    renderPanel(fakePlayer());
    await ask('square root of minus one');
    expect(await screen.findByText('= i')).toBeTruthy();
  });

  test('calculate: lines joined with ";" and lists, in the angle the server sent', async () => {
    api.ask.mockResolvedValue(reply('calculate', 'Working out it.', {
      kind: 'calculate', expression: 'x = [2, 4, 9]; mean(x) + sin(90)', angle: 'deg',
    }));
    renderPanel(fakePlayer());
    await ask('mean of 2, 4, 9 plus sin 90 degrees');
    expect(await screen.findByText('= 6')).toBeTruthy();
  });

  test('calculate: a syntax error names its kind', async () => {
    api.ask.mockResolvedValue(reply('calculate', 'Working out sqrt(2.', { kind: 'calculate', expression: 'sqrt(2' }));
    renderPanel(fakePlayer());
    await ask('sqrt(2');
    const err = await screen.findByText(/^Syntax error/);
    expect(err.getAttribute('data-error-kind')).toBe('Syntax');
  });

  test("today's brief opens in the reader (AC-217)", async () => {
    api.ask.mockResolvedValue(reply('todays_brief', "Opening today's brief (Tuesday, December 8).", {
      kind: 'open_report', note_id: 3, date: '2026-12-08', page: { key: 'brief', path: '/notes/3?kind=report', label: 'Brief' },
    }));
    renderPanel(fakePlayer());
    await ask("read me today's brief");
    expect(await screen.findByText('at /notes/3?kind=report')).toBeTruthy();
  });

  test('several to-dos: tapping one confirms it with its own token (AC-210)', async () => {
    api.ask.mockResolvedValue(mapAssistantReply({
      status: 'done', skill: 'done_todo', tier: 'confirm', message: 'Several to-dos match "milk". Tap the one that is done.',
      data: { kind: 'choices', action: 'todo_done', choices: [{ label: 'buy milk', confirm_token: 'c1' }, { label: 'milk powder', confirm_token: 'c2' }] },
    }));
    api.confirm.mockResolvedValue(reply('done_todo', 'Done. It is off your list.', { kind: 'todo_done', todo: { text: 'milk powder' } }));
    renderPanel(fakePlayer());
    await ask('mark milk done');
    // No single Confirm card for several matches.
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
    await act(async () => {
      fireEvent.click(await screen.findByText('Mark done: milk powder'));
    });
    expect(api.confirm).toHaveBeenCalledWith('c2');
    expect(await screen.findByText('Done. It is off your list.')).toBeTruthy();
  });

  test('one to-do: a Confirm card naming it (AC-210)', async () => {
    api.ask.mockResolvedValue(mapAssistantReply({
      status: 'needs_confirmation', skill: 'done_todo', tier: 'confirm', message: 'Mark the to-do matching "milk" done?',
      data: { kind: 'todo_confirm', todo: { id: '4', text: 'buy milk' } }, confirm_token: 'tok', expires_in: 300,
    }));
    api.confirm.mockResolvedValue(reply('done_todo', 'Done. It is off your list.', { kind: 'todo_done' }));
    renderPanel(fakePlayer());
    await ask('mark milk done');
    expect(await screen.findByText('buy milk')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    });
    expect(api.confirm).toHaveBeenCalledWith('tok');
  });

  test("the owner's to-do change shows Saving, then Saved (AC-209)", async () => {
    let resolve: (v: Awaited<ReturnType<typeof waitForTodoJob>>) => void = () => {};
    waitJob.mockReturnValue(new Promise((r) => { resolve = r; }));
    api.ask.mockResolvedValue(reply('add_todo', 'Saving "buy milk" to your list.', { kind: 'todo_job', job_id: 'j1', poll_after_ms: 500 }));
    renderPanel(fakePlayer());
    await ask('add buy milk');
    expect(await screen.findByText('Saving…')).toBeTruthy();
    expect(waitJob).toHaveBeenCalledWith('j1', 500, expect.anything());
    await act(async () => {
      resolve({ id: 't9', text: 'buy milk' } as Awaited<ReturnType<typeof waitForTodoJob>>);
    });
    expect(await screen.findByText('Saved')).toBeTruthy();
  });

  test('a failed push shows the error (AC-211)', async () => {
    waitJob.mockRejectedValue(new Error('Could not save the to-do. Nothing was changed.'));
    api.ask.mockResolvedValue(reply('add_todo', 'Saving "x" to your list.', { kind: 'todo_job', job_id: 'j2' }));
    renderPanel(fakePlayer());
    await ask('add x');
    expect(await screen.findByText('Could not save the to-do. Nothing was changed.')).toBeTruthy();
  });
});
