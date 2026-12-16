import { useContext } from 'react';
import { ChatContext } from './ChatProvider.tsx';
import type { ChatContextValue } from './ChatProvider.tsx';

export function useChat(): ChatContextValue {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error('useChat must be used within a ChatProvider');
  return ctx;
}
