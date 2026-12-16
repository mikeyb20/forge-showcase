import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUpDown, FolderPlus, Upload } from 'lucide-react';
import {
  coverKey, dashboardApi, fileCursorParams, filesApi, formatBytes, isAudioFile,
} from '@forge/sdk';
import { useCoverShades } from '@forge/sdk-react';
import { usePlayer } from '../../hooks/usePlayer.ts';
import { useAuth } from '../../hooks/useAuth.ts';
import { logger } from '../../utils/logger.ts';
import { InfiniteScroll } from '../common/InfiniteScroll.tsx';
import { Spinner } from '../common/Spinner.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { ErrorState } from '../ui/ErrorState.tsx';
import { PageHeader } from '../ui/PageHeader.tsx';
import { Button } from '../ui/Button.tsx';
import { BreadcrumbNav } from './BreadcrumbNav.tsx';
import { FolderCard } from './FolderCard.tsx';
import { sortFolders } from './folderView.ts';
import { FileCard } from './FileCard.tsx';
import { FilePreviewModal } from './FilePreviewModal.tsx';
import { UploadModal } from './UploadModal.tsx';
import { MoveModal } from './MoveModal.tsx';
import { ShareDialog } from './ShareDialog.tsx';
import { VersionHistory } from './VersionHistory.tsx';
import { AddToPlaylistPicker } from '../media/AddToPlaylistPicker.tsx';
import { ViewToggle } from './ViewToggle.tsx';
import type { ViewMode } from './ViewToggle.tsx';
import type {
  Breadcrumb, FileListCursor, FileRecord, FileSort, Folder, FolderPermissionLevel, SharedFolder,
} from '@forge/sdk';

interface FileBrowserProps {
  folderId: number | undefined;
}

const SORT_KEY = 'forge_files_sort';
const SORT_LABELS: Record<FileSort, string> = { name: 'Name', date: 'Newest', size: 'Largest' };

function readSort(): FileSort {
  const v = localStorage.getItem(SORT_KEY);
  return v === 'date' || v === 'size' || v === 'name' ? v : 'name';
}

/**
 * Small disk-space bar for the Files header (fix item 63), from the server's own stats
 * (GET /dashboard/stats, the System Stats widget's source). Hidden when the stats can't load.
 * Admin only: the stats endpoint is admin-only, so members never call it (T5).
 */
function DiskBar() {
  const [disk, setDisk] = useState<{ used: number; total: number } | null>(null);
  useEffect(() => {
    let live = true;
    dashboardApi
      .getStats()
      .then((s) => {
        if (live && s.disk_total_bytes > 0) setDisk({ used: s.disk_used_bytes, total: s.disk_total_bytes });
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, []);
  if (!disk) return null;
  const pct = Math.min(100, Math.max(0, (disk.used / disk.total) * 100));
  const free = formatBytes(Math.max(0, disk.total - disk.used), { maxUnit: 'TB' });
  const total = formatBytes(disk.total, { maxUnit: 'TB' });
  return (
    <span className="flex items-center gap-2" data-testid="disk-bar">
      <span
        role="meter"
        aria-label="Disk space used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        className="inline-block h-1.5 w-24 overflow-hidden rounded-full bg-surface-tertiary"
      >
        <span
          className={`block h-full rounded-full ${pct >= 90 ? 'bg-error' : 'bg-accent'}`}
          style={{ width: `${pct}%` }}
        />
      </span>
      <span>{free} free of {total}</span>
    </span>
  );
}

export function FileBrowser({ folderId }: FileBrowserProps) {
  const navigate = useNavigate();
  const { playFiles } = usePlayer();
  const { user } = useAuth();
  const [guestNote, setGuestNote] = useState<string | null>(null);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [breadcrumbs, setBreadcrumbs] = useState<Breadcrumb[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [cursor, setCursor] = useState<FileListCursor | undefined>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<FileSort>(readSort);
  const [showUpload, setShowUpload] = useState(false);
  const [showCreateFolder, setShowCreateFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const [sharedFolders, setSharedFolders] = useState<SharedFolder[]>([]);
  // The viewer's permission on the open folder (T9); null at the root, which is their own.
  const [myPermission, setMyPermission] = useState<FolderPermissionLevel | null>(null);

  // Move modal state
  const [moveTarget, setMoveTarget] = useState<{ type: 'file' | 'folder'; id: number; currentFolderId: number | null } | null>(null);

  // Share/version modal state
  const [shareTarget, setShareTarget] = useState<number | null>(null);
  const [versionTarget, setVersionTarget] = useState<{ fileId: number; filename: string } | null>(null);
  const [playlistTarget, setPlaylistTarget] = useState<number | null>(null);
  const [previewFile, setPreviewFile] = useState<FileRecord | null>(null);
  const closePreview = useCallback(() => setPreviewFile(null), []);

  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    return (localStorage.getItem('forge_files_view') as ViewMode) || 'grid';
  });

  const handleViewChange = (mode: ViewMode) => {
    setViewMode(mode);
    localStorage.setItem('forge_files_view', mode);
  };

  const handleSortChange = (next: FileSort) => {
    setSort(next);
    localStorage.setItem(SORT_KEY, next);
  };

  const fetchContents = useCallback(async (
    cursorParam?: FileListCursor,
    append = false,
  ) => {
    if (!append) setLoading(true);
    setError(null);
    try {
      if (folderId) {
        if (append && cursorParam) {
          // Load more files in current folder
          const data = await filesApi.list(fileCursorParams(cursorParam), undefined, folderId, sort);
          setFiles((prev) => [...prev, ...data.files]);
          setHasMore(data.has_more);
          setCursor(data.next_cursor);
        } else {
          const data = await filesApi.getFolder(folderId, sort);
          setFolders(data.subfolders);
          setFiles(data.files);
          setMyPermission(data.my_permission ?? null);
          setBreadcrumbs(data.breadcrumbs);
          setHasMore(data.has_more);
          setCursor(data.next_cursor);
        }
      } else {
        // Root view: list root folders + root files
        if (append && cursorParam) {
          const data = await filesApi.list(fileCursorParams(cursorParam), undefined, 0, sort);
          setFiles((prev) => [...prev, ...data.files]);
          setHasMore(data.has_more);
          setCursor(data.next_cursor);
        } else {
          const [foldersData, filesData] = await Promise.all([
            filesApi.listRootFolders(),
            filesApi.list(undefined, undefined, 0, sort),
          ]);
          setFolders(foldersData.folders);
          setMyPermission(null);
          setSharedFolders(foldersData.shared || []);
          setFiles(filesData.files);
          setBreadcrumbs([]);
          setHasMore(filesData.has_more);
          setCursor(filesData.next_cursor);
        }
      }
    } catch (e) {
      logger.warn('api', 'Failed to fetch folder contents', e);
      // A failed first load shows the error state; a failed "more" keeps what's on screen.
      if (!append) setError(e instanceof Error && e.message ? e.message : 'The server did not answer.');
      setHasMore(false);
    } finally {
      setLoading(false);
    }
  }, [folderId, sort]);

  useEffect(() => {
    fetchContents();
  }, [fetchContents]);

  const loadMore = useCallback(() => {
    if (cursor && !loading) {
      fetchContents(cursor, true);
    }
  }, [cursor, loading, fetchContents]);

  const handleCreateFolder = async () => {
    if (!newFolderName.trim()) return;
    try {
      const folder = await filesApi.createFolder(newFolderName.trim(), folderId);
      setFolders((prev) => [...prev, folder].sort((a, b) => a.name.localeCompare(b.name)));
      setNewFolderName('');
      setShowCreateFolder(false);
    } catch (e) {
      logger.warn('api', 'Failed to create folder', e);
    }
  };

  const handleRenameFolder = async (id: number, newName: string) => {
    try {
      const updated = await filesApi.updateFolder(id, { name: newName });
      setFolders((prev) => prev.map((f) => (f.id === id ? updated : f)));
    } catch (e) {
      logger.warn('api', 'Failed to rename folder', e);
    }
  };

  const handleDeleteFolder = async (id: number) => {
    try {
      await filesApi.deleteFolder(id);
      setFolders((prev) => prev.filter((f) => f.id !== id));
    } catch (e) {
      logger.warn('api', 'Failed to delete folder', e);
    }
  };

  // Admins mark audio/video as fine for guests (lane L4); others never see the option.
  const isAdmin = user?.role === 'admin';
  // Upload and New Folder need edit rights here; a view-only shared folder hides them (T9).
  const canAdd = !folderId || myPermission !== 'view';
  const handleGuestShareFile = async (file: FileRecord, shareable: boolean) => {
    try {
      const updated = await filesApi.setGuestShareable(file.id, shareable);
      setFiles((prev) => prev.map((f) => (f.id === file.id ? { ...f, ...updated } : f)));
    } catch (e) {
      logger.warn('api', 'Failed to change guest sharing', e);
    }
  };
  const handleGuestShareFolder = async (id: number, shareable: boolean) => {
    try {
      const res = await filesApi.setFolderGuestShareable(id, shareable);
      // T6: the mark alone shares nothing; a guest also needs the folder shared with them.
      const what = `${res.updated} ${res.updated === 1 ? 'song or video' : 'songs and videos'}`;
      setGuestNote(shareable
        ? `Guests you share this folder with can now play ${what} in it.`
        : `Guests can no longer play ${what} in that folder.`);
    } catch (e) {
      logger.warn('api', 'Failed to change guest sharing', e);
    }
  };

  const handleDeleteFile = (fileId: number) => {
    setFiles((prev) => prev.filter((f) => f.id !== fileId));
  };

  const handleUploadComplete = (uploaded: FileRecord[]) => {
    setFiles((prev) => [...uploaded, ...prev]);
  };

  const handleMoveFolder = (id: number) => {
    const folder = folders.find((f) => f.id === id);
    setMoveTarget({ type: 'folder', id, currentFolderId: folder?.parent_folder_id ?? null });
  };

  const handleMoveFile = (id: number) => {
    const file = files.find((f) => f.id === id);
    setMoveTarget({ type: 'file', id, currentFolderId: file?.folder_id ?? null });
  };

  const handleMoveConfirm = async (targetFolderId: number | null) => {
    if (!moveTarget) return;

    try {
      if (moveTarget.type === 'file') {
        await filesApi.moveFile(moveTarget.id, targetFolderId);
        // Remove from current view since it moved
        setFiles((prev) => prev.filter((f) => f.id !== moveTarget.id));
      } else {
        await filesApi.updateFolder(moveTarget.id, { parent_folder_id: targetFolderId });
        // Remove from current view since it moved
        setFolders((prev) => prev.filter((f) => f.id !== moveTarget.id));
      }
    } catch (e) {
      logger.warn('api', 'Move failed', e);
    }

    setMoveTarget(null);
  };

  const handleVersions = (fileId: number) => {
    const file = files.find((f) => f.id === fileId);
    if (file) setVersionTarget({ fileId, filename: file.filename });
  };

  const handlePlay = useCallback((file: FileRecord) => {
    if (!isAudioFile(file)) return;
    const idx = files.findIndex((f) => f.id === file.id);
    playFiles(files, idx >= 0 ? idx : 0);
  }, [files, playFiles]);

  const handleVideoPlay = useCallback((file: FileRecord) => {
    navigate(`/media/${file.id}`);
  }, [navigate]);

  const isEmpty = !loading && !error && folders.length === 0 && files.length === 0 && sharedFolders.length === 0;

  const shownFolders = sortFolders(folders, sort);
  const shownShared = sortFolders(sharedFolders, sort);
  const { shades, setShade } = useCoverShades(
    'folder',
    [...folders, ...sharedFolders].map((f) => coverKey(f)),
  );
  const folderGrid = 'grid grid-cols-1 min-[420px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-2';
  const fileGrid = 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-2';
  const title = folderId ? breadcrumbs[breadcrumbs.length - 1]?.name || 'Folder' : 'Files';

  return (
    <div>
      {/* Breadcrumbs */}
      {breadcrumbs.length > 0 && (
        <div className="mb-4">
          <BreadcrumbNav breadcrumbs={breadcrumbs} />
        </div>
      )}

      <PageHeader
        title={title}
        purpose={isAdmin ? <DiskBar /> : undefined}
        actions={
          <>
            <label className="flex items-center gap-1.5 text-sm text-text-secondary">
              <ArrowUpDown size={14} aria-hidden="true" />
              <span className="sr-only">Sort by</span>
              <select
                value={sort}
                onChange={(e) => handleSortChange(e.target.value as FileSort)}
                aria-label="Sort by"
                className="bg-transparent text-sm text-text-primary rounded-md border border-border-default px-1.5 py-1 focus:outline-none focus:ring-1 focus:ring-accent"
              >
                {(Object.keys(SORT_LABELS) as FileSort[]).map((k) => (
                  <option key={k} value={k}>{SORT_LABELS[k]}</option>
                ))}
              </select>
            </label>
            <ViewToggle mode={viewMode} onChange={handleViewChange} />
            {canAdd && (
              <>
              <Button
                variant="tonal"
                onClick={() => setShowCreateFolder(true)}
                aria-label="New Folder"
                title="New Folder"
                className="!px-3 !py-1.5 text-sm"
              >
                <FolderPlus size={16} /> <span className="max-sm:hidden">New Folder</span>
              </Button>
              <Button
                onClick={() => setShowUpload(true)}
                aria-label="Upload"
                title="Upload"
                className="!px-3 !py-1.5 text-sm"
              >
                <Upload size={16} /> <span className="max-sm:hidden">Upload</span>
              </Button>
              </>
            )}
          </>
        }
      />

      {guestNote && (
        <p role="status" className="mb-3 text-sm text-text-secondary">
          {guestNote}
        </p>
      )}

      {/* Create folder inline */}
      {showCreateFolder && (
        <div className="flex items-center gap-2 mb-4 p-3 bg-surface-secondary rounded-lg">
          <FolderPlus size={20} className="text-accent shrink-0" />
          <input
            autoFocus
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleCreateFolder(); if (e.key === 'Escape') setShowCreateFolder(false); }}
            placeholder="Folder name"
            className="flex-1 bg-transparent border border-border-default rounded px-2 py-1 text-sm text-text-primary outline-none focus:border-accent"
          />
          <Button
            variant="tonal"
            onClick={handleCreateFolder}
            disabled={!newFolderName.trim()}
            className="!px-3 !py-1 text-sm"
          >
            Create
          </Button>
          <button
            onClick={() => { setShowCreateFolder(false); setNewFolderName(''); }}
            className="px-3 py-1 text-sm text-text-muted hover:bg-surface-primary rounded"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Content: no outer box (fix 63); only the tiles are cards. */}
      {error ? (
        <ErrorState
          title={folderId ? "Couldn't open this folder" : "Couldn't load your files"}
          description={error}
          onRetry={() => void fetchContents()}
        />
      ) : (
        <div className="space-y-5">
          {shownFolders.length > 0 && (
            <section aria-label="Folders">
              <div className={viewMode === 'grid' ? folderGrid : 'divide-y divide-border-subtle'}>
                {shownFolders.map((folder) => (
                  <FolderCard
                    key={folder.id}
                    folder={folder}
                    viewMode={viewMode}
                    onRename={handleRenameFolder}
                    onDelete={handleDeleteFolder}
                    onMove={handleMoveFolder}
                    onShare={(id) => setShareTarget(id)}
                    onGuestShare={isAdmin ? (id, on) => void handleGuestShareFolder(id, on) : undefined}
                    shade={shades[coverKey(folder)]}
                    onRepick={(sh) => setShade(coverKey(folder), sh)}
                  />
                ))}
              </div>
            </section>
          )}

          {/* Shared with me section (root only) */}
          {!folderId && shownShared.length > 0 && (
            <section aria-labelledby="files-shared-heading">
              <h2 id="files-shared-heading" className="mb-2 text-xs font-semibold text-text-muted uppercase tracking-wider">
                Shared with me
              </h2>
              <div className={viewMode === 'grid' ? folderGrid : 'divide-y divide-border-subtle'}>
                {shownShared.map((folder) => (
                  <FolderCard
                    key={`shared-${folder.id}`}
                    folder={folder}
                    viewMode={viewMode}
                    onRename={handleRenameFolder}
                    onDelete={handleDeleteFolder}
                    onMove={handleMoveFolder}
                    shade={shades[coverKey(folder)]}
                  />
                ))}
              </div>
            </section>
          )}

          {/* Files section */}
          <InfiniteScroll hasMore={hasMore} loading={loading} onLoadMore={loadMore}>
            {files.length > 0 && (
              <section aria-label="Files">
                {viewMode === 'grid' ? (
                  <div className={fileGrid}>
                    {files.map((file) => (
                      <FileCard
                        key={file.id}
                        file={file}
                        viewMode={viewMode}
                        onDelete={handleDeleteFile}
                        onMove={handleMoveFile}
                        onVersions={handleVersions}
                        onPlay={handlePlay}
                        onVideoPlay={handleVideoPlay}
                        onAddToPlaylist={setPlaylistTarget}
                        onPreview={setPreviewFile}
                        onGuestShare={isAdmin ? (f, on) => void handleGuestShareFile(f, on) : undefined}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="divide-y divide-border-subtle">
                    {files.map((file) => (
                      <FileCard
                        key={file.id}
                        file={file}
                        viewMode={viewMode}
                        onDelete={handleDeleteFile}
                        onMove={handleMoveFile}
                        onVersions={handleVersions}
                        onPlay={handlePlay}
                        onVideoPlay={handleVideoPlay}
                        onAddToPlaylist={setPlaylistTarget}
                        onPreview={setPreviewFile}
                        onGuestShare={isAdmin ? (f, on) => void handleGuestShareFile(f, on) : undefined}
                      />
                    ))}
                  </div>
                )}
              </section>
            )}

            {loading && (
              <div className="flex justify-center py-4">
                <Spinner size="sm" />
              </div>
            )}
          </InfiniteScroll>

          {isEmpty && (
            <EmptyState
              icon={<Upload className="w-12 h-12" />}
              title={folderId ? 'This folder is empty' : 'No files or folders yet'}
              description={
                !canAdd
                  ? 'You can view this folder but not add to it.'
                  : folderId
                    ? 'Upload a file to get started.'
                    : 'Create a folder or upload a file to get started.'
              }
            />
          )}
        </div>
      )}

      {/* Modals */}
      {showUpload && (
        <UploadModal
          folderId={folderId}
          onClose={() => setShowUpload(false)}
          onUploadComplete={handleUploadComplete}
        />
      )}

      {moveTarget && (
        <MoveModal
          title={`Move ${moveTarget.type === 'file' ? 'File' : 'Folder'}`}
          currentFolderId={moveTarget.currentFolderId}
          onMove={handleMoveConfirm}
          onClose={() => setMoveTarget(null)}
        />
      )}

      {shareTarget !== null && (
        <ShareDialog
          folderId={shareTarget}
          onClose={() => setShareTarget(null)}
        />
      )}

      {versionTarget !== null && (
        <VersionHistory
          fileId={versionTarget.fileId}
          filename={versionTarget.filename}
          onClose={() => setVersionTarget(null)}
          onRestore={() => fetchContents()}
        />
      )}

      {playlistTarget !== null && (
        <AddToPlaylistPicker
          fileId={playlistTarget}
          onClose={() => setPlaylistTarget(null)}
        />
      )}

      {previewFile && (
        <FilePreviewModal file={previewFile} onClose={closePreview} />
      )}
    </div>
  );
}
