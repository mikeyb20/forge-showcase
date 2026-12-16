import { useEffect } from 'react';
import { AppState } from 'react-native';

export function useMarkReadOnForeground(
  isFocused: boolean,
  markChannelRead: () => void,
): void {
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active' && isFocused) markChannelRead();
    });
    return () => sub.remove();
  }, [isFocused, markChannelRead]);
}
