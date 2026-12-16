import { useCallback, useEffect, useRef, useState } from 'react';
import { Search, Share2, Trash2, X } from 'lucide-react';
import { filesApi } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';
import { Spinner } from '../common/Spinner.tsx';
import type { FolderPermission, UserSearchResult } from '@forge/sdk';

interface ShareDialogProps {
  folderId: number;
  onClose: () => void;
}

export function ShareDialog({ folderId, onClose }: ShareDialogProps) {
  const [shares, setShares] = useState<FolderPermission[]>([]);
  const [ownerUsername, setOwnerUsername] = useState('');
  const [loading, setLoading] = useState(true);

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<UserSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedPermission, setSelectedPermission] = useState('edit');
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const loadShares = useCallback(async () => {
    setLoading(true);
    try {
      const data = await filesApi.getFolderShares(folderId);
      setShares(data.shares);
      setOwnerUsername(data.owner_username);
    } catch (e) {
      logger.warn('api', 'Failed to load shares', e);
    } finally {
      setLoading(false);
    }
  }, [folderId]);

  useEffect(() => {
    loadShares();
  }, [loadShares]);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (searchQuery.length < 2) {
      setSearchResults([]);
      return;
    }
    debounceRef.current = setTimeout(async () => {
      setSearching(true);
      try {
        const results = await filesApi.searchUsers(searchQuery);
        // Filter out users already shared with
        const sharedIds = new Set(shares.map((s) => s.user_id));
        setSearchResults(results.filter((u) => !sharedIds.has(u.id)));
      } catch (e) {
        logger.warn('api', 'User search failed', e);
      } finally {
        setSearching(false);
      }
    }, 300);
  }, [searchQuery, shares]);

  const handleShare = async (user: UserSearchResult) => {
    try {
      const perm = await filesApi.shareFolder(folderId, user.id, selectedPermission);
      setShares((prev) => [...prev, perm]);
      setSearchQuery('');
      setSearchResults([]);
    } catch (e) {
      logger.warn('api', 'Failed to share folder', e);
    }
  };

  const handleUpdatePermission = async (userId: number, permission: string) => {
    try {
      const updated = await filesApi.updateFolderPermission(folderId, userId, permission);
      setShares((prev) => prev.map((s) => (s.user_id === userId ? updated : s)));
    } catch (e) {
      logger.warn('api', 'Failed to update permission', e);
    }
  };

  const handleRemove = async (userId: number) => {
    try {
      await filesApi.removeFolderShare(folderId, userId);
      setShares((prev) => prev.filter((s) => s.user_id !== userId));
    } catch (e) {
      logger.warn('api', 'Failed to remove share', e);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-surface-primary border border-border-default rounded-lg shadow-xl w-full max-w-md mx-4">
        <div className="flex items-center justify-between p-4 border-b border-border-default">
          <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
            <Share2 size={20} /> Share Folder
          </h2>
          <button onClick={onClose} className="p-1 hover:bg-surface-secondary rounded">
            <X size={20} className="text-text-muted" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {/* Search users */}
          <div>
            <div className="relative">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
              <input
                type="text"
                placeholder="Search users by name..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-2 bg-surface-secondary border border-border-default rounded-md text-sm text-text-primary outline-none focus:border-accent"
              />
            </div>

            {/* Permission selector + search results */}
            {searchResults.length > 0 && (
              <div className="mt-2 space-y-1">
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-xs text-text-muted">Permission:</span>
                  {(['view', 'edit', 'admin'] as const).map((p) => (
                    <button
                      key={p}
                      onClick={() => setSelectedPermission(p)}
                      className={`px-2 py-0.5 text-xs rounded ${
                        selectedPermission === p
                          ? 'bg-accent text-on-accent'
                          : 'bg-surface-secondary text-text-muted hover:bg-surface-secondary/80'
                      }`}
                    >
                      {p}
                    </button>
                  ))}
                </div>
                <div className="border border-border-default rounded-md max-h-32 overflow-y-auto">
                  {searchResults.map((user) => (
                    <button
                      key={user.id}
                      onClick={() => handleShare(user)}
                      className="flex items-center gap-2 w-full px-3 py-2 text-sm text-left hover:bg-surface-secondary text-text-primary"
                    >
                      <span className="font-medium">{user.username}</span>
                      {user.display_name && (
                        <span className="text-text-muted">({user.display_name})</span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {searching && (
              <div className="flex justify-center py-2">
                <Spinner size="sm" />
              </div>
            )}
          </div>

          {/* Current shares */}
          <div>
            <h3 className="text-sm font-medium text-text-secondary mb-2">People with access</h3>
            {loading ? (
              <div className="flex justify-center py-4">
                <Spinner size="sm" />
              </div>
            ) : (
              <div className="space-y-2">
                {/* Owner (not editable) */}
                <div className="flex items-center justify-between py-2 px-3 bg-surface-secondary rounded-md">
                  <span className="text-sm text-text-primary font-medium">{ownerUsername}</span>
                  <span className="text-xs text-text-muted">Owner</span>
                </div>

                {/* Shared users */}
                {shares.map((share) => (
                  <div key={share.user_id} className="flex items-center justify-between py-2 px-3 bg-surface-secondary rounded-md">
                    <span className="text-sm text-text-primary">{share.username}</span>
                    <div className="flex items-center gap-2">
                      <select
                        value={share.permission_level}
                        onChange={(e) => handleUpdatePermission(share.user_id, e.target.value)}
                        className="text-xs bg-transparent border border-border-default rounded px-1.5 py-0.5 text-text-primary outline-none"
                      >
                        <option value="view">view</option>
                        <option value="edit">edit</option>
                        <option value="admin">admin</option>
                      </select>
                      <button
                        onClick={() => handleRemove(share.user_id)}
                        className="p-1 text-text-muted hover:text-error"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}

                {shares.length === 0 && (
                  <p className="text-xs text-text-muted text-center py-2">Not shared with anyone yet</p>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex justify-end p-4 border-t border-border-default">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm text-text-secondary hover:bg-surface-secondary rounded-md"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
