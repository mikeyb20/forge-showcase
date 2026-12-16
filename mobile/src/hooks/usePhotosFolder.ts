import { useCallback, useEffect, useRef, useState } from 'react';
import { filesApi } from '@forge/sdk';
import { findPhotosFolder, PHOTOS_FOLDER_NAME } from '../state/photosFolder.ts';

export interface PhotosFolderApi {
  folderId: number | null; // known id (for display/disable), null until resolved
  ensure: () => Promise<number>; // returns existing-or-newly-created id
  loading: boolean;
}

export function usePhotosFolder(): PhotosFolderApi {
  const [folderId, setFolderId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const idRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await filesApi.listRootFolders();
        const existing = findPhotosFolder(res.folders);
        if (active && existing) {
          idRef.current = existing.id;
          setFolderId(existing.id);
        }
      } catch {
        /* best-effort; ensure() will retry/create on demand */
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const ensure = useCallback(async (): Promise<number> => {
    if (idRef.current !== null) return idRef.current;
    const res = await filesApi.listRootFolders();
    const folder =
      findPhotosFolder(res.folders) ?? (await filesApi.createFolder(PHOTOS_FOLDER_NAME));
    idRef.current = folder.id;
    setFolderId(folder.id);
    return folder.id;
  }, []);

  return { folderId, ensure, loading };
}
