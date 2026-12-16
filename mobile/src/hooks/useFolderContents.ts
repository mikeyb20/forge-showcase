import { useCallback, useEffect, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { filesApi } from '@forge/sdk';
import type { Breadcrumb, FileRecord, Folder, SharedFolder } from '@forge/sdk';

type Cursor = { created_at: string; id: number };

export interface UseFolderContents {
  folders: Folder[];
  sharedFolders: SharedFolder[];
  files: FileRecord[];
  hasMore: boolean;
  loading: boolean;
  /** The last full load failed (fix list 70: shown as an error state, not an empty folder). */
  error: string | null;
  refreshing: boolean;
  refresh: () => void;
  loadMore: () => void;
}

export function useFolderContents(folderId: number | null): UseFolderContents {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [sharedFolders, setSharedFolders] = useState<SharedFolder[]>([]);
  const [files, setFiles] = useState<FileRecord[]>([]);
  // breadcrumbs are stored for future header use; not rendered yet.
  const [, setBreadcrumbs] = useState<Breadcrumb[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [cursor, setCursor] = useState<Cursor | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchContents = useCallback(
    async (append: boolean, currentCursor: Cursor | undefined) => {
      if (!append) setLoading(true);
      try {
        if (folderId === null) {
          if (append && currentCursor) {
            const data = await filesApi.list(
              { cursor_created_at: currentCursor.created_at, cursor_id: currentCursor.id },
              undefined,
              0,
            );
            setFiles((prev) => [...prev, ...data.files]);
            setHasMore(data.has_more);
            setCursor(data.next_cursor);
          } else {
            const [foldersData, filesData] = await Promise.all([
              filesApi.listRootFolders(),
              filesApi.list(undefined, undefined, 0),
            ]);
            setFolders(foldersData.folders);
            setSharedFolders(foldersData.shared ?? []);
            setFiles(filesData.files);
            setBreadcrumbs([]);
            setHasMore(filesData.has_more);
            setCursor(filesData.next_cursor);
          }
        } else {
          if (append && currentCursor) {
            const data = await filesApi.list(
              { cursor_created_at: currentCursor.created_at, cursor_id: currentCursor.id },
              undefined,
              folderId,
            );
            setFiles((prev) => [...prev, ...data.files]);
            setHasMore(data.has_more);
            setCursor(data.next_cursor);
          } else {
            const data = await filesApi.getFolder(folderId);
            setFolders(data.subfolders);
            setSharedFolders([]);
            setFiles(data.files);
            setBreadcrumbs(data.breadcrumbs);
            setHasMore(data.has_more);
            setCursor(data.next_cursor);
          }
        }
        if (!append) setError(null);
      } catch (e) {
        // A failed first page shows the screen's error state; a failed next page keeps the
        // list (pull to refresh retries). No SDK logger exists in mobile yet.
        console.warn('Failed to fetch folder contents', e);
        if (!append) setError(e instanceof Error ? e.message : 'Unknown error');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [folderId],
  );

  useEffect(() => {
    fetchContents(false, undefined);
  }, [fetchContents]);

  useFocusEffect(
    useCallback(() => {
      fetchContents(false, undefined);
    }, [fetchContents]),
  );

  const refresh = useCallback(() => {
    setRefreshing(true);
    fetchContents(false, undefined);
  }, [fetchContents]);

  const loadMore = useCallback(() => {
    if (hasMore && !loading && cursor) {
      fetchContents(true, cursor);
    }
  }, [hasMore, loading, cursor, fetchContents]);

  return {
    folders,
    sharedFolders,
    files,
    hasMore,
    loading,
    error,
    refreshing,
    refresh,
    loadMore,
  };
}
