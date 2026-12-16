import { describe, expect, it } from 'vitest';
import type { Folder } from '@forge/sdk';
import { findPhotosFolder, PHOTOS_FOLDER_NAME } from './photosFolder.ts';

function folder(id: number, name: string): Folder {
  return { id, owner_id: 1, name, parent_folder_id: null, created_at: '2026-06-02T00:00:00Z' };
}

describe('findPhotosFolder', () => {
  it('returns an exact "Photos" match', () => {
    const folders = [folder(3, 'Docs'), folder(7, 'Photos')];
    expect(findPhotosFolder(folders)?.id).toBe(7);
  });

  it('matches case-insensitively', () => {
    expect(findPhotosFolder([folder(1, 'photos')])?.id).toBe(1);
    expect(findPhotosFolder([folder(2, 'PHOTOS')])?.id).toBe(2);
  });

  it('returns null when no folder matches', () => {
    expect(findPhotosFolder([folder(1, 'Docs'), folder(2, 'Music')])).toBeNull();
  });

  it('returns null for an empty list', () => {
    expect(findPhotosFolder([])).toBeNull();
  });

  it('exports the canonical folder name', () => {
    expect(PHOTOS_FOLDER_NAME).toBe('Photos');
  });
});
