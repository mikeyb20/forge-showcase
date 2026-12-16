import { useRetryingImage } from '@forge/sdk-react';
import { Paperclip } from 'lucide-react';
import { imagesApi, isImageFile, formatBytes } from '@forge/sdk';
import type { FileRecord, MessageAttachment as MessageAttachmentType } from '@forge/sdk';
import { attachmentToFileRecord } from '../../utils/chatAttachment.ts';

interface MessageAttachmentProps {
  attachment: MessageAttachmentType;
  ownerId: number;
  createdAt: string;
  onPreview: (file: FileRecord) => void;
}

export function MessageAttachment({
  attachment,
  ownerId,
  createdAt,
  onPreview,
}: MessageAttachmentProps) {
  const thumb = useRetryingImage(imagesApi.thumbnailUrl(attachment.fileId));
  const file = attachmentToFileRecord(attachment, ownerId, createdAt);
  const isImage = isImageFile({ mime_type: attachment.mimeType });

  if (isImage && !thumb.failed) {
    return (
      <button onClick={() => onPreview(file)} className="mt-1 block" aria-label={attachment.filename}>
        <img
          src={thumb.src}
          alt={attachment.filename}
          onError={thumb.onError}
          className="max-h-48 rounded-md border border-border-default object-cover"
        />
      </button>
    );
  }

  return (
    <button
      onClick={() => onPreview(file)}
      className="mt-1 flex items-center gap-2 px-3 py-2 rounded-md bg-surface-tertiary
                 border border-border-default hover:bg-surface-secondary max-w-xs text-left"
    >
      <Paperclip size={16} className="text-text-muted shrink-0" />
      <span className="min-w-0">
        <span className="block text-sm text-text-primary truncate">{attachment.filename}</span>
        <span className="block text-xs text-text-muted">{formatBytes(attachment.sizeBytes, { maxUnit: 'GB' })}</span>
      </span>
    </button>
  );
}
