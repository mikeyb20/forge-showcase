import { useState, useCallback } from 'react';
import { X, Download, FileText } from 'lucide-react';
import { formatBytes, getApiClient } from '@forge/sdk';
import type { ProjectFile } from '@forge/sdk';

interface ScreenshotGalleryProps {
  files: ProjectFile[];
}

export function ScreenshotGallery({ files }: ScreenshotGalleryProps) {
  const [lightboxFile, setLightboxFile] = useState<ProjectFile | null>(null);

  const imageFiles = files.filter((f) => f.mime_type.startsWith('image/'));
  const otherFiles = files.filter((f) => !f.mime_type.startsWith('image/'));

  const token = getApiClient().getUrlToken();

  const handleDownload = useCallback(async (fileId: number, filename: string) => {
    try {
      const { blob } = await getApiClient().getBlob(`/api/v1/files/${fileId}/download`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }, []);

  if (files.length === 0) return null;

  return (
    <div>
      {/* Image grid */}
      {imageFiles.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-4">
          {imageFiles.map((f) => (
            <button
              key={f.id}
              onClick={() => setLightboxFile(f)}
              className="aspect-video bg-surface-secondary rounded overflow-hidden border border-border-default hover:border-accent transition-colors"
            >
              <img
                src={`/api/v1/files/${f.file_id}/download${token ? `?token=${encodeURIComponent(token)}` : ''}`}
                alt={f.filename}
                className="w-full h-full object-cover"
              />
            </button>
          ))}
        </div>
      )}

      {/* Other file downloads */}
      {otherFiles.length > 0 && (
        <div className="space-y-1">
          {otherFiles.map((f) => (
            <div key={f.id} className="flex items-center justify-between px-3 py-2 bg-surface-secondary rounded text-sm">
              <div className="flex items-center gap-2 min-w-0">
                <FileText size={14} className="text-text-muted shrink-0" />
                <span className="text-text-primary truncate">{f.filename}</span>
                <span className="text-text-muted text-xs shrink-0">
                  {formatBytes(f.size_bytes, { maxUnit: 'MB' })}
                </span>
              </div>
              <button
                onClick={() => handleDownload(f.file_id, f.filename)}
                className="text-text-muted hover:text-accent shrink-0 ml-2"
              >
                <Download size={14} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Lightbox overlay */}
      {lightboxFile && (
        <div
          className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4"
          onClick={() => setLightboxFile(null)}
        >
          <button
            onClick={() => setLightboxFile(null)}
            className="absolute top-4 right-4 text-white/80 hover:text-white"
          >
            <X size={24} />
          </button>
          <img
            src={`/api/v1/files/${lightboxFile.file_id}/download${token ? `?token=${encodeURIComponent(token)}` : ''}`}
            alt={lightboxFile.filename}
            className="max-w-full max-h-full object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
}
