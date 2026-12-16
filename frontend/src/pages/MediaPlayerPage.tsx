import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { ArrowLeft, Film, Music, Pause, Play } from 'lucide-react';
import { AppShell } from '../components/layout/AppShell.tsx';
import { VideoPlayer } from '../components/media/VideoPlayer.tsx';
import type { SubtitleTrack } from '../components/media/VideoPlayer.tsx';
import { Spinner } from '../components/common/Spinner.tsx';
import { filesApi, formatBytes } from '@forge/sdk';
import { mediaApi, isVideoFile, isAudioFile } from '@forge/sdk';
import { usePlayer } from '../hooks/usePlayer.ts';
import { logger } from '../utils/logger.ts';
import type { FileRecord } from '@forge/sdk';
import type { MediaMetadataResponse } from '@forge/sdk';

function formatDuration(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return '0:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s}s`;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function MediaPlayerPage() {
  const { fileId: fileIdParam } = useParams<{ fileId: string }>();
  const navigate = useNavigate();
  const {
    isPlaying: audioIsPlaying,
    togglePlay: audioTogglePlay,
    playTrack,
    currentTrack,
  } = usePlayer();
  const audioPlayingRef = useRef(false);
  audioPlayingRef.current = audioIsPlaying;

  const [file, setFile] = useState<FileRecord | null>(null);
  const [metadata, setMetadata] = useState<MediaMetadataResponse | null>(null);
  const [subtitles, setSubtitles] = useState<SubtitleTrack[]>([]);
  const [relatedFiles, setRelatedFiles] = useState<FileRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fileId = fileIdParam ? parseInt(fileIdParam, 10) : NaN;

  useEffect(() => {
    if (isNaN(fileId)) {
      setError('Invalid file ID');
      setLoading(false);
      return;
    }

    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      try {
        const fileMeta = await filesApi.getMeta(fileId);
        if (cancelled) return;
        setFile(fileMeta);

        try {
          const mediaMeta = await mediaApi.getMetadata(fileId);
          if (!cancelled) setMetadata(mediaMeta);
        } catch {
          // Media metadata not available
        }

        if (fileMeta.folder_id) {
          try {
            const folder = await filesApi.getFolder(fileMeta.folder_id);
            if (cancelled) return;

            // Find subtitle files matching {videoBaseName}.{lang}.vtt
            const baseName = fileMeta.filename.replace(/\.[^.]+$/, '');
            const vttPattern = new RegExp(
              `^${escapeRegExp(baseName)}\\.([a-zA-Z]{2,})\\.vtt$`,
              'i',
            );
            const subs: SubtitleTrack[] = [];
            for (const f of folder.files) {
              const match = f.filename.match(vttPattern);
              if (match) {
                subs.push({
                  label: match[1].toUpperCase(),
                  srcLang: match[1].toLowerCase(),
                  url: mediaApi.streamUrl(f.id),
                });
              }
            }
            setSubtitles(subs);

            const related = folder.files.filter(
              (f) => f.id !== fileId && (isVideoFile(f) || isAudioFile(f)),
            );
            setRelatedFiles(related);
          } catch {
            // Folder fetch failed
          }
        }
      } catch (e) {
        if (!cancelled) {
          logger.warn('media', 'Failed to load media page', e);
          setError('File not found');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [fileId]);

  // Pause audio player when video starts playing
  const handleVideoPlay = useCallback(() => {
    if (audioPlayingRef.current) {
      audioTogglePlay();
    }
  }, [audioTogglePlay]);

  if (loading) {
    return (
      <AppShell>
        <div className="flex justify-center py-20">
          <Spinner />
        </div>
      </AppShell>
    );
  }

  if (error || !file) {
    return (
      <AppShell>
        <div className="max-w-5xl mx-auto p-6 text-center py-20">
          <p className="text-text-secondary mb-4">{error || 'File not found'}</p>
          <Link to="/files" className="text-accent hover:underline">
            Back to Files
          </Link>
        </div>
      </AppShell>
    );
  }

  const streamUrl = mediaApi.streamUrl(fileId);
  const posterUrl = mediaApi.coverUrl(fileId);
  const displayTitle = metadata?.title || file.filename;
  const isAudio = isAudioFile(file);
  const isCurrent = currentTrack?.fileId === file.id;

  // Audio plays through the app-wide player (bottom bar), queued with the folder's other audio.
  const handleAudioPlay = () => {
    if (isCurrent) {
      audioTogglePlay();
      return;
    }
    const track = mediaApi.buildTrack(file, metadata ?? undefined);
    const queue = [track, ...relatedFiles.filter((f) => isAudioFile(f) && f.id !== file.id).map((f) => mediaApi.buildTrack(f))];
    playTrack(track, queue);
  };

  return (
    <AppShell>
      <div className="max-w-5xl mx-auto p-6">
        <Link
          to={file.folder_id ? `/files/${file.folder_id}` : '/files'}
          className="inline-flex items-center gap-1.5 text-sm text-text-muted hover:text-text-primary mb-4 transition-colors"
        >
          <ArrowLeft size={16} /> Back to files
        </Link>

        {isAudio ? (
          <div className="flex flex-col sm:flex-row gap-6 items-center sm:items-end bg-surface-secondary border border-border-subtle rounded-xl p-6">
            {metadata?.cover_art_url ? (
              <img
                src={posterUrl}
                alt=""
                className="w-48 h-48 rounded-lg object-cover shadow-lg shrink-0"
              />
            ) : (
              <div className="w-48 h-48 rounded-lg bg-surface-tertiary flex items-center justify-center text-text-muted shrink-0">
                <Music size={56} />
              </div>
            )}
            <div className="flex-1 min-w-0 text-center sm:text-left">
              <p className="text-xs uppercase tracking-wider text-text-muted mb-1">Track</p>
              <p className="text-2xl font-semibold text-text-primary break-words">{displayTitle}</p>
              <p className="text-sm text-text-secondary mt-1">
                {[metadata?.artist, metadata?.album].filter(Boolean).join(' · ') || 'Unknown artist'}
              </p>
              <button
                onClick={handleAudioPlay}
                className="mt-5 min-h-11 px-6 rounded-full bg-accent text-on-accent font-medium hover:bg-accent-hover inline-flex items-center gap-2"
              >
                {isCurrent && audioIsPlaying ? <Pause size={18} /> : <Play size={18} />}
                {isCurrent && audioIsPlaying ? 'Pause' : 'Play'}
              </button>
            </div>
          </div>
        ) : (
          <VideoPlayer
            streamUrl={streamUrl}
            title={displayTitle}
            subtitles={subtitles.length > 0 ? subtitles : undefined}
            posterUrl={posterUrl}
            onPlay={handleVideoPlay}
          />
        )}

        <div className="mt-4 space-y-1">
          {isAudio ? (
            <h1 className="sr-only">{displayTitle}</h1>
          ) : (
            <h1 className="text-xl font-semibold text-text-primary">{displayTitle}</h1>
          )}
          <p className="text-sm text-text-muted">
            {formatBytes(file.size_bytes, { maxUnit: 'GB' })}
            {metadata?.duration_seconds ? ` \u00b7 ${formatDuration(metadata.duration_seconds)}` : ''}
            {file.mime_type ? ` \u00b7 ${file.mime_type}` : ''}
          </p>
        </div>

        {relatedFiles.length > 0 && (
          <div className="mt-8">
            <h2 className="text-sm font-semibold text-text-muted uppercase tracking-wider mb-3">
              Related Media
            </h2>
            <div className="space-y-1">
              {relatedFiles.map((rf) => (
                <button
                  key={rf.id}
                  onClick={() => navigate(`/media/${rf.id}`)}
                  className="flex items-center gap-3 w-full px-3 py-2.5 rounded-lg hover:bg-surface-secondary transition-colors text-left"
                >
                  {isVideoFile(rf) ? (
                    <Film size={18} className="text-text-muted shrink-0" />
                  ) : (
                    <Music size={18} className="text-text-muted shrink-0" />
                  )}
                  <span className="text-sm text-text-primary truncate">{rf.filename}</span>
                  <span className="text-xs text-text-muted shrink-0 ml-auto">
                    {formatBytes(rf.size_bytes, { maxUnit: 'GB' })}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
