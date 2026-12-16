import { useContext } from 'react';
import { ChatUnreadContext } from './ChatUnreadProvider.tsx';
import type { ChatUnreadContextValue } from './ChatUnreadProvider.tsx';

export function useChatUnread(): ChatUnreadContextValue {
  const ctx = useContext(ChatUnreadContext);
  if (!ctx) throw new Error('useChatUnread must be used within ChatUnreadProvider');
  return ctx;
}
