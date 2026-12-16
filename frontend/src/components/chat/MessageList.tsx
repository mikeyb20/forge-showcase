import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pencil, Trash2, Check, X } from 'lucide-react';
import { chatTimeLabel, groupMessages, senderLabel, type ChatRow } from '@forge/sdk';
import { Markdown } from '../ui/Markdown.tsx';
import { useChat } from '../../hooks/useChat.ts';
import { useAuth } from '../../hooks/useAuth.ts';
import { Spinner } from '../common/Spinner.tsx';
import { Avatar } from '../ui/Avatar.tsx';
import { logger } from '../../utils/logger.ts';
import { FilePreviewModal } from '../files/FilePreviewModal.tsx';
import { MessageAttachment } from './MessageAttachment.tsx';
import type { FileRecord, Message } from '@forge/sdk';

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

interface BubbleActions {
  isAdmin: boolean;
  onEdit: (messageId: number, content: string) => Promise<void>;
  onDelete: (messageId: number) => Promise<void>;
  onPreview: (file: FileRecord) => void;
}

function MessageBubble({
  message,
  isOwn,
  isAdmin,
  onEdit,
  onDelete,
  onPreview,
  showTime = true,
}: BubbleActions & { message: Message; isOwn: boolean; showTime?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [editContent, setEditContent] = useState(message.content);
  const [actionLoading, setActionLoading] = useState(false);
  const editInputRef = useRef<HTMLTextAreaElement>(null);

  const at = new Date(message.createdAt);
  const exactTime = chatTimeLabel(at, TIME_ZONE);

  const handleStartEdit = () => {
    setEditContent(message.content);
    setEditing(true);
    setTimeout(() => editInputRef.current?.focus(), 0);
  };

  const handleCancelEdit = () => {
    setEditing(false);
    setEditContent(message.content);
  };

  const handleSaveEdit = async () => {
    if (!editContent.trim() || editContent.trim() === message.content) {
      handleCancelEdit();
      return;
    }
    setActionLoading(true);
    try {
      await onEdit(message.id, editContent.trim());
      setEditing(false);
    } finally {
      setActionLoading(false);
    }
  };

  const handleEditKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSaveEdit();
    }
    if (e.key === 'Escape') {
      handleCancelEdit();
    }
  };

  const handleDelete = async () => {
    if (!confirm('Delete this message?')) return;
    setActionLoading(true);
    try {
      await onDelete(message.id);
    } finally {
      setActionLoading(false);
    }
  };

  const canEdit = isOwn && !message.isPending;
  const canDelete = (isOwn || isAdmin) && !message.isPending;

  // The shared .md styles (unlayered CSS, so they beat Tailwind utilities) colour text for
  // the page; an own bubble sits on the tonal fill, so its text, bold and links switch to
  // on-tonal here with !important instead of changing the shared Markdown styles. Tonal is a
  // light accent tint in light themes and today's accent fill in dark ones (fix item 62).
  const bubbleColours = isOwn
    ? 'bg-tonal text-on-tonal [&_.md]:text-on-tonal! [&_.md_strong]:text-on-tonal! [&_.md_a]:text-on-tonal! [&_.md_a]:underline'
    : 'bg-surface-tertiary text-text-primary';

  const actions = (canEdit || canDelete) && !editing && (
    <div className="hidden group-hover:flex items-center gap-1 flex-shrink-0">
      {canEdit && (
        <button
          onClick={handleStartEdit}
          className="p-1 text-text-muted hover:text-text-primary hover:bg-surface-tertiary
                     rounded transition-colors"
          aria-label="Edit message"
        >
          <Pencil className="w-3.5 h-3.5" />
        </button>
      )}
      {canDelete && (
        <button
          onClick={handleDelete}
          disabled={actionLoading}
          className="p-1 text-text-muted hover:text-error hover:bg-error/10
                     rounded transition-colors"
          aria-label="Delete message"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );

  const meta = (
    <span className="flex items-center gap-1.5 text-xs text-text-muted flex-shrink-0">
      {/* The run's first message has its time in the run header (fix 62); the rest on hover. */}
      {showTime && (
        <time dateTime={message.createdAt} className="hidden group-hover:inline">
          {exactTime}
        </time>
      )}
      {message.editedAt && <span className="italic">(edited)</span>}
      {message.isPending && <span className="italic">sending...</span>}
    </span>
  );

  return (
    <div
      data-testid="chat-message"
      className={`group flex w-full items-center gap-2 ${isOwn ? 'flex-row-reverse' : ''}
                  ${message.isPending ? 'opacity-60' : ''}`}
    >
      <div className={`min-w-0 max-w-[75%] flex flex-col ${isOwn ? 'items-end' : 'items-start'}`}>
        {editing ? (
          <div className="w-[min(32rem,70vw)]">
            <textarea
              ref={editInputRef}
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
              onKeyDown={handleEditKeyDown}
              className="w-full bg-surface-tertiary border border-border-default rounded-md px-3 py-2
                         text-sm text-text-primary resize-none focus:outline-none focus:ring-1
                         focus:ring-accent"
              rows={2}
              disabled={actionLoading}
            />
            <div className="flex items-center gap-2 mt-1">
              <button
                onClick={handleSaveEdit}
                disabled={actionLoading}
                className="p-1 text-success hover:bg-success/10 rounded transition-colors"
                aria-label="Save edit"
              >
                <Check className="w-4 h-4" />
              </button>
              <button
                onClick={handleCancelEdit}
                disabled={actionLoading}
                className="p-1 text-text-muted hover:bg-surface-tertiary rounded transition-colors"
                aria-label="Cancel edit"
              >
                <X className="w-4 h-4" />
              </button>
              <span className="text-xs text-text-muted">Enter to save, Esc to cancel</span>
            </div>
          </div>
        ) : (
          message.content && (
            <div
              title={at.toLocaleString()}
              className={`rounded-2xl px-3 py-1.5 text-sm break-words max-w-full ${bubbleColours}`}
            >
              <Markdown compact>{message.content}</Markdown>
            </div>
          )
        )}

        {message.attachment && (
          <MessageAttachment
            attachment={message.attachment}
            ownerId={message.senderId}
            createdAt={message.createdAt}
            onPreview={onPreview}
          />
        )}
      </div>
      {meta}
      {actions}
    </div>
  );
}

/** The sender's avatar, once per group (AC-72). Hover shows the name; a click pins it (AC-73). */
function SenderAvatar({ message }: { message: Message }) {
  const [open, setOpen] = useState(false);
  const name = senderLabel(message);
  return (
    <div className="relative flex-shrink-0 w-8">
      <button
        type="button"
        title={name}
        aria-label={name}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onBlur={() => setOpen(false)}
        className="rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <Avatar name={name} avatarPath={message.senderAvatarPath} userId={message.senderId} decorative />
      </button>
      {open && (
        <div
          role="tooltip"
          className="absolute left-0 top-9 z-10 whitespace-nowrap rounded-md border border-border-default
                     bg-surface-secondary px-2 py-1 text-xs text-text-primary shadow"
        >
          {name}
        </div>
      )}
    </div>
  );
}

function ChatRowView({ row, actions }: { row: ChatRow; actions: BubbleActions }) {
  if (row.kind !== 'group') {
    return (
      <div
        role="separator"
        aria-label={row.label}
        data-testid={`chat-${row.kind}-line`}
        className="text-center text-xs text-text-muted py-2"
      >
        {row.label}
      </div>
    );
  }
  const first = row.messages[0]!;
  return (
    <div
      data-testid="chat-group"
      className={`flex gap-2 px-4 py-1 ${row.isOwn ? 'justify-end' : 'justify-start'}`}
    >
      {!row.isOwn && <SenderAvatar message={first} />}
      <div className={`flex flex-col gap-1 min-w-0 flex-1 ${row.isOwn ? 'items-end' : 'items-start'}`}>
        {/* Fix 62: who and when, once per run (same sender within 5 min, CHAT_GROUP_GAP_MS). */}
        <div data-testid="chat-run-header" className="flex items-baseline gap-2 px-1 text-xs">
          {!row.isOwn && <span className="font-medium text-text-primary">{senderLabel(first)}</span>}
          <time dateTime={first.createdAt} className="text-text-muted">
            {chatTimeLabel(new Date(first.createdAt), TIME_ZONE)}
          </time>
        </div>
        {row.messages.map((m, i) => (
          <MessageBubble key={m.tempId || m.id} message={m} isOwn={row.isOwn} showTime={i > 0} {...actions} />
        ))}
      </div>
    </div>
  );
}

export function MessageList() {
  const {
    messages,
    messagesLoading,
    hasMoreMessages,
    loadMoreMessages,
    editMessage,
    deleteMessage,
    markChannelRead,
    activeChannelId,
  } = useChat();
  const { user } = useAuth();
  const [previewFile, setPreviewFile] = useState<FileRecord | null>(null);
  const rows = useMemo(() => groupMessages(messages, user?.id, TIME_ZONE), [messages, user?.id]);
  const actions: BubbleActions = useMemo(
    () => ({ isAdmin: user?.role === 'admin', onEdit: editMessage, onDelete: deleteMessage, onPreview: setPreviewFile }),
    [user?.role, editMessage, deleteMessage],
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const topSentinelRef = useRef<HTMLDivElement>(null);
  const isAtBottomRef = useRef(true);
  const prevMessageCountRef = useRef(0);
  const prevChannelIdRef = useRef<number | null>(null);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    isAtBottomRef.current =
      el.scrollHeight - el.scrollTop - el.clientHeight < 50;
  }, []);

  // Auto-scroll to bottom on new messages or channel switch
  useEffect(() => {
    logger.debug('chat', `MessageList auto-scroll effect: count=${messages.length} ch=${activeChannelId}`);
    const newCount = messages.length;
    const isNewChannel = prevChannelIdRef.current !== activeChannelId;

    if (isNewChannel) {
      bottomRef.current?.scrollIntoView();
      prevChannelIdRef.current = activeChannelId;
    } else if (newCount > prevMessageCountRef.current && isAtBottomRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }

    prevMessageCountRef.current = newCount;
  }, [messages.length, activeChannelId]);

  // Infinite scroll up for older messages
  useEffect(() => {
    logger.debug('chat', `MessageList observer effect: hasMore=${hasMoreMessages} loading=${messagesLoading}`);
    if (!hasMoreMessages || messagesLoading) return;

    const sentinel = topSentinelRef.current;
    const container = containerRef.current;
    if (!sentinel || !container) return;

    const observer = new IntersectionObserver(
      (entries) => {
        logger.debug('chat', `Observer fired: isIntersecting=${entries[0].isIntersecting} hasMore=${hasMoreMessages} loading=${messagesLoading}`);
        if (entries[0].isIntersecting && hasMoreMessages && !messagesLoading) {
          const prevScrollHeight = container.scrollHeight;
          loadMoreMessages().then(() => {
            requestAnimationFrame(() => {
              const newScrollHeight = container.scrollHeight;
              container.scrollTop = newScrollHeight - prevScrollHeight;
            });
          });
        }
      },
      { root: container, rootMargin: '100px' },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMoreMessages, messagesLoading, loadMoreMessages]);

  // Mark channel as read when messages are visible
  useEffect(() => {
    logger.debug('chat', `MessageList mark-read effect: count=${messages.length} ch=${activeChannelId}`);
    if (messages.length === 0 || activeChannelId === null) return;
    markChannelRead();
  }, [messages.length, activeChannelId, markChannelRead]);

  if (activeChannelId === null) {
    return (
      <div className="flex-1 flex items-center justify-center text-text-muted text-sm">
        Select a channel to start chatting
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      onScroll={handleScroll}
      className="flex-1 overflow-y-auto"
    >
      <div ref={topSentinelRef} className="h-1" />

      {messagesLoading && messages.length > 0 && (
        <div className="flex justify-center py-3">
          <Spinner size="sm" />
        </div>
      )}

      {!messagesLoading && messages.length === 0 && (
        <div className="flex items-center justify-center py-12 text-text-muted text-sm">
          No messages yet. Start the conversation!
        </div>
      )}

      {messagesLoading && messages.length === 0 && (
        <div className="flex justify-center py-12">
          <Spinner size="md" />
        </div>
      )}

      <div className="py-2">
        {rows.map((row) => (
          <ChatRowView key={row.key} row={row} actions={actions} />
        ))}
      </div>

      <div ref={bottomRef} />

      {previewFile && (
        <FilePreviewModal file={previewFile} onClose={() => setPreviewFile(null)} />
      )}
    </div>
  );
}
