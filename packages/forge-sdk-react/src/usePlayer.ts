import { useContext } from 'react';
import { PlayerContext } from './PlayerProvider.tsx';
import type { PlayerContextValue } from './PlayerProvider.tsx';

export function usePlayer(): PlayerContextValue {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used within a PlayerProvider');
  return ctx;
}
