import { describe, expect, test } from 'vitest';
import type { FileRecord } from '@forge/sdk';
import {
  attachmentToFileRecord,
  fileRecordToMessageAttachment,
} from './chatAttachment.ts';

const rec = (over: Partial<FileRecord> = {}): FileRecord => ({
  id: 7,
  owner_id: 3,
  folder_id: null,
  filename: 'a.png',
  mime_type: 'image/png',
  size_bytes: 1024,
  parent_version_id: null,
  created_at: '2026-06-07T00:00:00Z',
  ...over,
});

describe('fileRecordToMessageAttachment', () => {
  test('maps all fields', () => {
    expect(fileRecordToMessageAttachment(rec())).toEqual({
      fileId: 7,
      filename: 'a.png',
      mimeType: 'image/png',
      sizeBytes: 1024,
    });
  });
  test('null mime_type → empty string', () => {
    expect(fileRecordToMessageAttachment(rec({ mime_type: null })).mimeType).toBe('');
  });
});

describe('attachmentToFileRecord', () => {
  test('builds a valid FileRecord from attachment + message context', () => {
    const f = attachmentToFileRecord(
      { fileId: 9, filename: 'b.pdf', mimeType: 'application/pdf', sizeBytes: 50 },
      42,
      '2026-06-07T01:00:00Z',
    );
    expect(f).toEqual({
      id: 9,
      owner_id: 42,
      folder_id: null,
      filename: 'b.pdf',
      mime_type: 'application/pdf',
      size_bytes: 50,
      parent_version_id: null,
      created_at: '2026-06-07T01:00:00Z',
    });
  });
  test('round-trips the 4 attachment fields with fileRecordToMessageAttachment', () => {
    const a = { fileId: 9, filename: 'b.pdf', mimeType: 'application/pdf', sizeBytes: 50 };
    expect(fileRecordToMessageAttachment(attachmentToFileRecord(a, 1, 'x'))).toEqual(a);
  });
});
