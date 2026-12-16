import type { FileRecord } from '../types/file.ts';
import { isImageFile } from '../api/images.ts';

/** Text files larger than this skip inline preview (fetch+render would be heavy). */
export const TEXT_PREVIEW_MAX_BYTES = 256 * 1024;

/** Non-`text/*` MIME types we still treat as previewable plain text. */
const TEXT_MIME_ALLOW = new Set([
  'application/json',
  'application/xml',
  'application/javascript',
  'application/x-yaml',
  'application/x-sh',
]);

export function isTextFile(file: Pick<FileRecord, 'mime_type'>): boolean {
  const mime = file.mime_type;
  if (!mime) return false;
  return mime.startsWith('text/') || TEXT_MIME_ALLOW.has(mime);
}

/** PDFs larger than this skip inline preview (pdf.js loads the whole doc). */
export const PDF_PREVIEW_MAX_BYTES = 25 * 1024 * 1024; // 25 MB

export function isPdfFile(file: Pick<FileRecord, 'mime_type'>): boolean {
  return file.mime_type === 'application/pdf';
}

export type PreviewKind = 'image' | 'text' | 'pdf' | 'none';

/**
 * Decide whether (and how) a file previews inline. Pure; shared by web + mobile.
 * Text only previews under TEXT_PREVIEW_MAX_BYTES; everything unhandled is 'none'
 * (callers fall back to download/share).
 */
export function getPreviewKind(
  file: Pick<FileRecord, 'mime_type' | 'size_bytes'>,
): PreviewKind {
  if (isImageFile(file)) return 'image';
  if (isPdfFile(file) && file.size_bytes <= PDF_PREVIEW_MAX_BYTES) return 'pdf';
  if (isTextFile(file) && file.size_bytes <= TEXT_PREVIEW_MAX_BYTES) return 'text';
  return 'none';
}
