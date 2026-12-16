import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '@forge/sdk';
import { DECK_SETTINGS_KEY, EQ_PRESETS } from '../../deck/settings.ts';

const track: Track = {
  fileId: 7,
  filename: 'copper-sky.flac',
  title: 'Copper Sky',
  artist: 'Low Tide',
  album: 'Engines',
  durationSeconds: 200,
  coverArtUrl: null,
  streamUrl: '/api/v1/media/7/stream',
};

const player = {
  currentTrack: track as Track | null,
  isPlaying: false,
  currentTime: 65,
  duration: 200,
  togglePlay: vi.fn(),
  nextTrack: vi.fn(),
  prevTrack: vi.fn(),
  seekTo: vi.fn(),
  audioRef: { current: document.createElement('audio') },
};

vi.mock('../../hooks/usePlayer.ts', () => ({ usePlayer: () => player }));
vi.mock('../../context/ThemeContext.tsx', () => ({ useTheme: () => ({ palette: 'graphite-amber' }) }));

const { ForgeDeck } = await import('./ForgeDeck.tsx');

/** Saves are debounced; pagehide flushes the pending one. */
function savedSettings() {
  act(() => {
    window.dispatchEvent(new Event('pagehide'));
  });
  return JSON.parse(localStorage.getItem(DECK_SETTINGS_KEY)!);
}

describe('ForgeDeck', () => {
  beforeEach(() => {
    localStorage.clear();
    player.currentTrack = track;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });
  afterEach(() => vi.restoreAllMocks());

  it('renders nothing when closed or with no track', () => {
    const { container, rerender } = render(<ForgeDeck open={false} onClose={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    player.currentTrack = null;
    rerender(<ForgeDeck open onClose={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the clock, track line and format, and drives the shared player', () => {
    render(<ForgeDeck open onClose={() => {}} />);
    expect(screen.getByRole('region', { name: 'Forge Deck' })).toBeInTheDocument();
    expect(screen.getByText('1:05')).toBeInTheDocument();
    expect(screen.getByText('Low Tide · Copper Sky')).toBeInTheDocument();
    expect(screen.getByText('FLAC')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next track' }));
    fireEvent.change(screen.getByRole('slider', { name: 'Seek' }), { target: { value: '120' } });
    expect(player.togglePlay).toHaveBeenCalled();
    expect(player.nextTrack).toHaveBeenCalled();
    expect(player.seekTo).toHaveBeenCalledWith(120);
  });

  it('says so when Web Audio is missing (jsdom has none)', () => {
    render(<ForgeDeck open onClose={() => {}} />);
    expect(screen.getByText(/aren't available in this browser/)).toBeInTheDocument();
  });

  it('cycles visualizer modes on click and with V, and saves the choice', () => {
    render(<ForgeDeck open onClose={() => {}} />);
    const viz = screen.getByRole('button', { name: /Visualizer: bars/ });
    fireEvent.click(viz);
    expect(screen.getByRole('button', { name: /Visualizer: scope/ })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'v' });
    expect(screen.getByRole('button', { name: /Visualizer: ring/ })).toBeInTheDocument();
    expect(savedSettings().mode).toBe('ring');
  });

  it('opens the EQ with 7 bands and applies a preset', () => {
    render(<ForgeDeck open onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'EQ' }));
    expect(screen.getAllByRole('slider', { name: /Hz, decibels/ })).toHaveLength(7);
    fireEvent.click(screen.getByRole('button', { name: 'BASS' }));
    expect(screen.getByRole('button', { name: 'BASS' })).toHaveAttribute('aria-pressed', 'true');
    expect(savedSettings().eq).toEqual([...EQ_PRESETS.bass]);
    fireEvent.change(screen.getByRole('slider', { name: '60 Hz, decibels' }), { target: { value: '-4' } });
    expect(screen.getByRole('button', { name: 'BASS' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('collapses to the shade view and back', () => {
    render(<ForgeDeck open onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse deck' }));
    expect(screen.queryByRole('slider', { name: 'Seek' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse deck' }));
    expect(screen.getByRole('slider', { name: 'Seek' })).toBeInTheDocument();
  });

  it('keeps one draw loop while settings change instead of restarting it per tick', () => {
    const cancel = vi.spyOn(window, 'cancelAnimationFrame');
    render(<ForgeDeck open onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'VIS' }));
    const before = cancel.mock.calls.length;
    const slider = screen.getAllByRole('slider').find((el) => el.closest('label')?.textContent?.startsWith('Sensitivity'))!;
    for (const v of ['0.6', '0.8', '1.0', '1.4', '2.0']) fireEvent.change(slider, { target: { value: v } });
    expect(cancel.mock.calls.length).toBe(before);
    expect(savedSettings().sensitivity).toBe(2);
  });

  it('switches skins with K and closes on Escape, but ignores keys while typing', () => {
    const onClose = vi.fn();
    render(
      <>
        <input aria-label="search" />
        <ForgeDeck open onClose={onClose} />
      </>,
    );
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'search' }), { key: 'v' });
    expect(screen.getByRole('button', { name: /Visualizer: bars/ })).toBeInTheDocument();

    act(() => {
      fireEvent.keyDown(window, { key: 'k' });
    });
    expect(savedSettings().skin).toBe('m-blachford') // first palette after 'auto';
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
