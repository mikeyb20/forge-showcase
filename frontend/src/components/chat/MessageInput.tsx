import { useCallback, useRef, useState } from 'react';
import { Paperclip, Send, X } from 'lucide-react';
import { formatBytes } from '@forge/sdk';
import type { FileRecord } from '@forge/sdk';
import { useChat } from '../../hooks/useChat.ts';
import { logger } from '../../utils/logger.ts';
import { fileRecordToMessageAttachment } from '../../utils/chatAttachment.ts';
import { uploadBrowserFile } from '../../utils/uploadFile.ts';

export function MessageInput() {
  const { sendMessage, sendTyping, activeChannelId } = useChat();
  const [content, setContent] = useState('');
  const [attachment, setAttachment] = useState<FileRecord | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleSend = useCallback(() => {
    if (uploading) return;
    if (!content.trim() && !attachment) return;
    sendMessage(content, attachment ? fileRecordToMessageAttachment(attachment) : undefined);
    setContent('');
    setAttachment(null);
    setUploadError(null);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  }, [content, attachment, uploading, sendMessage]);

  const handleFileSelect = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // reset so re-selecting the same file fires onChange
    if (!file) return;
    setUploadError(null);
    setUploading(true);
    try {
      const result = await uploadBrowserFile(file);
      setAttachment(result);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed');
      logger.warn('api', 'Attachment upload failed', err);
    } finally {
      setUploading(false);
    }
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    },
    [handleSend],
  );

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      setContent(e.target.value);
      sendTyping();

      const el = e.target;
      el.style.height = 'auto';
      el.style.height = Math.min(el.scrollHeight, 160) + 'px';
    },
    [sendTyping],
  );

  if (activeChannelId === null) return null;

  return (
    <div className="border-t border-border-default p-3 bg-surface-primary">
      <StagedAttachment
        attachment={attachment}
        uploading={uploading}
        uploadError={uploadError}
        onRemove={() => setAttachment(null)}
      />

      <div className="flex items-end gap-2">
        <button
          onClick={() => fileInputRef.current?.click()}
          disabled={uploading || attachment !== null}
          className="p-2.5 rounded-lg text-text-muted hover:text-text-primary
                     hover:bg-surface-tertiary transition-colors disabled:opacity-50
                     disabled:cursor-not-allowed flex-shrink-0"
          aria-label="Attach file"
        >
          <Paperclip className="w-4 h-4" />
        </button>
        <input ref={fileInputRef} type="file" className="hidden" onChange={handleFileSelect} />

        <textarea
          ref={textareaRef}
          value={content}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          placeholder="Type a message…"
          title="Enter sends. Shift+Enter starts a new line."
          aria-label="Message (Enter sends, Shift+Enter starts a new line)"
          rows={1}
          className="flex-1 bg-surface-tertiary border border-border-default rounded-lg px-4 py-2.5
                     text-sm text-text-primary placeholder:text-text-muted resize-none
                     focus:outline-none focus:ring-1 focus:ring-accent
                     max-h-40 overflow-y-auto"
        />

        <button
          onClick={handleSend}
          disabled={uploading || (!content.trim() && !attachment)}
          className="p-2.5 rounded-lg bg-accent text-on-accent hover:opacity-90
                     transition-opacity disabled:opacity-50 disabled:cursor-not-allowed
                     flex-shrink-0"
          aria-label="Send message"
        >
          <Send className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

function StagedAttachment({
  attachment,
  uploading,
  uploadError,
  onRemove,
}: {
  attachment: FileRecord | null;
  uploading: boolean;
  uploadError: string | null;
  onRemove: () => void;
}) {
  if (!attachment && !uploading && !uploadError) return null;
  return (
    <div className="mb-2 flex items-center gap-2 text-sm">
      {uploading ? (
        <span className="text-text-muted">Uploading…</span>
      ) : uploadError ? (
        <span className="text-error">{uploadError}</span>
      ) : attachment ? (
        <span className="flex items-center gap-2 px-3 py-1.5 rounded-md bg-surface-tertiary
                         border border-border-default max-w-xs">
          <Paperclip size={14} className="text-text-muted shrink-0" />
          <span className="min-w-0 truncate text-text-primary">{attachment.filename}</span>
          <span className="text-xs text-text-muted shrink-0">
            {formatBytes(attachment.size_bytes, { maxUnit: 'GB' })}
          </span>
          <button
            onClick={onRemove}
            className="text-text-muted hover:text-text-primary shrink-0"
            aria-label="Remove attachment"
          >
            <X size={14} />
          </button>
        </span>
      ) : null}
    </div>
  );
}
