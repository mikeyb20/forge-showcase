import { useContext } from 'react';
import { PlayerContext } from '../context/PlayerContext.tsx';
import type { PlayerContextValue } from '../context/PlayerContext.tsx';

export function usePlayer(): PlayerContextValue {
  const context = useContext(PlayerContext);
  if (context === null) {
    throw new Error('usePlayer must be used within a PlayerProvider');
  }
  return context;
}
