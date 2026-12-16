import { useCallback, useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ChevronLeft, Trash2, Users } from 'lucide-react';
import { OverflowMenu } from '../components/ui/OverflowMenu.tsx';
import { AppShell } from '../components/layout/AppShell.tsx';
import { ChannelList } from '../components/chat/ChannelList.tsx';
import { MessageList } from '../components/chat/MessageList.tsx';
import { MessageInput } from '../components/chat/MessageInput.tsx';
import { TypingIndicator } from '../components/chat/TypingIndicator.tsx';
import { MemberManagePanel } from '../components/chat/MemberManagePanel.tsx';
import { useAuth } from '../hooks/useAuth.ts';
import { useChat } from '../hooks/useChat.ts';
import { useWebSocket } from '../hooks/useWebSocket.ts';
import { logger } from '../utils/logger.ts';

export function ChatPage() {
  const { channelId } = useParams<{ channelId?: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const {
    channels,
    channelsLoading,
    activeChannelId,
    setActiveChannelId,
    deleteChannel,
  } = useChat();
  const ws = useWebSocket();
  const [membersChannelId, setMembersChannelId] = useState<number | null>(null);
  const showMembers = membersChannelId === activeChannelId && activeChannelId !== null;
  // Below the md breakpoint there's room for one pane: the channel list or the open
  // channel. The list shows when no channel is open, or after Back until a
  // channel is opened again (from the list, the discover panel or a URL).
  const [backFromChannelId, setBackFromChannelId] = useState<number | null>(null);
  // Sync URL param → active channel (only fires when URL changes)
  useEffect(() => {
    if (!channelId) return;
    const id = parseInt(channelId, 10);
    if (!isNaN(id)) setActiveChannelId(id);
  }, [channelId, setActiveChannelId]);

  // Auto-select first channel when no URL param
  useEffect(() => {
    if (channelId) return;
    if (channelsLoading || channels.length === 0) return;
    if (activeChannelId !== null) return;
    setActiveChannelId(channels[0].id);
    navigate(`/chat/${channels[0].id}`, { replace: true });
  }, [channelId, channels, channelsLoading, activeChannelId, setActiveChannelId, navigate]);

  // Sync active channel → URL (when clicking channel in sidebar)
  useEffect(() => {
    if (activeChannelId !== null) {
      const expected = `/chat/${activeChannelId}`;
      if (window.location.pathname !== expected) {
        navigate(expected, { replace: true });
      }
    }
  }, [activeChannelId, navigate]);

  const activeChannel = channels.find((ch) => ch.id === activeChannelId);
  const showListOnPhone =
    !activeChannel || (backFromChannelId !== null && backFromChannelId === activeChannelId);

  const handleArchive = useCallback(async () => {
    if (!activeChannel) return;
    const msg = `Delete channel "${activeChannel.name}"? The channel will be archived.`;
    if (!window.confirm(msg)) return;
    try {
      await deleteChannel(activeChannel.id);
    } catch (e) {
      logger.warn('chat', 'Failed to archive channel', e);
    }
  }, [activeChannel, deleteChannel]);

  return (
    <AppShell>
      <div className="flex h-full">
        {/* Channel sidebar */}
        <div
          className={`flex-shrink-0 bg-surface-secondary border-r border-border-default
                      overflow-y-auto md:block md:w-60 ${showListOnPhone ? 'block w-full' : 'hidden'}`}
        >
          <div className="px-3 py-3 border-b border-border-default">
            <h2 className="text-sm font-semibold text-text-primary">Chat</h2>
          </div>
          <ChannelList onSelect={() => setBackFromChannelId(null)} />
        </div>

        {/* Main chat area */}
        <div
          className={`flex-1 flex-col min-w-0 relative md:flex ${showListOnPhone ? 'hidden' : 'flex'}`}
        >
          {/* Channel header */}
          {activeChannel && (
            <div
              className="flex items-center gap-3 px-4 py-3 border-b border-border-default
                          bg-surface-primary flex-shrink-0"
            >
              <button
                onClick={() => setBackFromChannelId(activeChannelId)}
                className="md:hidden -ml-2 p-1 rounded text-text-muted hover:text-text-primary
                           hover:bg-surface-tertiary"
                aria-label="Back to channels"
                title="Channels"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
              <h2 className="text-sm font-semibold text-text-primary truncate">
                {activeChannel.name || `Channel #${activeChannel.id}`}
              </h2>
              {activeChannel.memberCount !== undefined && (
                <span className="text-xs text-text-muted whitespace-nowrap">
                  {activeChannel.memberCount}{' '}
                  {activeChannel.memberCount === 1 ? 'member' : 'members'}
                </span>
              )}
              <div className="ml-auto flex items-center gap-2">
                <button
                  onClick={() => setMembersChannelId(showMembers ? null : activeChannelId)}
                  className={`p-1 rounded transition-colors ${
                    showMembers
                      ? 'text-accent bg-accent/10'
                      : 'text-text-muted hover:text-text-primary hover:bg-surface-tertiary'
                  }`}
                  aria-label="Members"
                  title="Members"
                >
                  <Users className="w-4 h-4" />
                </button>
                <span
                  className={`w-2 h-2 rounded-full ${
                    ws.isConnected ? 'bg-success' : 'bg-error'
                  }`}
                  title={ws.isConnected ? 'Connected' : 'Disconnected'}
                />
                {/* Fix 62: Delete sits in the ⋯ menu, not as a bare trash icon. */}
                <OverflowMenu
                  label="Channel actions"
                  items={[
                    {
                      label: 'Delete channel',
                      icon: <Trash2 className="w-4 h-4" aria-hidden="true" />,
                      danger: true,
                      hidden: !(user?.id === activeChannel.createdBy || user?.role === 'admin'),
                      onSelect: () => void handleArchive(),
                    },
                  ]}
                />
              </div>
            </div>
          )}

          <MessageList key={activeChannelId ?? 'none'} />
          <TypingIndicator />
          <MessageInput />

          {/* Members panel overlay */}
          {showMembers && activeChannel && (
            <MemberManagePanel
              channelId={activeChannel.id}
              channelCreatedBy={activeChannel.createdBy}
              onClose={() => setMembersChannelId(null)}
            />
          )}
        </div>
      </div>
    </AppShell>
  );
}
