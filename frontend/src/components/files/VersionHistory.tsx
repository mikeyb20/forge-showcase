import { useCallback, useEffect, useState } from 'react';
import { Download, History, RotateCcw, X } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { getApiClient, formatBytes } from '@forge/sdk';
import { filesApi } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';
import { Spinner } from '../common/Spinner.tsx';
import type { FileVersion } from '@forge/sdk';

interface VersionHistoryProps {
  fileId: number;
  filename: string;
  onClose: () => void;
  onRestore?: () => void;
}

export function VersionHistory({ fileId, filename, onClose, onRestore }: VersionHistoryProps) {
  const [versions, setVersions] = useState<FileVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [restoring, setRestoring] = useState<number | null>(null);

  const loadVersions = useCallback(async () => {
    setLoading(true);
    try {
      const data = await filesApi.getVersionHistory(fileId);
      setVersions(data.versions);
    } catch (e) {
      logger.warn('api', 'Failed to load version history', e);
    } finally {
      setLoading(false);
    }
  }, [fileId]);

  useEffect(() => {
    loadVersions();
  }, [loadVersions]);

  const handleDownload = async (version: FileVersion) => {
    try {
      const { blob, filename: dlName } = await getApiClient().getBlob(filesApi.downloadUrl(version.id));
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = dlName || version.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      logger.warn('api', 'Version download failed', e);
    }
  };

  const handleRestore = async (version: FileVersion) => {
    setRestoring(version.id);
    try {
      await filesApi.restoreVersion(version.id);
      await loadVersions();
      onRestore?.();
    } catch (e) {
      logger.warn('api', 'Version restore failed', e);
    } finally {
      setRestoring(null);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-surface-primary border border-border-default rounded-lg shadow-xl w-full max-w-md mx-4">
        <div className="flex items-center justify-between p-4 border-b border-border-default">
          <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
            <History size={20} /> Version History
          </h2>
          <button onClick={onClose} className="p-1 hover:bg-surface-secondary rounded">
            <X size={20} className="text-text-muted" />
          </button>
        </div>

        <div className="p-4">
          <p className="text-sm text-text-muted mb-3">
            Versions of <strong>{filename}</strong>
          </p>

          {loading ? (
            <div className="flex justify-center py-8">
              <Spinner size="sm" />
            </div>
          ) : versions.length <= 1 ? (
            <p className="text-sm text-text-muted text-center py-6">
              No previous versions available.
            </p>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {versions.map((version) => {
                const timeAgo = formatDistanceToNow(new Date(version.created_at), { addSuffix: true });
                return (
                  <div
                    key={version.id}
                    className="flex items-center justify-between py-2 px-3 bg-surface-secondary rounded-md"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm text-text-primary">{timeAgo}</span>
                        {version.is_current && (
                          <span className="text-xs bg-accent/20 text-accent px-1.5 py-0.5 rounded">
                            Current
                          </span>
                        )}
                      </div>
                      <span className="text-xs text-text-muted">{formatBytes(version.size_bytes, { maxUnit: 'GB' })}</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={() => handleDownload(version)}
                        className="p-1.5 text-text-muted hover:text-text-primary hover:bg-surface-primary rounded"
                        title="Download this version"
                      >
                        <Download size={14} />
                      </button>
                      {!version.is_current && (
                        <button
                          onClick={() => handleRestore(version)}
                          disabled={restoring !== null}
                          className="p-1.5 text-text-muted hover:text-accent hover:bg-surface-primary rounded disabled:opacity-50"
                          title="Restore this version"
                        >
                          {restoring === version.id ? (
                            <Spinner size="sm" />
                          ) : (
                            <RotateCcw size={14} />
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex justify-end p-4 border-t border-border-default">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm text-text-secondary hover:bg-surface-secondary rounded-md"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
