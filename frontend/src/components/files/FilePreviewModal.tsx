import { lazy, Suspense, useEffect, useState } from 'react';
import { X, Download } from 'lucide-react';
import { getApiClient, filesApi, getPreviewKind, isVideoFile, mediaApi } from '@forge/sdk';
import type { FileRecord } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';
import { VideoPlayer } from '../media/VideoPlayer.tsx';

// pdf.js is about 800 kB; load it only when a PDF is opened (fix list 49).
const PdfPreview = lazy(() => import('./PdfPreview.tsx').then((m) => ({ default: m.PdfPreview })));

interface FilePreviewModalProps {
  file: FileRecord;
  onClose: () => void;
}

export function FilePreviewModal({ file, onClose }: FilePreviewModalProps) {
  // Video gates before getPreviewKind (which has no 'video' kind) — mirrors mobile.
  const isVideo = isVideoFile(file);
  const kind = isVideo ? 'none' : getPreviewKind(file);
  const [text, setText] = useState<string | null>(null);
  const [textError, setTextError] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [videoError, setVideoError] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (kind !== 'text') return;
    let cancelled = false;
    getApiClient().getText(filesApi.downloadUrl(file.id))
      .then((t) => { if (!cancelled) setText(t); })
      .catch((e) => {
        if (!cancelled) {
          setTextError(true);
          logger.warn('api', 'preview text failed', e);
        }
      });
    return () => { cancelled = true; };
  }, [kind, file.id]);

  const handleDownload = async () => {
    try {
      const { blob, filename } = await getApiClient().getBlob(filesApi.downloadUrl(file.id));
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename || file.filename;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
    } catch (e) { logger.warn('api', 'File download failed', e); }
  };

  return (
    <div className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <button onClick={onClose} className="absolute top-4 right-4 text-white/80 hover:text-white" aria-label="Close">
        <X size={24} />
      </button>
      <button
        onClick={(e) => { e.stopPropagation(); handleDownload(); }}
        className="absolute top-4 right-16 text-white/80 hover:text-white" aria-label="Download"
      >
        <Download size={22} />
      </button>
      <div className="max-w-[90vw] max-h-[90vh]" onClick={(e) => e.stopPropagation()}>
        {isVideo && (
          videoError
            ? <p className="text-white/80">Couldn’t load video. Use the download button above.</p>
            : <div className="w-[80vw] max-w-4xl">
                <VideoPlayer
                  streamUrl={mediaApi.streamUrl(file.id)}
                  title={file.filename}
                  onError={() => setVideoError(true)}
                />
              </div>
        )}
        {kind === 'image' && (
          imgError
            ? <p className="text-white/80">Couldn’t load preview. Use the download button above.</p>
            : <img src={filesApi.viewUrl(file.id)} alt={file.filename}
                   onError={() => setImgError(true)}
                   className="max-w-[90vw] max-h-[90vh] object-contain" />
        )}
        {kind === 'text' && (
          textError ? <p className="text-white/80">Couldn’t load preview.</p>
          : text === null ? <p className="text-white/80">Loading…</p>
          : <pre className="max-w-[90vw] max-h-[90vh] overflow-auto bg-surface-primary text-text-primary text-sm p-4 rounded-md whitespace-pre-wrap break-words">{text}</pre>
        )}
        {kind === 'pdf' && (
          <Suspense fallback={<p className="text-white/80">Loading…</p>}>
            <PdfPreview file={file} />
          </Suspense>
        )}
        {kind === 'none' && !isVideo && (
          <p className="text-white/80">No inline preview for this file type. Use the download button above.</p>
        )}
      </div>
    </div>
  );
}
