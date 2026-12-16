import { useState, useRef, useEffect } from 'react';
import { Hash, MessageSquare, Users, Plus, Check, X, Globe, Lock, Compass } from 'lucide-react';
import { useChat } from '../../hooks/useChat.ts';
import { Spinner } from '../common/Spinner.tsx';
import { ChannelDiscoverPanel } from './ChannelDiscoverPanel.tsx';
import { logger } from '../../utils/logger.ts';

function ChannelIcon({ type }: { type: string }) {
  if (type === 'direct') return <MessageSquare className="w-4 h-4 flex-shrink-0" />;
  if (type === 'group') return <Users className="w-4 h-4 flex-shrink-0" />;
  return <Hash className="w-4 h-4 flex-shrink-0" />;
}

function NewChannelForm({ onDone }: { onDone: () => void }) {
  const { createChannel } = useChat();
  const [name, setName] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  async function handleSubmit() {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSubmitting(true);
    setError(null);
    try {
      await createChannel(trimmed, isPublic);
      onDone();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Failed to create channel';
      setError(msg);
      logger.warn('chat', 'Failed to create channel', e);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="px-2 py-1">
      <div className="flex items-center gap-1">
        <Hash className="w-4 h-4 flex-shrink-0 text-text-muted" />
        <input
          ref={inputRef}
          type="text"
          value={name}
          onChange={(e) => { setName(e.target.value); setError(null); }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleSubmit();
            if (e.key === 'Escape') onDone();
          }}
          placeholder="channel-name"
          disabled={submitting}
          className="flex-1 min-w-0 bg-surface-tertiary rounded px-2 py-1 text-sm
                     text-text-primary placeholder:text-text-muted outline-none
                     focus:ring-1 focus:ring-accent disabled:opacity-50"
        />
        <button
          onClick={handleSubmit}
          disabled={submitting || !name.trim()}
          className="p-1 rounded text-accent hover:bg-accent/10 disabled:opacity-30"
          aria-label="Confirm"
        >
          <Check className="w-4 h-4" />
        </button>
        <button
          onClick={onDone}
          disabled={submitting}
          className="p-1 rounded text-text-muted hover:bg-surface-tertiary"
          aria-label="Cancel"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <button
        type="button"
        onClick={() => setIsPublic((v) => !v)}
        className="flex items-center gap-1.5 mt-1.5 ml-6 text-xs text-text-muted hover:text-text-secondary"
      >
        {isPublic ? (
          <Globe className="w-3.5 h-3.5 text-accent" />
        ) : (
          <Lock className="w-3.5 h-3.5" />
        )}
        <span>{isPublic ? 'Public' : 'Private'}</span>
      </button>
      {error && (
        <p className="text-xs text-error mt-1 px-6">{error}</p>
      )}
    </div>
  );
}

interface ChannelListProps {
  /** Called after a channel is picked (the chat page uses it to leave the phone-width list). */
  onSelect?: (channelId: number) => void;
}

export function ChannelList({ onSelect }: ChannelListProps = {}) {
  const { channels, channelsLoading, activeChannelId, setActiveChannelId } = useChat();
  const [creating, setCreating] = useState(false);
  const [discovering, setDiscovering] = useState(false);

  if (channelsLoading) {
    return (
      <div className="flex justify-center py-8">
        <Spinner size="sm" />
      </div>
    );
  }

  if (discovering) {
    return <ChannelDiscoverPanel onClose={() => setDiscovering(false)} />;
  }

  return (
    <div>
      <div className="flex items-center justify-between px-3 py-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
          Channels
        </span>
        <button
          onClick={() => setCreating(true)}
          className="p-0.5 rounded text-text-muted hover:text-text-primary hover:bg-surface-tertiary"
          aria-label="New channel"
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {creating && <NewChannelForm onDone={() => setCreating(false)} />}

      {channels.length === 0 && !creating && (
        <p className="text-text-muted text-sm px-3 py-2">
          No channels yet.
        </p>
      )}

      <nav className="flex flex-col gap-0.5 px-2 py-1" aria-label="Chat channels">
        {channels.map((channel) => {
          const isActive = channel.id === activeChannelId;
          const displayName = channel.name || `Channel #${channel.id}`;

          return (
            <button
              key={channel.id}
              onClick={() => {
                setActiveChannelId(channel.id);
                onSelect?.(channel.id);
              }}
              className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium
                         transition-colors text-left w-full
                         ${isActive
                           ? 'bg-accent/15 text-accent'
                           : 'text-text-secondary hover:bg-surface-tertiary hover:text-text-primary'
                         }`}
              aria-current={isActive ? 'page' : undefined}
            >
              <ChannelIcon type={channel.type} />
              <span className="truncate flex-1">{displayName}</span>

              {channel.isPublic && (
                <Globe className="w-3 h-3 text-text-muted flex-shrink-0" />
              )}

              {channel.unreadCount > 0 && (
                <span
                  className="ml-auto min-w-5 h-5 flex items-center justify-center rounded-full
                             bg-accent text-on-accent text-xs font-semibold px-1.5"
                >
                  {channel.unreadCount > 99 ? '99+' : channel.unreadCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <button
        onClick={() => setDiscovering(true)}
        className="flex items-center gap-2 w-full px-5 py-2 text-sm text-text-muted
                   hover:text-text-secondary hover:bg-surface-tertiary transition-colors"
      >
        <Compass className="w-4 h-4" />
        <span>Browse Channels</span>
      </button>
    </div>
  );
}
