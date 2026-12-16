import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Pencil, Share2, Trash2, FolderInput, Users } from 'lucide-react';
import type { Folder as FolderType } from '@forge/sdk';
import type { ViewMode } from './ViewToggle.tsx';
import { CoverTile } from '../ui/CoverTile.tsx';
import { CompactRow } from '../ui/CompactRow.tsx';
import { OverflowMenu, type OverflowMenuItem } from '../ui/OverflowMenu.tsx';
import { formatDateTime, formatRelative } from '../../utils/formatDate.ts';
import { folderSummary } from './folderView.ts';

interface FolderCardProps {
  folder: FolderType;
  viewMode: ViewMode;
  onRename: (folderId: number, newName: string) => void;
  onDelete: (folderId: number) => void;
  onMove: (folderId: number) => void;
  onShare?: (folderId: number) => void;
  /** Admins only (lane L4): mark or unmark every song and video in the folder tree. */
  onGuestShare?: (folderId: number, shareable: boolean) => void;
  /** Saved cover shade (see useCoverShades); missing = shade 0 until it loads. */
  shade?: number;
  /** Repick the folder's cover colour. */
  onRepick?: (shade: number) => void;
}

/**
 * A folder in Files (fix item 63): a slim tile with its cover (hat art + initials, fix 54),
 * name and "12 items · 340 MB"; the rare actions live in the ⋯ menu.
 */
export function FolderCard({
  folder, viewMode, onRename, onDelete, onMove, onShare, onGuestShare, shade, onRepick,
}: FolderCardProps) {
  const [renaming, setRenaming] = useState(false);
  const [renameName, setRenameName] = useState(folder.name);
  const summary = folderSummary(folder);

  const handleRename = () => {
    if (renameName.trim() && renameName !== folder.name) {
      onRename(folder.id, renameName.trim());
    }
    setRenaming(false);
  };

  const handleDelete = () => {
    if (confirm(`Delete folder "${folder.name}" and all its contents?`)) {
      onDelete(folder.id);
    }
  };

  const items: OverflowMenuItem[] = [
    { label: 'Rename', icon: <Pencil size={14} />, onSelect: () => { setRenameName(folder.name); setRenaming(true); } },
    { label: 'Move', icon: <FolderInput size={14} />, onSelect: () => onMove(folder.id) },
    { label: 'Share', icon: <Share2 size={14} />, onSelect: () => onShare?.(folder.id), hidden: !onShare },
    { label: 'Let guests play its music', icon: <Users size={14} />, onSelect: () => onGuestShare?.(folder.id, true), hidden: !onGuestShare },
    { label: 'Stop guests playing its music', icon: <Users size={14} />, onSelect: () => onGuestShare?.(folder.id, false), hidden: !onGuestShare },
    { label: 'Delete', icon: <Trash2 size={14} />, onSelect: handleDelete, danger: true },
  ];
  const menu = <OverflowMenu items={items} label={`Actions for ${folder.name}`} />;

  const cover = (
    <CoverTile
      type="folder"
      name={folder.name}
      shade={shade}
      showType={false}
      className="w-10 rounded-lg"
    />
  );

  const renameInput = (
    <input
      autoFocus
      aria-label="Folder name"
      value={renameName}
      onChange={(e) => setRenameName(e.target.value)}
      onBlur={handleRename}
      onKeyDown={(e) => { if (e.key === 'Enter') handleRename(); if (e.key === 'Escape') setRenaming(false); }}
      className="min-w-0 flex-1 bg-transparent border border-accent rounded px-1 text-sm text-text-primary outline-none"
    />
  );

  if (viewMode === 'list') {
    if (renaming) {
      return (
        <div className="flex items-center gap-3 px-3 py-2">
          {cover}
          {renameInput}
        </div>
      );
    }
    return (
      <CompactRow
        to={`/files/${folder.id}`}
        leading={cover}
        title={folder.name}
        meta={summary || undefined}
        date={folder.created_at}
        actions={menu}
      />
    );
  }

  // Grid: one slim tile, cover on the left. The repick ◐ sits on the bigger grid cover only.
  return (
    <div
      className="group relative flex items-center gap-3 rounded-lg border border-border-default bg-surface-primary p-2.5 pr-1 hover:border-accent/50 transition-colors"
      data-testid="folder-tile"
    >
      <CoverTile
        type="folder"
        name={folder.name}
        shade={shade}
        showType={false}
        className="w-12 rounded-lg"
        onRepick={onRepick}
      />
      {renaming ? (
        renameInput
      ) : (
        <Link to={`/files/${folder.id}`} className="min-w-0 flex-1" title={formatDateTime(folder.created_at)}>
          <p className="text-sm font-medium text-text-primary truncate">{folder.name}</p>
          <p className="text-xs text-text-muted truncate">{summary || formatRelative(folder.created_at)}</p>
        </Link>
      )}
      <div className="shrink-0">{menu}</div>
    </div>
  );
}
