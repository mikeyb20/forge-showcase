import type { FileRecord, MessageAttachment } from '@forge/sdk';

/** Composer: an uploaded FileRecord → the chunk-76 attachment passed to sendMessage(). */
export function fileRecordToMessageAttachment(f: FileRecord): MessageAttachment {
  return {
    fileId: f.id,
    filename: f.filename,
    mimeType: f.mime_type ?? '',
    sizeBytes: f.size_bytes,
  };
}

/**
 * Renderer: a message's attachment → a FileRecord good enough for isImageFile() /
 * thumbnailUrl and the FileDetail nav. owner_id/created_at come from the carrying
 * message; folder_id/parent_version_id are null (unknown, unused here). Size
 * formatting uses formatBytes from @forge/sdk — not re-implemented.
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
