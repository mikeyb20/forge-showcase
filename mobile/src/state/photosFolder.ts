import type { Folder } from '@forge/sdk';

export const PHOTOS_FOLDER_NAME = 'Photos';

// Case-insensitive match among root folders. Pure; async get-or-create lives in usePhotosFolder.
export function findPhotosFolder(
  folders: Folder[],
  name: string = PHOTOS_FOLDER_NAME,
): Folder | null {
  const target = name.toLowerCase();
  for (const f of folders) {
    if (f.name.toLowerCase() === target) return f;
  }
  return null;
}
