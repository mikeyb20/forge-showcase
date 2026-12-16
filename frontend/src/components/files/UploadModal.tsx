import { useRef, useState } from 'react';
import { Upload, X, CheckCircle, AlertCircle } from 'lucide-react';
import { formatBytes } from '@forge/sdk';
import { uploadBrowserFile } from '../../utils/uploadFile.ts';
import { logger } from '../../utils/logger.ts';
import type { FileRecord } from '@forge/sdk';

interface UploadFile {
  file: File;
  progress: number;
  status: 'pending' | 'uploading' | 'done' | 'error';
  error?: string;
  result?: FileRecord;
}

interface UploadModalProps {
  folderId: number | undefined;
  onClose: () => void;
  onUploadComplete: (files: FileRecord[]) => void;
}

export function UploadModal({ folderId, onClose, onUploadComplete }: UploadModalProps) {
  const [uploadFiles, setUploadFiles] = useState<UploadFile[]>([]);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files;
    if (!selected) return;
    const newFiles: UploadFile[] = Array.from(selected).map((file) => ({
      file,
      progress: 0,
      status: 'pending',
    }));
    setUploadFiles((prev) => [...prev, ...newFiles]);
  };

  const removeFile = (idx: number) => {
    setUploadFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const uploadAll = async () => {
    setUploading(true);
    const completed: FileRecord[] = [];

    for (let i = 0; i < uploadFiles.length; i++) {
      const uf = uploadFiles[i];
      if (uf.status === 'done') continue;

      setUploadFiles((prev) =>
        prev.map((f, idx) => (idx === i ? { ...f, status: 'uploading', progress: 0 } : f)),
      );

      try {
        const result = await uploadBrowserFile(uf.file, {
          ...(folderId !== undefined ? { folderId } : {}),
          onProgress: (loaded, total) => {
            const progress = total > 0 ? Math.round((loaded / total) * 100) : 0;
            setUploadFiles((prev) =>
              prev.map((f, idx) => (idx === i ? { ...f, progress } : f)),
            );
          },
        });

        completed.push(result);
        setUploadFiles((prev) =>
          prev.map((f, idx) =>
            idx === i ? { ...f, status: 'done', progress: 100, result } : f,
          ),
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Upload failed';
        logger.warn('api', 'File upload failed', e);
        setUploadFiles((prev) =>
          prev.map((f, idx) =>
            idx === i ? { ...f, status: 'error', error: msg } : f,
          ),
        );
      }
    }

    setUploading(false);
    if (completed.length > 0) {
      onUploadComplete(completed);
    }
  };

  const allDone = uploadFiles.length > 0 && uploadFiles.every((f) => f.status === 'done');
  const hasFiles = uploadFiles.length > 0;

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-surface-primary border border-border-default rounded-lg shadow-xl w-full max-w-md mx-4">
        <div className="flex items-center justify-between p-4 border-b border-border-default">
          <h2 className="text-lg font-semibold text-text-primary">Upload Files</h2>
          <button onClick={onClose} className="p-1 hover:bg-surface-secondary rounded">
            <X size={20} className="text-text-muted" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            onChange={handleFileSelect}
            className="hidden"
          />

          {!hasFiles && (
            <button
              onClick={() => fileInputRef.current?.click()}
              className="w-full py-8 border-2 border-dashed border-border-default rounded-lg
                         hover:border-accent/50 transition-colors flex flex-col items-center gap-2"
            >
              <Upload size={24} className="text-text-muted" />
              <span className="text-sm text-text-muted">Click to select files</span>
            </button>
          )}

          {hasFiles && (
            <div className="max-h-60 overflow-y-auto space-y-2">
              {uploadFiles.map((uf, idx) => (
                <div key={idx} className="flex items-center gap-2 p-2 bg-surface-secondary rounded">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-text-primary truncate">{uf.file.name}</p>
                    <p className="text-xs text-text-muted">{formatBytes(uf.file.size, { maxUnit: 'GB' })}</p>
                    {uf.status === 'uploading' && (
                      <div className="mt-1 h-1.5 bg-surface-primary rounded-full overflow-hidden">
                        <div
                          className="h-full bg-accent rounded-full transition-all"
                          style={{ width: `${uf.progress}%` }}
                        />
                      </div>
                    )}
                    {uf.status === 'error' && (
                      <p className="text-xs text-error mt-0.5">{uf.error}</p>
                    )}
                  </div>
                  {uf.status === 'done' && <CheckCircle size={16} className="text-success shrink-0" />}
                  {uf.status === 'error' && <AlertCircle size={16} className="text-error shrink-0" />}
                  {uf.status === 'pending' && (
                    <button onClick={() => removeFile(idx)} className="p-0.5 hover:bg-surface-primary rounded shrink-0">
                      <X size={14} className="text-text-muted" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {hasFiles && !allDone && (
            <button
              onClick={() => fileInputRef.current?.click()}
              className="text-sm text-accent hover:underline"
            >
              + Add more files
            </button>
          )}
        </div>

        <div className="flex justify-end gap-2 p-4 border-t border-border-default">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm text-text-secondary hover:bg-surface-secondary rounded-md"
          >
            {allDone ? 'Close' : 'Cancel'}
          </button>
          {!allDone && (
            <button
              onClick={uploadAll}
              disabled={!hasFiles || uploading}
              className="px-4 py-2 text-sm font-medium text-on-accent bg-accent rounded-md
                         hover:bg-accent/90 transition-colors disabled:opacity-50"
            >
              {uploading ? 'Uploading...' : `Upload ${uploadFiles.filter((f) => f.status !== 'done').length} file(s)`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
