import { useCallback, useEffect, useState } from 'react';
import { ChevronRight, Folder, Home, X } from 'lucide-react';
import { filesApi } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';
import { Spinner } from '../common/Spinner.tsx';
import type { Folder as FolderType } from '@forge/sdk';

interface MoveModalProps {
  title: string;
  currentFolderId: number | null;
  onMove: (targetFolderId: number | null) => void;
  onClose: () => void;
}

export function MoveModal({ title, currentFolderId, onMove, onClose }: MoveModalProps) {
  const [folders, setFolders] = useState<FolderType[]>([]);
  const [browseFolderId, setBrowseFolderId] = useState<number | null>(null);
  const [breadcrumbs, setBreadcrumbs] = useState<{ id: number; name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<number | null>(null);

  const loadFolder = useCallback(async (folderId: number | null) => {
    setLoading(true);
    try {
      if (folderId === null) {
        const data = await filesApi.listRootFolders();
        setFolders(data.folders);
        setBreadcrumbs([]);
      } else {
        const data = await filesApi.getFolder(folderId);
        setFolders(data.subfolders);
        setBreadcrumbs(data.breadcrumbs);
      }
      setBrowseFolderId(folderId);
      setSelected(null);
    } catch (e) {
      logger.warn('api', 'Failed to load folders for move', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadFolder(null);
  }, [loadFolder]);

  const handleConfirm = () => {
    // If a subfolder is selected, move there. Otherwise move to browseFolderId (current browse location).
    const target = selected !== null ? selected : browseFolderId;
    if (target === currentFolderId) return;
    onMove(target);
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-surface-primary border border-border-default rounded-lg shadow-xl w-full max-w-sm mx-4">
        <div className="flex items-center justify-between p-4 border-b border-border-default">
          <h2 className="text-lg font-semibold text-text-primary">{title}</h2>
          <button onClick={onClose} className="p-1 hover:bg-surface-secondary rounded">
            <X size={20} className="text-text-muted" />
          </button>
        </div>

        <div className="p-4">
          {/* Breadcrumb navigation */}
          <nav className="flex items-center gap-1 text-sm text-text-muted mb-3 overflow-x-auto">
            <button
              onClick={() => loadFolder(null)}
              className={`flex items-center gap-1 hover:text-accent shrink-0 ${
                browseFolderId === null && selected === null ? 'text-accent font-medium' : ''
              }`}
            >
              <Home size={14} /> Root
            </button>
            {breadcrumbs.map((crumb) => (
              <span key={crumb.id} className="flex items-center gap-1 shrink-0">
                <ChevronRight size={14} className="text-text-muted/50" />
                <button
                  onClick={() => loadFolder(crumb.id)}
                  className="hover:text-accent"
                >
                  {crumb.name}
                </button>
              </span>
            ))}
          </nav>

          {/* Folder list */}
          <div className="border border-border-default rounded-md max-h-48 overflow-y-auto">
            {loading ? (
              <div className="flex justify-center py-4">
                <Spinner size="sm" />
              </div>
            ) : folders.length === 0 ? (
              <p className="text-sm text-text-muted text-center py-4">No subfolders</p>
            ) : (
              folders.map((folder) => (
                <button
                  key={folder.id}
                  onClick={() => setSelected(selected === folder.id ? null : folder.id)}
                  onDoubleClick={() => loadFolder(folder.id)}
                  className={`flex items-center gap-2 w-full px-3 py-2 text-sm text-left hover:bg-surface-secondary ${
                    selected === folder.id ? 'bg-accent/10 text-accent' : 'text-text-primary'
                  }`}
                >
                  <Folder size={16} className="text-accent shrink-0" />
                  <span className="truncate">{folder.name}</span>
                </button>
              ))
            )}
          </div>

          <p className="text-xs text-text-muted mt-2">
            Click to select, double-click to open. Move to:{' '}
            <strong>
              {selected !== null
                ? folders.find((f) => f.id === selected)?.name
                : browseFolderId === null
                  ? 'Root'
                  : breadcrumbs[breadcrumbs.length - 1]?.name || 'Root'}
            </strong>
          </p>
        </div>

        <div className="flex justify-end gap-2 p-4 border-t border-border-default">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm text-text-secondary hover:bg-surface-secondary rounded-md"
          >
            Cancel
          </button>
          <button
            onClick={handleConfirm}
            className="px-4 py-2 text-sm font-medium text-on-accent bg-accent rounded-md
                       hover:bg-accent/90 transition-colors"
          >
            Move Here
          </button>
        </div>
      </div>
    </div>
  );
}
