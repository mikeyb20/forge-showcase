import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Hash, Users } from 'lucide-react';
import type { Channel } from '@forge/sdk';
import { chatApi } from '@forge/sdk';
import { useChat } from '../../hooks/useChat.ts';
import { Spinner } from '../common/Spinner.tsx';
import { logger } from '../../utils/logger.ts';

export function ChannelDiscoverPanel({ onClose }: { onClose: () => void }) {
  const { refreshChannels, setActiveChannelId } = useChat();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [loading, setLoading] = useState(true);
  const [joiningId, setJoiningId] = useState<number | null>(null);

  const loadChannels = useCallback(async () => {
    try {
      const list = await chatApi.discoverChannels();
      setChannels(list);
    } catch (e) {
      logger.warn('chat', 'Failed to load public channels', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadChannels();
  }, [loadChannels]);

  async function handleJoin(channelId: number) {
    setJoiningId(channelId);
    try {
      await chatApi.joinChannel(channelId);
      setChannels((prev) =>
        prev.map((ch) => (ch.id === channelId ? { ...ch, isMember: true } : ch)),
      );
      await refreshChannels();
      setActiveChannelId(channelId);
      onClose();
    } catch (e) {
      logger.warn('chat', 'Failed to join channel', e);
    } finally {
      setJoiningId(null);
    }
  }

  return (
    <div>
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          onClick={onClose}
          className="p-0.5 rounded text-text-muted hover:text-text-primary hover:bg-surface-tertiary"
          aria-label="Back"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
          Browse Channels
        </span>
      </div>

      {loading ? (
        <div className="flex justify-center py-8">
          <Spinner size="sm" />
        </div>
      ) : channels.length === 0 ? (
        <p className="text-text-muted text-sm px-3 py-4">
          No public channels available.
        </p>
      ) : (
        <div className="flex flex-col gap-0.5 px-2 py-1">
          {channels.map((channel) => (
            <div
              key={channel.id}
              className="flex items-center gap-2 rounded-md px-3 py-2 text-sm"
            >
              <Hash className="w-4 h-4 flex-shrink-0 text-text-muted" />
              <div className="flex-1 min-w-0">
                <div className="font-medium text-text-primary truncate">
                  {channel.name || `Channel #${channel.id}`}
                </div>
                <div className="flex items-center gap-1 text-xs text-text-muted">
                  <Users className="w-3 h-3" />
                  <span>{channel.memberCount ?? 0}</span>
                </div>
              </div>
              {channel.isMember ? (
                <span className="text-xs text-text-muted px-2 py-1">Joined</span>
              ) : (
                <button
                  onClick={() => handleJoin(channel.id)}
                  disabled={joiningId === channel.id}
                  className="text-xs font-medium text-accent hover:bg-accent/10 rounded px-2 py-1
                             disabled:opacity-50"
                >
                  {joiningId === channel.id ? 'Joining...' : 'Join'}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
