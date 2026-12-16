import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const player = { crossfadeDuration: 0, setCrossfadeDuration: vi.fn() };
vi.mock('../../hooks/usePlayer.ts', () => ({ usePlayer: () => player }));

const { CrossfadeSetting } = await import('./CrossfadeSetting.tsx');

describe('CrossfadeSetting', () => {
  beforeEach(() => {
    player.crossfadeDuration = 0;
    player.setCrossfadeDuration.mockClear();
  });

  it('shows Off at 0 and sets the player crossfade from the slider', () => {
    render(<CrossfadeSetting />);
    expect(screen.getByText('Off')).toBeInTheDocument();
    const slider = screen.getByRole('slider', { name: 'Crossfade' });
    expect(slider).toHaveAttribute('max', '12');
    fireEvent.change(slider, { target: { value: '5' } });
    expect(player.setCrossfadeDuration).toHaveBeenCalledWith(5);
  });

  it('shows the current value in seconds', () => {
    player.crossfadeDuration = 4;
    render(<CrossfadeSetting />);
    expect(screen.getByText('4 s')).toBeInTheDocument();
  });
});
