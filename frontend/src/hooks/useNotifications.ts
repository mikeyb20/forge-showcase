import { useContext } from 'react';
import { NotificationContext } from '../context/NotificationContext.tsx';
import type { NotificationContextValue } from '../context/NotificationContext.tsx';

export function useNotifications(): NotificationContextValue {
  const ctx = useContext(NotificationContext);
  if (!ctx) throw new Error('useNotifications must be used within NotificationProvider');
  return ctx;
}
