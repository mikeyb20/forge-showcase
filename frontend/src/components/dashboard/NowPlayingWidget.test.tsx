import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Track } from '@forge/sdk';
import { NowPlayingWidget } from './NowPlayingWidget.tsx';

const track: Track = {
  fileId: 7,
  filename: 'copper-sky.flac',
  title: 'Copper Sky',
  artist: null,
  album: 'Engines',
  durationSeconds: 200,
  coverArtUrl: null,
  streamUrl: '/api/v1/media/7/stream',
};

const player = {
  currentTrack: track as Track | null,
  isPlaying: false,
  isBuffering: false,
  togglePlay: vi.fn(),
  nextTrack: vi.fn(),
  prevTrack: vi.fn(),
};

vi.mock('../../hooks/usePlayer.ts', () => ({ usePlayer: () => player }));

function renderWidget() {
  return render(
    <MemoryRouter>
      <NowPlayingWidget />
    </MemoryRouter>,
  );
}

describe('NowPlayingWidget', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    player.currentTrack = track;
    player.isPlaying = false;
  });

  test('shows the track with the player bar fallbacks and drives the player', () => {
    renderWidget();
    expect(screen.getByText('Copper Sky')).toBeInTheDocument();
    expect(screen.getByText('Unknown artist')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(player.togglePlay).toHaveBeenCalledTimes(1);
    expect(player.prevTrack).toHaveBeenCalledTimes(1);
    expect(player.nextTrack).toHaveBeenCalledTimes(1);
  });

  test('labels the toggle Pause while playing', () => {
    player.isPlaying = true;
    renderWidget();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
  });

  test('empty state links to the Music page', () => {
    player.currentTrack = null;
    renderWidget();
    expect(screen.getByText('Nothing playing')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Music' })).toHaveAttribute('href', '/music');
  });
});
