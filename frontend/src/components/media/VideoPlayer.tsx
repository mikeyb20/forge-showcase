import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  Maximize,
  Minimize,
  PictureInPicture2,
  Subtitles,
  Volume2,
  VolumeX,
  Volume1,
} from 'lucide-react';
import { useLocalStorage } from '../../hooks/useLocalStorage.ts';

export interface SubtitleTrack {
  label: string;
  srcLang: string;
  url: string;
}

interface VideoPlayerProps {
  streamUrl: string;
  title: string;
  subtitles?: SubtitleTrack[];
  posterUrl?: string;
  onPlay?: () => void;
  onPause?: () => void;
  onError?: () => void;
}

function formatTime(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return '0:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function VideoPlayer(
  { streamUrl, title, subtitles, posterUrl, onPlay, onPause, onError }: VideoPlayerProps,
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<number>(0);
  const onPlayRef = useRef(onPlay);
  const onPauseRef = useRef(onPause);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onPlayRef.current = onPlay;
    onPauseRef.current = onPause;
    onErrorRef.current = onError;
  });

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [storedVolume, setStoredVolume] = useLocalStorage('forge_player_volume', 0.8);
  const [storedMuted, setStoredMuted] = useLocalStorage('forge_player_muted', false);
  const [volume, setVolumeState] = useState(storedVolume);
  const [isMuted, setIsMuted] = useState(storedMuted);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPiPSupported] = useState(() => 'pictureInPictureEnabled' in document);
  const [isPiP, setIsPiP] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [isSeeking, setIsSeeking] = useState(false);
  const [activeSubtitleIdx, setActiveSubtitleIdx] = useState(-1);

  // Initialize video volume
  useEffect(() => {
    const video = videoRef.current;
    if (video) {
      video.volume = storedVolume;
      video.muted = storedMuted;
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Video event listeners
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const onTimeUpdate = () => {
      if (!isSeeking) setCurrentTime(video.currentTime);
    };
    const onDurationChange = () => setDuration(video.duration || 0);
    const onPlayEvent = () => {
      setIsPlaying(true);
      onPlayRef.current?.();
    };
    const onPauseEvent = () => {
      setIsPlaying(false);
      onPauseRef.current?.();
    };
    const onEnterpip = () => setIsPiP(true);
    const onLeavepip = () => setIsPiP(false);
    const onErrorEvent = () => onErrorRef.current?.();

    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('durationchange', onDurationChange);
    video.addEventListener('play', onPlayEvent);
    video.addEventListener('pause', onPauseEvent);
    video.addEventListener('enterpictureinpicture', onEnterpip);
    video.addEventListener('leavepictureinpicture', onLeavepip);
    video.addEventListener('error', onErrorEvent);

    return () => {
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('durationchange', onDurationChange);
      video.removeEventListener('play', onPlayEvent);
      video.removeEventListener('pause', onPauseEvent);
      video.removeEventListener('enterpictureinpicture', onEnterpip);
      video.removeEventListener('leavepictureinpicture', onLeavepip);
      video.removeEventListener('error', onErrorEvent);
    };
  }, [isSeeking]);

  // Fullscreen change listener
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Auto-hide controls
  const resetHideTimer = useCallback(() => {
    setShowControls(true);
    window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) {
        setShowControls(false);
      }
    }, 3000);
  }, []);

  useEffect(() => {
    return () => window.clearTimeout(hideTimerRef.current);
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, []);

  const seekTo = useCallback((time: number) => {
    const video = videoRef.current;
    if (video && isFinite(time) && video.duration) {
      video.currentTime = Math.max(0, Math.min(time, video.duration));
    }
  }, []);

  const handleVolumeChange = useCallback((v: number) => {
    const clamped = Math.max(0, Math.min(1, v));
    if (videoRef.current) videoRef.current.volume = clamped;
    setVolumeState(clamped);
    setStoredVolume(clamped);
  }, [setStoredVolume]);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const next = !video.muted;
    video.muted = next;
    setIsMuted(next);
    setStoredMuted(next);
  }, [setStoredMuted]);

  const toggleFullscreen = useCallback(() => {
    if (!containerRef.current) return;
    if (document.fullscreenElement) {
      document.exitFullscreen();
    } else {
      containerRef.current.requestFullscreen();
    }
  }, []);

  const togglePiP = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await video.requestPictureInPicture();
      }
    } catch {
      // PiP not supported or denied
    }
  }, []);

  const cycleSubtitles = useCallback(() => {
    if (!subtitles || subtitles.length === 0) return;
    const video = videoRef.current;
    if (!video) return;

    const nextIdx = activeSubtitleIdx + 1 >= subtitles.length ? -1 : activeSubtitleIdx + 1;
    setActiveSubtitleIdx(nextIdx);

    for (let i = 0; i < video.textTracks.length; i++) {
      video.textTracks[i].mode = i === nextIdx ? 'showing' : 'hidden';
    }
  }, [subtitles, activeSubtitleIdx]);

  // Keyboard shortcuts (scoped to container)
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return;

    switch (e.key) {
      case ' ':
      case 'k':
        e.preventDefault();
        togglePlay();
        break;
      case 'f':
        e.preventDefault();
        toggleFullscreen();
        break;
      case 'ArrowLeft':
        e.preventDefault();
        seekTo((videoRef.current?.currentTime ?? 0) - 10);
        break;
      case 'ArrowRight':
        e.preventDefault();
        seekTo((videoRef.current?.currentTime ?? 0) + 10);
        break;
      case 'ArrowUp':
        e.preventDefault();
        handleVolumeChange(volume + 0.1);
        break;
      case 'ArrowDown':
        e.preventDefault();
        handleVolumeChange(volume - 0.1);
        break;
      case 'm':
        e.preventDefault();
        toggleMute();
        break;
    }
    resetHideTimer();
  }, [togglePlay, toggleFullscreen, seekTo, handleVolumeChange, volume, toggleMute, resetHideTimer]);

  const handleProgressChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const time = parseFloat(e.target.value);
    setCurrentTime(time);
    seekTo(time);
  };

  const VolumeIcon = isMuted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  return (
    <div
      ref={containerRef}
      className={`relative bg-black rounded-lg overflow-hidden group outline-none ${isFullscreen ? '' : 'aspect-video'}`}
      onMouseMove={resetHideTimer}
      onMouseLeave={() => { if (isPlaying) setShowControls(false); }}
      onKeyDown={handleKeyDown}
      tabIndex={0}
      aria-label={`Video player: ${title}`}
    >
      <video
        ref={videoRef}
        src={streamUrl}
        poster={posterUrl}
        className="w-full h-full object-contain"
        onClick={togglePlay}
        playsInline
      >
        {subtitles?.map((sub) => (
          <track
            key={sub.srcLang}
            kind="subtitles"
            label={sub.label}
            srcLang={sub.srcLang}
            src={sub.url}
          />
        ))}
      </video>

      {/* Play button overlay when paused */}
      {!isPlaying && (
        <button
          onClick={togglePlay}
          className="absolute inset-0 flex items-center justify-center bg-black/30"
        >
          <div className="w-16 h-16 rounded-full bg-white/90 flex items-center justify-center">
            <Play size={32} className="text-black ml-1" />
          </div>
        </button>
      )}

      {/* Controls overlay */}
      <div
        className={`absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/80 to-transparent pt-8 pb-3 px-4 transition-opacity duration-300 ${
          showControls || !isPlaying ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* Progress bar */}
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={currentTime}
          onChange={handleProgressChange}
          onMouseDown={() => setIsSeeking(true)}
          onMouseUp={() => setIsSeeking(false)}
          className="w-full h-1 mb-3 accent-accent cursor-pointer"
        />

        {/* Controls row */}
        <div className="flex items-center gap-2">
          <button onClick={togglePlay} className="p-1.5 text-white hover:text-accent transition-colors">
            {isPlaying ? <Pause size={20} /> : <Play size={20} className="ml-0.5" />}
          </button>

          <span className="text-xs text-white/80 tabular-nums">
            {formatTime(currentTime)} / {formatTime(duration)}
          </span>

          <div className="flex-1" />

          {subtitles && subtitles.length > 0 && (
            <button
              onClick={cycleSubtitles}
              className={`p-1.5 transition-colors ${activeSubtitleIdx >= 0 ? 'text-accent' : 'text-white/70 hover:text-white'}`}
              title={activeSubtitleIdx >= 0 ? `Subtitles: ${subtitles[activeSubtitleIdx].label}` : 'Subtitles off'}
            >
              <Subtitles size={20} />
            </button>
          )}

          {isPiPSupported && (
            <button
              onClick={togglePiP}
              className={`p-1.5 transition-colors ${isPiP ? 'text-accent' : 'text-white/70 hover:text-white'}`}
              title="Picture in Picture"
            >
              <PictureInPicture2 size={20} />
            </button>
          )}

          <button
            onClick={toggleFullscreen}
            className="p-1.5 text-white/70 hover:text-white transition-colors"
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
          >
            {isFullscreen ? <Minimize size={20} /> : <Maximize size={20} />}
          </button>

          <div className="flex items-center gap-1">
            <button onClick={toggleMute} className="p-1.5 text-white/70 hover:text-white transition-colors">
              <VolumeIcon size={20} />
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={isMuted ? 0 : volume}
              onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
              className="w-20 h-1 accent-accent cursor-pointer"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
