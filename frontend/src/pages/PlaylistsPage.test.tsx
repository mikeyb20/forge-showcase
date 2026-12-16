import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ForbiddenError, NotFoundError, ServerError } from '@forge/sdk';
import { resetCoverShades } from '@forge/sdk-react';

vi.mock('../components/layout/AppShell.tsx', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../components/media/LibraryView.tsx', () => ({ LibraryView: () => <div>library</div> }));
vi.mock('../hooks/usePlayer.ts', () => ({ usePlayer: () => ({ playTrack: vi.fn() }) }));

const api = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), shades: vi.fn() }));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  playlistsApi: { list: api.list, get: api.get },
  coversApi: { shades: api.shades, setShade: vi.fn() },
}));

const { PlaylistsPage } = await import('./PlaylistsPage.tsx');
const { playlistErrorText } = await import('./playlistError.ts');

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/music" element={<PlaylistsPage />} />
        <Route path="/music/:playlistId" element={<PlaylistsPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  api.list.mockResolvedValue([]);
  api.shades.mockResolvedValue({});
  resetCoverShades();
});

describe('fix 65: a playlist that cannot be opened', () => {
  test("the guest opening michael's private playlist sees an error, not Loading forever", async () => {
    api.get.mockRejectedValue(new ForbiddenError('Not authorized'));
    renderAt('/music/3');
    expect(await screen.findByText("You can't open this playlist")).toBeInTheDocument();
    expect(screen.queryByText('Loading...')).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to Library' })).toBeInTheDocument();
  });

  test('error wording for not found and other failures', () => {
    expect(playlistErrorText(new NotFoundError('nope')).title).toBe('Playlist not found');
    expect(playlistErrorText(new ServerError(500, 'boom')).title).toBe("Couldn't load this playlist");
    expect(playlistErrorText(new ServerError(500, 'boom')).description).toBe('boom');
  });

  test('a playlist that opens shows its cover tile and Play', async () => {
    api.list.mockResolvedValue([{ id: 7, name: 'Morning focus', is_shared: false, track_count: 0 }]);
    api.get.mockResolvedValue({ id: 7, name: 'Morning focus', is_shared: false, track_count: 0, tracks: [] });
    api.shades.mockResolvedValue({ '7': 5 });
    renderAt('/music/7');
    expect(await screen.findByRole('heading', { name: 'Morning focus' })).toBeInTheDocument();
    await waitFor(() => expect(api.shades).toHaveBeenCalledWith('playlist', ['7']));
    expect(screen.getByRole('button', { name: 'Play' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Playlist actions' })).toBeInTheDocument();
  });
});
