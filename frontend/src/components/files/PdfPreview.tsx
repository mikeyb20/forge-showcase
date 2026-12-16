import { useEffect, useState } from 'react';
import { Document, Page, pdfjs } from 'react-pdf';
import { getApiClient, filesApi } from '@forge/sdk';
import type { FileRecord } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';

// Module-level, runs once: point pdf.js at its worker (Vite bundles it as an asset URL).
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

export function PdfPreview({ file }: { file: FileRecord }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [numPages, setNumPages] = useState(0);
  const [page, setPage] = useState(1);

  // Fetch the PDF bytes through the authenticated client (not a token-in-URL), once per file.
  useEffect(() => {
    let cancelled = false;
    let objUrl: string | null = null;
    getApiClient().getBlob(filesApi.downloadUrl(file.id))
      .then(({ blob }) => {
        if (cancelled) return;
        objUrl = URL.createObjectURL(blob);
        setUrl(objUrl);
      })
      .catch((e) => {
        if (!cancelled) {
          setError(true);
          logger.warn('api', 'pdf preview failed', e);
        }
      });
    return () => { cancelled = true; if (objUrl) URL.revokeObjectURL(objUrl); };
  }, [file.id]);

  if (error) {
    return <p className="text-white/80">Couldn’t load preview. Use the download button above.</p>;
  }
  if (!url) return <p className="text-white/80">Loading…</p>;

  const pageWidth = Math.min(window.innerWidth * 0.9, 900);

  return (
    <div className="flex flex-col items-center gap-2 max-h-[90vh] overflow-auto">
      <Document
        file={url}
        onLoadSuccess={({ numPages }) => setNumPages(numPages)}
        onLoadError={() => setError(true)}
        loading={<p className="text-white/80">Loading…</p>}
      >
        <Page
          pageNumber={page}
          width={pageWidth}
          renderTextLayer={false}
          renderAnnotationLayer={false}
        />
      </Document>
      {numPages > 1 && (
        <div className="flex items-center gap-3 text-white/80 text-sm sticky bottom-0 py-2">
          <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            ‹ Prev
          </button>
          <span>Page {page} / {numPages}</span>
          <button disabled={page >= numPages} onClick={() => setPage((p) => p + 1)}>
            Next ›
          </button>
        </div>
      )}
    </div>
  );
}
