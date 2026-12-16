import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Image as ImageIcon, Trash2, Upload, X } from 'lucide-react';
import { filesApi, imagesApi, groupImagesByDate } from '@forge/sdk';
import type { ImageListItem } from '@forge/sdk';
import { useRetryingImage } from '@forge/sdk-react';
import { InfiniteScroll } from '../common/InfiniteScroll.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { ErrorState } from '../ui/ErrorState.tsx';
import { PageHeader } from '../ui/PageHeader.tsx';
import { Button } from '../ui/Button.tsx';
import { Skeleton } from '../ui/Skeleton.tsx';
import { PhotoLightbox } from './PhotoLightbox.tsx';
import { UploadModal } from '../files/UploadModal.tsx';
import { logger } from '../../utils/logger.ts';
import { GAP, justifyRows, photoAspect } from './justifyRows.ts';

/** The upload target, the same folder the phone app uses (mobile/src/state/photosFolder.ts). */
const PHOTOS_FOLDER_NAME = 'Photos';

/** The width of an element, kept up to date (0 until it is laid out). */
function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

/** One photo. A fresh upload's thumbnail can 404 for a moment, so it asks again. */
function GridThumb({ fileId, alt }: { fileId: number; alt: string }) {
  const thumb = useRetryingImage(imagesApi.thumbnailUrl(fileId));
  if (thumb.failed) return <ImageIcon size={32} className="m-auto h-full text-text-muted" aria-label={alt} />;
  return <img src={thumb.src} alt={alt} loading="lazy" onError={thumb.onError} className="w-full h-full object-cover" />;
}

export function PhotoGallery() {
  const [items, setItems] = useState<ImageListItem[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [uploadFolder, setUploadFolder] = useState<number | null>(null);
  const [wrapRef, width] = useWidth<HTMLDivElement>();

  const load = useCallback(async (c?: string) => {
    setLoading(true);
    if (!c) setError(null);
    try {
      const data = await imagesApi.listImages(c ? { cursor: c, limit: 60 } : { limit: 60 });
      setItems((prev) => (c ? [...prev, ...data.images] : data.images));
      if (typeof data.total === 'number') setTotal(data.total);
      setHasMore(data.hasMore);
      setCursor(data.nextCursor);
    } catch (e) {
      logger.warn('ui', 'Failed to load photos', e);
      if (!c) setError(e instanceof Error && e.message ? e.message : 'The server did not answer.');
      setHasMore(false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = useCallback(() => {
    if (cursor) void load(cursor);
  }, [cursor, load]);

  // Upload goes to the root "Photos" folder, made on first use (same rule as the phone app).
  const startUpload = useCallback(async () => {
    try {
      const res = await filesApi.listRootFolders();
      const found = res.folders.find((f) => f.name.toLowerCase() === PHOTOS_FOLDER_NAME.toLowerCase());
      const folder = found ?? (await filesApi.createFolder(PHOTOS_FOLDER_NAME));
      setUploadFolder(folder.id);
    } catch (e) {
      logger.warn('ui', 'Could not find or make the Photos folder', e);
      setError("Couldn't open the Photos folder for the upload.");
    }
  }, []);

  const toggle = (fileId: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return next;
    });

  const stopSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
  };

  const deleteSelected = async () => {
    const ids = [...selected];
    if (ids.length === 0) return;
    if (!confirm(`Delete ${ids.length} ${ids.length === 1 ? 'photo' : 'photos'}? This deletes the files too.`)) return;
    setDeleting(true);
    const gone = new Set<number>();
    for (const id of ids) {
      try {
        await filesApi.remove(id);
        gone.add(id);
      } catch (e) {
        logger.warn('ui', 'Failed to delete photo', e);
      }
    }
    setItems((prev) => prev.filter((i) => !gone.has(i.fileId)));
    setTotal((t) => (t === null ? t : Math.max(0, t - gone.size)));
    setDeleting(false);
    stopSelecting();
  };

  const count = total ?? items.length;
  const header = (
    <PageHeader
      title="Photos"
      meta={count > 0 ? `${count}${total === null && hasMore ? '+' : ''} ${count === 1 ? 'photo' : 'photos'}` : undefined}
      actions={
        selecting ? (
          <>
            <span className="text-sm text-text-secondary" role="status">{selected.size} selected</span>
            <Button
              variant="danger"
              onClick={() => void deleteSelected()}
              disabled={selected.size === 0}
              loading={deleting}
              className="!px-3 !py-1.5 text-sm"
            >
              <Trash2 size={16} /> Delete
            </Button>
            <Button variant="tonal" onClick={stopSelecting} className="!px-3 !py-1.5 text-sm">
              <X size={16} /> Done
            </Button>
          </>
        ) : (
          <>
            {items.length > 0 && (
              <Button variant="tonal" onClick={() => setSelecting(true)} className="!px-3 !py-1.5 text-sm">
                <Check size={16} /> Select
              </Button>
            )}
            <Button onClick={() => void startUpload()} className="!px-3 !py-1.5 text-sm">
              <Upload size={16} /> Upload
            </Button>
          </>
        )
      }
    />
  );

  const uploadModal = uploadFolder !== null && (
    <UploadModal
      folderId={uploadFolder}
      onClose={() => setUploadFolder(null)}
      onUploadComplete={() => void load()}
    />
  );

  let body: React.ReactNode;
  if (error && items.length === 0) {
    body = <ErrorState title="Couldn't load your photos" description={error} onRetry={() => void load()} />;
  } else if (loading && items.length === 0) {
    body = (
      <div className="flex flex-wrap gap-1" aria-busy="true">
        {Array.from({ length: 12 }).map((_, i) => (
          <Skeleton key={i} className={`h-32 rounded ${['w-44', 'w-28', 'w-52', 'w-36'][i % 4]}`} />
        ))}
      </div>
    );
  } else if (items.length === 0) {
    body = (
      <EmptyState
        icon={<ImageIcon size={48} />}
        title="No photos yet"
        description="Photos you upload will appear here, grouped by date."
      />
    );
  } else {
    const targetHeight = width < 640 ? 120 : 200;
    const indexOf = new Map(items.map((it, i) => [it.fileId, i]));
    body = (
      <InfiniteScroll hasMore={hasMore} loading={loading} onLoadMore={loadMore}>
        {groupImagesByDate(items).map((g) => (
          <section key={g.key} className="mb-5" aria-label={g.label}>
            {/* Sticky date heading (fix item 64): stays at the top while its photos scroll. */}
            <h2 className="sticky top-0 z-10 -mx-4 md:-mx-6 px-4 md:px-6 py-1.5 mb-1 text-sm font-semibold text-text-secondary bg-surface-primary/95 backdrop-blur">
              {g.label}
            </h2>
            <div className="flex flex-col" style={{ gap: GAP }}>
              {justifyRows(g.items, photoAspect, width, targetHeight).map((row, r) => (
                <div key={r} className="flex" style={{ gap: GAP, height: row.height }} data-testid="photo-row">
                  {row.items.map(({ item, width: w }) => {
                    const idx = indexOf.get(item.fileId) ?? 0;
                    const isSel = selected.has(item.fileId);
                    return (
                      <button
                        key={item.fileId}
                        onClick={() => (selecting ? toggle(item.fileId) : setActiveIndex(idx))}
                        aria-pressed={selecting ? isSel : undefined}
                        aria-label={item.filename}
                        className={`relative shrink-0 overflow-hidden rounded bg-surface-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-border-focus ${
                          isSel ? 'ring-4 ring-inset ring-accent' : ''
                        }`}
                        style={{ width: Math.floor(w), height: row.height }}
                      >
                        <GridThumb fileId={item.fileId} alt={item.filename} />
                        {selecting && (
                          <span
                            aria-hidden="true"
                            className={`absolute left-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-white ${
                              isSel ? 'bg-accent text-on-accent' : 'bg-black/30'
                            }`}
                          >
                            {isSel && <Check size={14} />}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </section>
        ))}
        {error && <p className="text-sm text-error mt-2" role="alert">{error}</p>}
      </InfiniteScroll>
    );
  }

  return (
    <div className="px-4 md:px-6 pt-4 pb-6">
      {header}
      <div ref={wrapRef}>{body}</div>
      {activeIndex !== null && (
        <PhotoLightbox
          items={items}
          index={activeIndex}
          onClose={() => setActiveIndex(null)}
          onNavigate={setActiveIndex}
        />
      )}
      {uploadModal}
    </div>
  );
}
