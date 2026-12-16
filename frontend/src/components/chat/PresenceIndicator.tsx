import { usePresence } from '../../hooks/usePresence.ts';

interface PresenceIndicatorProps {
  userId: number;
}

export function PresenceIndicator({ userId }: PresenceIndicatorProps) {
  const { isOnline } = usePresence();
  const online = isOnline(userId);

  return (
    <span
      className={`inline-block w-2 h-2 rounded-full flex-shrink-0 ${
        online ? 'bg-success' : 'bg-text-muted'
      }`}
      title={online ? 'Online' : 'Offline'}
      aria-label={online ? 'Online' : 'Offline'}
    />
  );
}
