import { useCallback, useState } from 'react';
import { Play, Trash2, GripVertical, Globe, Lock, Pencil } from 'lucide-react';
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import type { DragEndEvent } from '@dnd-kit/core';
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
  arrayMove,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { playlistsApi } from '@forge/sdk';
import { CoverTile } from '../ui/CoverTile.tsx';
import { OverflowMenu } from '../ui/OverflowMenu.tsx';
import { Button } from '../ui/Button.tsx';
import { formatTrackTime, mediaApi } from '@forge/sdk';
import { usePlayer } from '../../hooks/usePlayer.ts';
import { logger } from '../../utils/logger.ts';
import type { PlaylistWithTracks, PlaylistTrackInfo, Track } from '@forge/sdk';

interface SortableTrackRowProps {
  track: PlaylistTrackInfo;
  onRemove: (fileId: number) => void;
  onPlay: (track: PlaylistTrackInfo) => void;
}

function SortableTrackRow({ track, onRemove, onPlay }: SortableTrackRowProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: track.file_id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="flex items-center gap-3 py-2 px-3 border-b border-border-default last:border-b-0 hover:bg-surface-secondary/50 group"
    >
      <button
        className="shrink-0 text-text-muted cursor-grab active:cursor-grabbing touch-none"
        {...attributes}
        {...listeners}
      >
        <GripVertical size={16} />
      </button>
      <span className="w-6 text-xs text-text-muted text-right shrink-0">
        {track.position + 1}
      </span>
      <button
        onClick={() => onPlay(track)}
        className="shrink-0 text-text-muted hover:text-accent transition-colors"
      >
        <Play size={16} />
      </button>
      <div className="min-w-0 flex-1">
        <p className="text-sm text-text-primary truncate">
          {track.title || track.filename}
        </p>
        {track.artist && (
          <p className="text-xs text-text-muted truncate">{track.artist}</p>
        )}
      </div>
      <span className="text-xs text-text-muted tabular-nums shrink-0">
        {formatTrackTime(track.duration_seconds)}
      </span>
      <button
        onClick={() => onRemove(track.file_id)}
        className="p-1 text-text-muted hover:text-error opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
        title="Remove from playlist"
      >
        <Trash2 size={14} />
      </button>
    </div>
  );
}

function toPlayerTracks(tracks: PlaylistTrackInfo[]): Track[] {
  return tracks.map((t) => mediaApi.buildTrackFromPlaylist(t));
}

interface PlaylistViewProps {
  playlist: PlaylistWithTracks;
  onUpdate: (updated: PlaylistWithTracks) => void;
  onDelete: (id: number) => void;
  /** Saved placeholder-cover shade (fix 54/66); playlists have no art of their own. */
  shade?: number;
  onRepick?: (shade: number) => void;
}

export function PlaylistView({ playlist, onUpdate, onDelete, shade, onRepick }: PlaylistViewProps) {
  const { playTrack: playerPlayTrack } = usePlayer();
  const [editingName, setEditingName] = useState(false);
  const [nameValue, setNameValue] = useState(playlist.name);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
  );

  const handlePlayAll = useCallback(() => {
    if (playlist.tracks.length === 0) return;
    const tracks = toPlayerTracks(playlist.tracks);
    playerPlayTrack(tracks[0], tracks);
  }, [playlist.tracks, playerPlayTrack]);

  const handlePlayTrack = useCallback((track: PlaylistTrackInfo) => {
    const tracks = toPlayerTracks(playlist.tracks);
    const idx = playlist.tracks.findIndex((t) => t.file_id === track.file_id);
    playerPlayTrack(tracks[idx >= 0 ? idx : 0], tracks);
  }, [playlist.tracks, playerPlayTrack]);

  const handleRemoveTrack = useCallback(async (fileId: number) => {
    try {
      await playlistsApi.removeTrack(playlist.id, fileId);
      onUpdate({
        ...playlist,
        tracks: playlist.tracks.filter((t) => t.file_id !== fileId),
        track_count: playlist.track_count - 1,
      });
    } catch (e) {
      logger.warn('media', 'Failed to remove track', e);
    }
  }, [playlist, onUpdate]);

  const handleDragEnd = useCallback(async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const oldIndex = playlist.tracks.findIndex((t) => t.file_id === active.id);
    const newIndex = playlist.tracks.findIndex((t) => t.file_id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;

    const reordered = arrayMove(playlist.tracks, oldIndex, newIndex).map((t, i) => ({
      ...t,
      position: i,
    }));

    // Optimistic update
    onUpdate({ ...playlist, tracks: reordered });

    try {
      await playlistsApi.update(playlist.id, {
        track_order: reordered.map((t) => t.file_id),
      });
    } catch (e) {
      logger.warn('media', 'Failed to reorder tracks', e);
    }
  }, [playlist, onUpdate]);

  const handleToggleShared = useCallback(async () => {
    try {
      const updated = await playlistsApi.update(playlist.id, { is_shared: !playlist.is_shared });
      onUpdate(updated);
    } catch (e) {
      logger.warn('media', 'Failed to toggle shared', e);
    }
  }, [playlist, onUpdate]);

  const handleRename = useCallback(async () => {
    const trimmed = nameValue.trim();
    if (!trimmed || trimmed === playlist.name) {
      setEditingName(false);
      setNameValue(playlist.name);
      return;
    }
    try {
      const updated = await playlistsApi.update(playlist.id, { name: trimmed });
      onUpdate(updated);
    } catch (e) {
      logger.warn('media', 'Failed to rename playlist', e);
    }
    setEditingName(false);
  }, [nameValue, playlist, onUpdate]);

  const handleDelete = useCallback(async () => {
    if (!confirm(`Delete "${playlist.name}"?`)) return;
    try {
      await playlistsApi.remove(playlist.id);
      onDelete(playlist.id);
    } catch (e) {
      logger.warn('media', 'Failed to delete playlist', e);
    }
  }, [playlist, onDelete]);

  return (
    <div className="flex flex-col h-full">
      {/* Header: cover, name, count; Play is the one filled button, the rest in ⋯ (fix 66). */}
      <div className="flex items-center gap-3 px-4 py-3 border-b border-border-default bg-surface-primary shrink-0">
        <CoverTile
          type="playlist"
          name={playlist.name}
          shade={shade}
          showType={false}
          className="w-14 rounded-lg"
          onRepick={onRepick}
        />
        <div className="min-w-0 flex-1">
          {editingName ? (
            <input
              value={nameValue}
              aria-label="Playlist name"
              onChange={(e) => setNameValue(e.target.value)}
              onBlur={handleRename}
              onKeyDown={(e) => { if (e.key === 'Enter') handleRename(); if (e.key === 'Escape') { setEditingName(false); setNameValue(playlist.name); } }}
              className="w-full text-base font-semibold text-text-primary bg-transparent border-b border-accent outline-none"
              autoFocus
            />
          ) : (
            <h2 className="text-base font-semibold text-text-primary truncate">{playlist.name}</h2>
          )}
          <p className="flex items-center gap-1.5 text-xs text-text-muted">
            {playlist.is_shared ? <Globe size={12} aria-hidden="true" /> : <Lock size={12} aria-hidden="true" />}
            {playlist.is_shared ? 'Shared' : 'Private'} · {playlist.track_count} {playlist.track_count === 1 ? 'track' : 'tracks'}
          </p>
        </div>
        <Button
          onClick={handlePlayAll}
          disabled={playlist.tracks.length === 0}
          className="!px-3 !py-1.5 text-sm shrink-0"
        >
          <Play size={14} /> Play
        </Button>
        <OverflowMenu
          label="Playlist actions"
          items={[
            { label: 'Rename', icon: <Pencil size={14} />, onSelect: () => { setEditingName(true); setNameValue(playlist.name); } },
            {
              label: playlist.is_shared ? 'Make private' : 'Share with everyone',
              icon: playlist.is_shared ? <Lock size={14} /> : <Globe size={14} />,
              onSelect: () => void handleToggleShared(),
            },
            { label: 'Delete playlist', icon: <Trash2 size={14} />, onSelect: () => void handleDelete(), danger: true },
          ]}
        />
      </div>

      {/* Track list */}
      <div className="flex-1 overflow-y-auto">
        {playlist.tracks.length === 0 ? (
          <div className="flex items-center justify-center h-full text-text-muted text-sm">
            No tracks yet. Add audio files from the file browser.
          </div>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext
              items={playlist.tracks.map((t) => t.file_id)}
              strategy={verticalListSortingStrategy}
            >
              {playlist.tracks.map((track) => (
                <SortableTrackRow
                  key={track.file_id}
                  track={track}
                  onRemove={handleRemoveTrack}
                  onPlay={handlePlayTrack}
                />
              ))}
            </SortableContext>
          </DndContext>
        )}
      </div>
    </div>
  );
}
