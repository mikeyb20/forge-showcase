import { useState } from 'react';
import { useRetryingImage } from '@forge/sdk-react';
import { FileText, Film, Music, Play, Eye, Download, Trash2, FolderInput, History, ListPlus, ListEnd, ListMusic, Image as ImageIcon, Users } from 'lucide-react';
import { getApiClient, formatBytes } from '@forge/sdk';
import { filesApi } from '@forge/sdk';
import { mediaApi, isAudioFile, isVideoFile, isImageFile, imagesApi, getPreviewKind } from '@forge/sdk';
import { usePlayer } from '../../hooks/usePlayer.ts';
import { logger } from '../../utils/logger.ts';
import type { FileRecord } from '@forge/sdk';
import type { ViewMode } from './ViewToggle.tsx';
import { OverflowMenu, type OverflowMenuItem } from '../ui/OverflowMenu.tsx';
import { formatDateTime, formatRelative } from '../../utils/formatDate.ts';

/** Image thumbnail for a file; falls back to a type icon for non-images or a 404 thumb. */
function FileThumb({ file, size, iconSize }: { file: FileRecord; size: number; iconSize: number }) {
  // A thumbnail is made just after its upload, so a fresh photo may 404 for a moment.
  const thumb = useRetryingImage(imagesApi.thumbnailUrl(file.id));
  if (isImageFile(file) && !thumb.failed) {
    return (
      <img
        src={thumb.src}
        alt=""
        onError={thumb.onError}
        className="object-cover rounded bg-surface-secondary shrink-0"
        style={{ width: size, height: size }}
      />
    );
  }
  if (isImageFile(file)) return <ImageIcon size={iconSize} className="text-text-muted shrink-0" />;
  if (isAudioFile(file)) return <Music size={iconSize} className="text-text-muted shrink-0" />;
  if (isVideoFile(file)) return <Film size={iconSize} className="text-text-muted shrink-0" />;
  return <FileText size={iconSize} className="text-text-muted shrink-0" />;
}

interface FileCardProps {
  file: FileRecord;
  viewMode: ViewMode;
  onDelete: (fileId: number) => void;
  onMove: (fileId: number) => void;
  onVersions?: (fileId: number) => void;
  onPlay?: (file: FileRecord) => void;
  onVideoPlay?: (file: FileRecord) => void;
  onAddToPlaylist?: (fileId: number) => void;
  onPreview?: (file: FileRecord) => void;
  /** Admins only (lane L4): mark audio/video as fine for non-admins (CC or your own). */
  onGuestShare?: (file: FileRecord, shareable: boolean) => void;
}

export function FileCard({
  file, viewMode, onDelete, onMove, onVersions, onPlay, onVideoPlay, onAddToPlaylist, onPreview,
  onGuestShare,
}: FileCardProps) {
  const [deleting, setDeleting] = useState(false);
  const timeAgo = formatRelative(file.created_at);
  const { insertNext, appendToQueue } = usePlayer();

  const handleDownload = async () => {
    try {
      const { blob, filename } = await getApiClient().getBlob(filesApi.downloadUrl(file.id));
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || file.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      logger.warn('api', 'File download failed', e);
    }
  };

  const handleDelete = async () => {
    if (!confirm(`Delete "${file.filename}"?`)) return;
    setDeleting(true);
    try {
      await filesApi.remove(file.id);
      onDelete(file.id);
    } catch (e) {
      logger.warn('api', 'File delete failed', e);
    } finally {
      setDeleting(false);
    }
  };

  const isAudio = isAudioFile(file);
  const isVideo = isVideoFile(file);
  const isImage = isImageFile(file);
  // Video previews inline in the modal (gated on isVideoFile, not getPreviewKind,
  // which has no 'video' kind) — alongside Play, which opens the full player page.
  const canPreview = !!onPreview && (getPreviewKind(file) !== 'none' || isVideo);

  const items: OverflowMenuItem[] = [
    { label: 'Preview', icon: <Eye size={14} />, onSelect: () => onPreview!(file), hidden: !canPreview },
    { label: 'Play', icon: <Play size={14} />, onSelect: () => onPlay!(file), hidden: !(isAudio && onPlay) },
    { label: 'Play', icon: <Play size={14} />, onSelect: () => onVideoPlay!(file), hidden: !(isVideo && onVideoPlay) },
    { label: 'Play Next', icon: <ListPlus size={14} />, onSelect: () => insertNext(mediaApi.buildTrack(file)), hidden: !isAudio },
    { label: 'Add to Queue', icon: <ListEnd size={14} />, onSelect: () => appendToQueue(mediaApi.buildTrack(file)), hidden: !isAudio },
    { label: 'Add to Playlist', icon: <ListMusic size={14} />, onSelect: () => onAddToPlaylist!(file.id), hidden: !(isAudio && onAddToPlaylist) },
    {
      label: file.guest_shareable ? 'Stop sharing with guests' : 'Share with guests',
      icon: <Users size={14} />,
      onSelect: () => onGuestShare!(file, !file.guest_shareable),
      hidden: !(onGuestShare && (isAudio || isVideo)),
    },
    { label: 'Download', icon: <Download size={14} />, onSelect: () => void handleDownload() },
    { label: 'Move', icon: <FolderInput size={14} />, onSelect: () => onMove(file.id) },
    { label: 'Versions', icon: <History size={14} />, onSelect: () => onVersions!(file.id), hidden: !onVersions },
    { label: deleting ? 'Deleting...' : 'Delete', icon: <Trash2 size={14} />, onSelect: () => void handleDelete(), danger: true, disabled: deleting },
  ];
  const menu = <OverflowMenu items={items} label={`Actions for ${file.filename}`} />;

  if (viewMode === 'grid') {
    return (
      <div className="relative group bg-surface-primary border border-border-default rounded-lg p-2.5 hover:border-accent/50 transition-colors">
        <div className="absolute top-1 right-1 z-10">{menu}</div>
        <div className="relative mb-1.5 h-14 flex items-center justify-center">
          <FileThumb file={file} size={56} iconSize={28} />
          {isAudio && onPlay && (
            <button
              onClick={() => onPlay(file)}
              className="absolute inset-0 flex items-center justify-center bg-black/40 rounded opacity-0 group-hover:opacity-100 transition-opacity"
            >
              <Play size={20} className="text-white" />
            </button>
          )}
          {isVideo && onVideoPlay && (
            <button
              onClick={() => onVideoPlay(file)}
              className="absolute inset-0 flex items-center justify-center bg-black/40 rounded opacity-0 group-hover:opacity-100 transition-opacity"
            >
              <Play size={20} className="text-white" />
            </button>
          )}
          {canPreview && (
            <button
              onClick={() => onPreview!(file)}
              className="absolute inset-0 flex items-center justify-center bg-black/40 rounded opacity-0 group-hover:opacity-100 transition-opacity"
              aria-label="Preview"
            >
              <Eye size={20} className="text-white" />
            </button>
          )}
        </div>
        <p className="text-sm font-medium text-text-primary truncate">{file.filename}</p>
        <p className="text-xs text-text-muted truncate" title={formatDateTime(file.created_at)}>
          {formatBytes(file.size_bytes, { maxUnit: 'GB' })} &middot; {timeAgo}
        </p>
      </div>
    );
  }

  // List view
  return (
    <div className="relative group flex items-center gap-3 py-2 pl-3 pr-1 hover:bg-surface-tertiary transition-colors">
      {isImage ? (
        <FileThumb file={file} size={36} iconSize={20} />
      ) : isAudio && onPlay ? (
        <button onClick={() => onPlay(file)} className="shrink-0 text-text-muted hover:text-accent transition-colors">
          <Play size={20} />
        </button>
      ) : isVideo && onVideoPlay ? (
        <button onClick={() => onVideoPlay(file)} className="shrink-0 text-text-muted hover:text-accent transition-colors">
          <Play size={20} />
        </button>
      ) : isAudio ? (
        <Music size={20} className="text-text-muted shrink-0" />
      ) : isVideo ? (
        <Film size={20} className="text-text-muted shrink-0" />
      ) : (
        <FileText size={20} className="text-text-muted shrink-0" />
      )}
      <div className="min-w-0 flex-1">
        {canPreview ? (
          <button onClick={() => onPreview!(file)} className="text-sm font-medium text-text-primary truncate text-left hover:text-accent">
            {file.filename}
          </button>
        ) : (
          <p className="text-sm font-medium text-text-primary truncate">{file.filename}</p>
        )}
        <p className="text-xs text-text-muted mt-0.5">
          {formatBytes(file.size_bytes, { maxUnit: 'GB' })} &middot; {file.mime_type || 'unknown'}
          {file.guest_shareable && <> &middot; <span title="Guests can play this">Guests</span></>}
        </p>
      </div>
      <span className="text-xs text-text-muted shrink-0" title={formatDateTime(file.created_at)}>{timeAgo}</span>
      <div className="shrink-0">{menu}</div>
    </div>
  );
}
