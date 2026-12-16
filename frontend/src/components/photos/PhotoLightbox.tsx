import { useEffect, useState } from 'react';
import { X, ChevronLeft, ChevronRight } from 'lucide-react';
import { imagesApi } from '@forge/sdk';
import type { ImageListItem, ImageMetadata } from '@forge/sdk';

interface Props {
  items: ImageListItem[];
  index: number;
  onClose: () => void;
  onNavigate: (i: number) => void;
}

export function PhotoLightbox({ items, index, onClose, onNavigate }: Props) {
  const item = items[index];
  // Keyed by fileId so stale metadata never shows for the next photo, without
  // a synchronous setState reset inside the effect (react-hooks/set-state-in-effect).
  const [loaded, setLoaded] = useState<{ fileId: ImageListItem['fileId']; meta: ImageMetadata } | null>(
    null,
  );
  const meta = loaded && loaded.fileId === item.fileId ? loaded.meta : null;

  useEffect(() => {
    let active = true;
    const fileId = item.fileId;
    imagesApi
      .getImageMeta(fileId)
      .then((m) => {
        if (active) setLoaded({ fileId, meta: m });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [item.fileId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft' && index > 0) onNavigate(index - 1);
      else if (e.key === 'ArrowRight' && index < items.length - 1) onNavigate(index + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, items.length, onClose, onNavigate]);

  const dims = meta?.width && meta?.height ? `${meta.width} × ${meta.height}` : null;
  const camera = [meta?.cameraMake, meta?.cameraModel].filter(Boolean).join(' ') || null;
  const taken = meta?.takenAt ? new Date(meta.takenAt).toLocaleString() : null;

  return (
    <div
      className="fixed inset-0 bg-black/85 z-50 flex items-center justify-center"
      onClick={onClose}
    >
      <button
        onClick={onClose}
        aria-label="Close"
        className="absolute top-4 right-4 text-white/80 hover:text-white"
      >
        <X size={24} />
      </button>
      {index > 0 && (
        <button
          aria-label="Previous"
          onClick={(e) => {
            e.stopPropagation();
            onNavigate(index - 1);
          }}
          className="absolute left-2 md:left-4 text-white/70 hover:text-white"
        >
          <ChevronLeft size={32} />
        </button>
      )}
      {index < items.length - 1 && (
        <button
          aria-label="Next"
          onClick={(e) => {
            e.stopPropagation();
            onNavigate(index + 1);
          }}
          className="absolute right-2 md:right-4 text-white/70 hover:text-white"
        >
          <ChevronRight size={32} />
        </button>
      )}
      <img
        src={imagesApi.fullImageUrl(item.fileId)}
        alt={item.filename}
        className="max-w-[85vw] max-h-[85vh] object-contain"
        onClick={(e) => e.stopPropagation()}
      />
      <div
        className="absolute bottom-0 inset-x-0 bg-black/60 text-white p-3 text-xs space-y-0.5"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="font-medium text-sm">{item.filename}</p>
        {dims && <p className="text-white/70">{dims}</p>}
        {camera && <p className="text-white/70">{camera}</p>}
        {taken && <p className="text-white/70">{taken}</p>}
      </div>
    </div>
  );
}
