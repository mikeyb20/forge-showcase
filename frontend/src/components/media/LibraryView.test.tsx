import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryTrackInfo, LibraryTracksResponse } from '@forge/sdk';

const player = { playTrack: vi.fn(), currentTrack: null };
vi.mock('../../hooks/usePlayer.ts', () => ({ usePlayer: () => player }));

const listTracks = vi.fn<(c?: { created_at: string; id: number }, l?: number) => Promise<LibraryTracksResponse>>();
const shades = vi.fn();
vi.mock('@forge/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@forge/sdk')>();
  return { ...actual, coversApi: { shades: (...a: unknown[]) => shades(...a), setShade: vi.fn() }, mediaApi: {
      ...actual.mediaApi,
      listTracks: (...a: Parameters<typeof listTracks>) => listTracks(...a),
      buildTrackFromPlaylist: (t: LibraryTrackInfo) => ({ fileId: t.file_id }),
    },
  };
});

const { LibraryView } = await import('./LibraryView.tsx');
const { resetCoverShades } = await import('@forge/sdk-react');

function track(id: number, album: string): LibraryTrackInfo {
  return {
    file_id: id,
    filename: `${id}.mp3`,
    size_bytes: 1,
    mime_type: 'audio/mpeg',
    title: `Song ${id}`,
    artist: 'Low Tide',
    album,
    duration_seconds: 180,
    cover_art_url: null,
    created_at: `2026-11-0${id}T00:00:00Z`,
  };
}

describe('LibraryView', () => {
  beforeEach(() => {
    resetCoverShades();
    shades.mockReset();
    shades.mockResolvedValue({});
    listTracks.mockReset();
    player.playTrack.mockClear();
  });

  it('loads every page before an album split across pages is played', async () => {
    listTracks
      .mockResolvedValueOnce({
        tracks: [track(3, 'Engines'), track(2, 'Engines')],
        has_more: true,
        next_cursor: { created_at: '2026-11-02T00:00:00Z', id: 2 },
      } as LibraryTracksResponse)
      .mockResolvedValueOnce({ tracks: [track(1, 'Engines')], has_more: false } as LibraryTracksResponse);

    render(<LibraryView />);
    await waitFor(() => expect(screen.getByText(/^3 tracks · 1 albums/)).toBeInTheDocument());
    expect(listTracks).toHaveBeenCalledTimes(2);
    expect(listTracks.mock.calls[1]?.[0]).toEqual({ created_at: '2026-11-02T00:00:00Z', id: 2 });

    fireEvent.click(screen.getByRole('button', { name: 'Open Engines' }));
    fireEvent.click(screen.getByRole('button', { name: /^Play$/ }));
    const queue = player.playTrack.mock.calls[0]?.[1] as unknown[];
    expect(queue).toHaveLength(3);
  });

  it('keeps loaded pages and offers to load the rest after a failed page', async () => {
    listTracks
      .mockResolvedValueOnce({
        tracks: [track(2, 'Engines')],
        has_more: true,
        next_cursor: { created_at: '2026-11-02T00:00:00Z', id: 2 },
      } as LibraryTracksResponse)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ tracks: [track(1, 'Engines')], has_more: false } as LibraryTracksResponse);

    render(<LibraryView />);
    await waitFor(() => expect(screen.getByText('Could not load all of your music.')).toBeInTheDocument());
    expect(screen.getByText(/^1\+ tracks/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load the rest' }));
    await waitFor(() => expect(screen.getByText(/^2 tracks · 1 albums/)).toBeInTheDocument());
  });

  it('fix 66: an album without art gets a cover tile in its saved shade', async () => {
    const { coverKey, COVER_SHADES } = await import('@forge/sdk');
    const key = coverKey({ artist: 'Low Tide', album: 'Engines' });
    shades.mockResolvedValue({ [key]: 4 });
    listTracks.mockResolvedValueOnce({ tracks: [track(1, 'Engines')], has_more: false } as LibraryTracksResponse);
    render(<LibraryView />);
    await waitFor(() => expect(shades).toHaveBeenCalledWith('album', [key]));
    await waitFor(() =>
      expect(screen.getAllByTestId('cover-tile')[0]!.getAttribute('data-shade')).toBe(COVER_SHADES[4]!.id),
    );
    expect(screen.getByTestId('cover-initials').textContent).toBe('E');
  });
});
