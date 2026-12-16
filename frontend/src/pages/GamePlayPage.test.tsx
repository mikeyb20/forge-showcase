import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { resetGames } from '@forge/sdk-react';

const auth = vi.hoisted(() => ({ role: 'member' }));
vi.mock('../hooks/useAuth.ts', () => ({
  useAuth: () => ({ user: { id: 7, role: auth.role } }),
}));
vi.mock('../components/layout/AppShell.tsx', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
const media = vi.hoisted(() => ({ narrow: false }));
vi.mock('../hooks/useMediaQuery.ts', () => ({ useMediaQuery: () => media.narrow }));

const api = vi.hoisted(() => ({
  get: vi.fn(), list: vi.fn(), ticket: vi.fn(), manifest: vi.fn(),
  builds: vi.fn(), rebuild: vi.fn(), makeLive: vi.fn(), rollback: vi.fn(),
}));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  projectsApi: { get: api.get },
  gamesApi: {
    list: api.list, ticket: api.ticket, manifest: api.manifest, builds: api.builds,
    rebuild: api.rebuild, makeLive: api.makeLive, rollback: api.rollback,
  },
}));

const { GamePlayPage } = await import('./GamePlayPage.tsx');

const project = {
  id: 3, owner_id: 1, title: 'Arcane Bastion', description_md: null, cover_image_path: null,
  github_url: 'https://github.com/mikeyb20/arcane_bastion', demo_url: null, is_featured: false,
  is_public: false, tags: [], created_at: '2026-12-13T00:00:00Z', updated_at: '2026-12-13T00:00:00Z', files: [],
};
const v1 = {
  slug: 'arcane_bastion', title: 'Arcane Bastion', repo: 'mikeyb20/arcane_bastion', commit: 'aaaaaaa',
  builtAt: '2026-12-13T10:00:00Z', sizeBytes: 1_000_000, saveVersion: '1', live: true,
};
const v2 = { ...v1, commit: 'bbbbbbb', builtAt: '2026-12-14T10:00:00Z' };
const game = { slug: 'arcane_bastion', title: 'Arcane Bastion', repo: 'mikeyb20/arcane_bastion', live: v1, waiting: null };

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/projects/3/play']}>
      <Routes>
        <Route path="/projects/:projectId/play" element={<GamePlayPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

const GAMES = 'https://games.example:8443';
let tickets = 0;

function post(frame: HTMLIFrameElement, data: unknown, origin = GAMES) {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data, origin, source: frame.contentWindow }));
  });
}
function postReady(frame: HTMLIFrameElement, origin = GAMES) {
  post(frame, { type: 'forge-game', event: 'ready' }, origin);
}

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  api.get.mockResolvedValue(project);
  api.list.mockResolvedValue([game]);
  tickets = 0;
  api.ticket.mockImplementation(async (slug: string) => ({
    url: `${GAMES}/games/${slug}/start?ticket=t${++tickets}`, origin: GAMES,
  }));
  api.manifest.mockResolvedValue(v1);
  auth.role = 'member';
  media.narrow = false;
  resetGames();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('GamePlayPage (fix item 80)', () => {
  test('click to start: a one-use start link on the games origin for the live build', async () => {
    renderPage();
    expect(await screen.findByTestId('game-version')).toHaveTextContent('Build aaaaaaa, 13 Dec 2026');
    expect(screen.queryByTestId('game-frame')).toBeNull();
    fireEvent.click(screen.getByTestId('game-start'));
    const frame = (await screen.findByTestId('game-frame')) as HTMLIFrameElement;
    expect(api.ticket).toHaveBeenCalledWith('arcane_bastion', {
      commit: 'aaaaaaa', builtAt: '2026-12-13T10:00:00Z', dataName: 'forge-7-arcane-bastion',
    });
    expect(frame.getAttribute('src')).toBe(`${GAMES}/games/arcane_bastion/start?ticket=t1`);
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-pointer-lock');
    expect(screen.getByText('Loading Arcane Bastion…')).toBeInTheDocument();
    postReady(frame);
    await waitFor(() => expect(screen.queryByText('Loading Arcane Bastion…')).toBeNull());
    expect(screen.queryByTestId('game-builds')).toBeNull();
  });

  test('messages from another window or origin are ignored', async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId('game-start'));
    const frame = (await screen.findByTestId('game-frame')) as HTMLIFrameElement;
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        data: { type: 'forge-game', event: 'ready' }, origin: GAMES, source: window,
      }));
    });
    // Forge's own origin is not where this game runs.
    postReady(frame, window.location.origin);
    expect(screen.getByText('Loading Arcane Bastion…')).toBeInTheDocument();
  });

  test("without a games origin, the frame is on this page's origin", async () => {
    api.ticket.mockResolvedValue({ url: '/games/arcane_bastion/start?ticket=x', origin: null });
    renderPage();
    fireEvent.click(await screen.findByTestId('game-start'));
    const frame = (await screen.findByTestId('game-frame')) as HTMLIFrameElement;
    expect(frame.getAttribute('src')).toBe('/games/arcane_bastion/start?ticket=x');
    postReady(frame, window.location.origin);
    await waitFor(() => expect(screen.queryByText('Loading Arcane Bastion…')).toBeNull());
  });

  test('a newer live build shows the banner and never reloads on its own', async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId('game-start'));
    const frame = (await screen.findByTestId('game-frame')) as HTMLIFrameElement;
    postReady(frame);
    api.manifest.mockResolvedValue(v2);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(await screen.findByTestId('game-update-banner')).toHaveTextContent('New version ready: save, then reload.');
    expect(screen.getByTestId('game-frame').getAttribute('src')).toContain('ticket=t1');
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(screen.getByTestId('game-frame').getAttribute('src')).toContain('ticket=t2'));
    expect(api.ticket).toHaveBeenLastCalledWith('arcane_bastion', expect.objectContaining({ commit: 'bbbbbbb' }));
    expect(screen.queryByTestId('game-update-banner')).toBeNull();
  });

  test("the start page's saves note is shown, a failed backup too", async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId('game-start'));
    const frame = (await screen.findByTestId('game-frame')) as HTMLIFrameElement;
    post(frame, { type: 'forge-game-saves', backedUpAs: 'aaaaaaa', restored: false, error: null });
    expect(await screen.findByText(/your saves were backed up first \(copy of build aaaaaaa\)/)).toBeInTheDocument();
    post(frame, { type: 'forge-game-saves', backedUpAs: null, restored: false, error: 'open in another tab' });
    expect(await screen.findByText(/Couldn't back up your saves \(open in another tab\)/)).toBeInTheDocument();
  });

  test('a failed start says why', async () => {
    api.ticket.mockRejectedValueOnce(new Error('offline'));
    renderPage();
    fireEvent.click(await screen.findByTestId('game-start'));
    expect(await screen.findByRole('alert')).toHaveTextContent('offline');
  });

  test('no ready message in a minute: says so and offers a reload', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderPage();
    fireEvent.click(await screen.findByTestId('game-start'));
    await screen.findByTestId('game-frame');
    await act(async () => { await vi.advanceTimersByTimeAsync(60_500); });
    expect(screen.getByText("The game didn't start within a minute.")).toBeInTheDocument();
  });

  test('phone width shows Play on a computer, with a way to try anyway', async () => {
    media.narrow = true;
    renderPage();
    expect(await screen.findByTestId('game-play-on-computer')).toHaveTextContent('Play on a computer');
    fireEvent.click(screen.getByRole('button', { name: 'Try it here anyway' }));
    expect(screen.getByTestId('game-start')).toBeInTheDocument();
  });

  test('a project without a game says so', async () => {
    api.list.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText('No game for this project yet')).toBeInTheDocument();
  });

  test('admins get the Builds panel', async () => {
    auth.role = 'admin';
    api.builds.mockResolvedValue({ live: v1, waiting: null, builds: [v1], lastBuild: null, requests: [], nextCursor: null });
    renderPage();
    expect(await screen.findByTestId('game-builds')).toBeInTheDocument();
  });
});
