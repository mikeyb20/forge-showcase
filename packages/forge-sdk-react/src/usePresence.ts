import { useContext } from 'react';
import { PresenceContext } from './PresenceProvider.tsx';
import type { PresenceContextValue } from './PresenceProvider.tsx';

export function usePresence(): PresenceContextValue {
  const ctx = useContext(PresenceContext);
  if (!ctx) throw new Error('usePresence must be used within a PresenceProvider');
  return ctx;
}
