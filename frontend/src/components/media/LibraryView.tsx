import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Music, Play, Shuffle, User } from 'lucide-react';
import {
  coverKey, formatTrackTime, mediaApi, shuffle as shuffleIndices, trackTitle, type LibraryTrackInfo,
} from '@forge/sdk';
import { useCoverShades } from '@forge/sdk-react';
import { CoverTile } from '../ui/CoverTile.tsx';
import { usePlayer } from '../../hooks/usePlayer.ts';
import { EmptyState } from '../ui/EmptyState.tsx';
import { ErrorState } from '../ui/ErrorState.tsx';
import { logger } from '../../utils/logger.ts';
import {
  groupAlbums, groupArtists, UNKNOWN_ALBUM, UNKNOWN_ARTIST, type AlbumGroup,
} from '../../utils/musicLibrary.ts';

type Tab = 'albums' | 'artists' | 'tracks';
type Filter = { kind: 'album'; key: string } | { kind: 'artist'; key: string } | null;

const PAGE_SIZE = 100;
/** Safety stop for the full-library load: 200 pages = 20,000 tracks. */
const MAX_PAGES = 200;

/** Cover art or a placeholder. `size` in px, or omit to fill the parent. */
function Cover({ fileId, size, className = '' }: { fileId: number | null; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  const style = size ? { width: size, height: size } : undefined;
  const fill = size ? '' : 'w-full h-full';
  if (fileId === null || failed) {
    return (
      <div
        className={`flex items-center justify-center bg-surface-tertiary text-text-muted ${fill} ${className}`}
        style={style}
        aria-hidden="true"
      >
        <Music size={size ? Math.max(14, size / 3) : 40} />
      </div>
    );
  }
  return (
    <img
      src={mediaApi.coverUrl(fileId)}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className={`object-cover bg-surface-tertiary ${fill} ${className}`}
      style={style}
    />
  );
}

/** Music library: all of the user's audio files as Albums, Artists or Tracks. */
export function LibraryView() {
  const { playTrack, currentTrack } = usePlayer();
  const [tracks, setTracks] = useState<LibraryTrackInfo[]>([]);
  const [cursor, setCursor] = useState<{ created_at: string; id: number } | undefined>();
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('albums');
  const [filter, setFilter] = useState<Filter>(null);

  // Albums and artists are grouped on the client, so they are only right once
  // every page is in: load the whole library, page by page, showing each page
  // as it arrives. `runRef` drops a run superseded by a retry or unmount.
  const runRef = useRef(0);
  const loadLibrary = useCallback(async (from?: { created_at: string; id: number }) => {
    const run = ++runRef.current;
    setLoading(true);
    setError(null);
    let after = from;
    try {
      for (let page = 0; page < MAX_PAGES; page++) {
        const res = await mediaApi.listTracks(after, PAGE_SIZE);
        if (run !== runRef.current) return;
        const first = !after;
        setTracks((prev) => (first ? res.tracks : [...prev, ...res.tracks]));
        setHasMore(res.has_more);
        setCursor(res.next_cursor);
        if (!res.has_more || !res.next_cursor) break;
        after = res.next_cursor;
      }
    } catch (e) {
      if (run !== runRef.current) return;
      logger.warn('media', 'Failed to load music library', e);
      setError('Could not load all of your music.');
    } finally {
      if (run === runRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLibrary();
    return () => {
      runRef.current++;
    };
  }, [loadLibrary]);

  const albums = useMemo(() => groupAlbums(tracks), [tracks]);
  const artists = useMemo(() => groupArtists(tracks), [tracks]);
  // Albums without art get a placeholder cover (fix 54/66); shades only for those.
  const { shades: albumShades, setShade: setAlbumShade } = useCoverShades(
    'album',
    useMemo(() => albums.filter((a) => a.coverFileId === null).map((a) => coverKey(a)), [albums]),
  );
  const trackAlbumShade = (t: LibraryTrackInfo) =>
    albumShades[coverKey({ artist: t.artist?.trim() || UNKNOWN_ARTIST, album: t.album?.trim() || UNKNOWN_ALBUM })];

  const visibleTracks = useMemo(() => {
    if (filter?.kind === 'album') return albums.find((a) => a.key === filter.key)?.tracks ?? [];
    if (filter?.kind === 'artist') return artists.find((a) => a.key === filter.key)?.tracks ?? [];
    return tracks;
  }, [filter, albums, artists, tracks]);

  const play = useCallback(
    (list: readonly LibraryTrackInfo[], index: number, shuffle = false) => {
      if (list.length === 0) return;
      let queue = list.map((t) => mediaApi.buildTrackFromPlaylist(t));
      let start = index;
      if (shuffle) {
        // Unbiased Fisher-Yates (sort with a random comparator is not).
        queue = shuffleIndices(queue.length).map((i) => queue[i]!);
        start = 0;
      }
      playTrack(queue[start], queue);
    },
    [playTrack],
  );

  const heading = filter
    ? filter.kind === 'album'
      ? albums.find((a) => a.key === filter.key)?.album
      : artists.find((a) => a.key === filter.key)?.artist
    : 'Music';

  const subtitle = `${tracks.length}${hasMore ? '+' : ''} tracks · ${albums.length} albums · ${artists.length} artists`;

  if (!loading && error && tracks.length === 0) {
    return <ErrorState title={error} onRetry={() => void loadLibrary()} />;
  }

  if (!loading && tracks.length === 0) {
    return (
      <EmptyState
        icon={<Music size={48} />}
        title="No music yet"
        description="Upload audio files in Files and they show up here, sorted into albums and artists."
      />
    );
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="px-4 md:px-6 pt-5 pb-3 flex flex-wrap items-end gap-3 justify-between">
        <div className="min-w-0">
          {filter && (
            <button
              onClick={() => setFilter(null)}
              className="inline-flex items-center gap-1.5 text-sm text-text-secondary hover:text-text-primary mb-1 min-h-8"
            >
              <ArrowLeft size={16} /> Library
            </button>
          )}
          <h2 className="text-2xl font-semibold text-text-primary truncate">{heading}</h2>
          {!filter && <p className="text-sm text-text-secondary mt-0.5">{subtitle}</p>}
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => play(filter ? visibleTracks : tracks, 0, true)}
            className="min-h-10 px-4 rounded-full bg-tonal hover:bg-tonal-hover text-on-tonal ring-1 ring-inset ring-tonal-border text-sm font-medium inline-flex items-center gap-2"
          >
            <Shuffle size={16} /> Shuffle
          </button>
          <button
            onClick={() => play(filter ? visibleTracks : tracks, 0)}
            className="min-h-10 px-4 rounded-full bg-accent text-on-accent text-sm font-medium hover:bg-accent-hover inline-flex items-center gap-2"
          >
            <Play size={16} /> Play
          </button>
        </div>
      </div>

      {!filter && (
        <div role="tablist" aria-label="Library view" className="px-4 md:px-6 flex gap-2 mb-4">
          {(['albums', 'artists', 'tracks'] as const).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={`min-h-9 px-4 rounded-full text-sm capitalize transition-colors ${
                tab === t
                  ? 'bg-text-primary text-surface-primary'
                  : 'bg-surface-secondary text-text-secondary border border-border-subtle hover:text-text-primary'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      )}

      <div className="px-4 md:px-6 pb-6">
        {!filter && tab === 'albums' && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
            {albums.map((a: AlbumGroup) => (
              <div key={a.key} className="group">
                <div className="relative aspect-square rounded-lg overflow-hidden">
                  <button
                    onClick={() => setFilter({ kind: 'album', key: a.key })}
                    aria-label={`Open ${a.album}`}
                    className="absolute inset-0"
                  >
                    {a.coverFileId !== null && <Cover fileId={a.coverFileId} />}
                  </button>
                  {a.coverFileId === null && (
                    // The tile lets clicks through to the open button under it; only its
                    // repick ◐ takes clicks (fix 54).
                    <div className="pointer-events-none absolute inset-0">
                      <CoverTile
                        type="album"
                        name={a.album}
                        shade={albumShades[coverKey(a)]}
                        className="w-full rounded-lg"
                        onRepick={(sh) => setAlbumShade(coverKey(a), sh)}
                      />
                    </div>
                  )}
                  <button
                    onClick={() => play(a.tracks, 0)}
                    aria-label={`Play ${a.album}`}
                    className="absolute right-2 bottom-2 w-11 h-11 rounded-full bg-accent text-on-accent flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity shadow-md"
                  >
                    <Play size={18} />
                  </button>
                </div>
                <button
                  onClick={() => setFilter({ kind: 'album', key: a.key })}
                  tabIndex={-1}
                  className="block w-full text-left"
                >
                  <p className="mt-2 text-sm font-medium text-text-primary truncate">{a.album}</p>
                  <p className="text-xs text-text-secondary truncate">
                    {a.artist} · {a.tracks.length} {a.tracks.length === 1 ? 'track' : 'tracks'}
                  </p>
                </button>
              </div>
            ))}
          </div>
        )}

        {!filter && tab === 'artists' && (
          <div className="rounded-lg border border-border-subtle bg-surface-secondary divide-y divide-border-subtle">
            {artists.map((a) => (
              <button
                key={a.key}
                onClick={() => setFilter({ kind: 'artist', key: a.key })}
                className="w-full flex items-center gap-3 px-4 py-3 min-h-12 text-left hover:bg-surface-tertiary"
              >
                <span className="w-9 h-9 rounded-full bg-accent-muted text-accent flex items-center justify-center">
                  <User size={16} />
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-sm text-text-primary truncate">{a.artist}</span>
                  <span className="block text-xs text-text-secondary">
                    {a.tracks.length} {a.tracks.length === 1 ? 'track' : 'tracks'} · {a.albumCount}{' '}
                    {a.albumCount === 1 ? 'album' : 'albums'}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}

        {(filter || tab === 'tracks') && (
          <div className="rounded-lg border border-border-subtle bg-surface-secondary divide-y divide-border-subtle">
            {visibleTracks.map((t, i) => {
              const active = currentTrack?.fileId === t.file_id;
              return (
                <button
                  key={t.file_id}
                  onClick={() => play(visibleTracks, i)}
                  className={`w-full flex items-center gap-3 px-3 py-2 min-h-12 text-left hover:bg-surface-tertiary ${
                    active ? 'bg-accent-muted' : ''
                  }`}
                >
                  {t.cover_art_url ? (
                    <Cover fileId={t.file_id} size={40} className="rounded shrink-0" />
                  ) : (
                    <CoverTile
                      type="album"
                      name={t.album?.trim() || trackTitle(t)}
                      shade={trackAlbumShade(t)}
                      showType={false}
                      className="w-10 rounded"
                    />
                  )}
                  <span className="flex-1 min-w-0">
                    <span className={`block text-sm truncate ${active ? 'text-accent font-medium' : 'text-text-primary'}`}>
                      {trackTitle(t)}
                    </span>
                    <span className="block text-xs text-text-secondary truncate">
                      {[t.artist, t.album].filter(Boolean).join(' · ') || 'Unknown artist'}
                    </span>
                  </span>
                  <span className="text-xs text-text-muted tabular-nums shrink-0">
                    {formatTrackTime(t.duration_seconds)}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {hasMore && loading && (
          <p className="text-sm text-text-muted py-4 text-center" role="status">
            Loading the rest of your library… {tracks.length} tracks so far
          </p>
        )}
        {hasMore && !loading && (
          <div className="flex justify-center mt-4">
            <button
              onClick={() => void loadLibrary(cursor)}
              className="min-h-11 px-4 rounded-full border border-border-default text-sm text-text-primary hover:bg-surface-tertiary"
            >
              Load the rest
            </button>
          </div>
        )}
        {loading && tracks.length === 0 && (
          <p className="text-sm text-text-muted py-8 text-center">Loading your music…</p>
        )}
        {error && tracks.length > 0 && <p className="text-sm text-error mt-3">{error}</p>}
      </div>
    </div>
  );
}
