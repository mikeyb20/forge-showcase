import type { FileRecord, MessageAttachment } from '@forge/sdk';

/** Composer: an uploaded FileRecord → the wire/optimistic attachment (chunk-76 shape). */
export function fileRecordToMessageAttachment(f: FileRecord): MessageAttachment {
  return {
    fileId: f.id,
    filename: f.filename,
    mimeType: f.mime_type ?? '',
    sizeBytes: f.size_bytes,
  };
}

/**
 * Renderer: a message's attachment → a FileRecord good enough to drive
 * FilePreviewModal / getPreviewKind / thumbnailUrl. owner_id/created_at come from
 * the carrying message; folder_id/parent_version_id are unknown (and unused here).
 */
export function attachmentToFileRecord(
  a: MessageAttachment,
  ownerId: number,
  createdAt: string,
): FileRecord {
  return {
    id: a.fileId,
    owner_id: ownerId,
    folder_id: null,
    filename: a.filename,
    mime_type: a.mimeType,
    size_bytes: a.sizeBytes,
    parent_version_id: null,
    created_at: createdAt,
  };
}
