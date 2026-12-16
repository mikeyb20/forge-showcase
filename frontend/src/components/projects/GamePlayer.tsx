import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { Maximize, Play, RotateCw } from 'lucide-react';
import { GAME_READY_MESSAGE, GAME_READY_TIMEOUT_MS, parseGameSavesMessage, type GameSavesMessage } from '@forge/sdk';

interface GamePlayerProps {
  /** The build's start page (a one-use ticket link); null shows the start cover instead. */
  src: string | null;
  /** Origin the frame's messages come from: the games origin, or null for this page's own. */
  frameOrigin?: string | null;
  /** The start page looked after the saves (backed up, put back, or failed). */
  onSaves?: (saves: GameSavesMessage) => void;
  title: string;
  /** Line under the title bar's name, e.g. "Build abc1234, 13 Dec 2026, 41 MB". */
  versionLine?: string | null;
  /** Shown over the frame until the player clicks; needed for sound and keyboard focus. */
  onStart: () => void;
  /** Busy text on the cover while the page gets ready (pass, saves). */
  starting?: boolean;
  /** Bumped to load the same build again. */
  reloadKey?: number;
  onReload: () => void;
  /** The game posted its ready message. */
  onReady: () => void;
  /** No ready message within {@link GAME_READY_TIMEOUT_MS}. */
  onStalled: () => void;
  /** Text over the frame (loading, stalled); null hides it. */
  overlay?: ReactNode;
}

/**
 * A game build in an iframe inside the Forge frame (fix item 80), grown from LiveDemo. The
 * frame opens the build's start page, on the games origin when the server has one (audit
 * S-03): game code then never runs on Forge's own origin, and keeps its saves in the games
 * origin's IndexedDB. The frame is removed when the page goes, which stops the game.
 */
export function GamePlayer({
  src,
  frameOrigin = null,
  onSaves,
  title,
  versionLine,
  onStart,
  starting,
  reloadKey = 0,
  onReload,
  onReady,
  onStalled,
  overlay,
}: GamePlayerProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);

  // Listen for the ready message from this frame only, and give up after the timeout.
  useEffect(() => {
    if (!src) return undefined;
    let ready = false;
    const onMessage = (ev: MessageEvent) => {
      if (ev.source !== frameRef.current?.contentWindow) return;
      if (ev.origin !== (frameOrigin ?? window.location.origin)) return;
      const saves = parseGameSavesMessage(ev.data);
      if (saves) {
        onSaves?.(saves);
        return;
      }
      const d = ev.data as { type?: unknown; event?: unknown } | null;
      if (d && d.type === GAME_READY_MESSAGE.type && d.event === GAME_READY_MESSAGE.event && !ready) {
        ready = true;
        onReady();
      }
    };
    window.addEventListener('message', onMessage);
    const t = window.setTimeout(() => {
      if (!ready) onStalled();
    }, GAME_READY_TIMEOUT_MS);
    return () => {
      window.removeEventListener('message', onMessage);
      window.clearTimeout(t);
    };
  }, [src, frameOrigin, reloadKey, onReady, onStalled, onSaves]);

  const fullscreen = useCallback(() => {
    void wrapRef.current?.requestFullscreen?.().catch(() => undefined);
    frameRef.current?.focus();
  }, []);

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-surface-tertiary border-b border-border-default rounded-t-lg">
        <div className="min-w-0">
          <div className="text-sm font-medium text-text-primary truncate">{title}</div>
          {versionLine && (
            <div className="text-xs text-text-muted truncate" data-testid="game-version">{versionLine}</div>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onReload}
            disabled={!src}
            className="p-1.5 rounded text-text-muted hover:text-text-primary disabled:opacity-40 transition-colors"
            title="Reload the game"
            aria-label="Reload the game"
          >
            <RotateCw size={16} />
          </button>
          <button
            type="button"
            onClick={fullscreen}
            disabled={!src}
            className="p-1.5 rounded text-text-muted hover:text-text-primary disabled:opacity-40 transition-colors"
            title="Full screen"
            aria-label="Full screen"
          >
            <Maximize size={16} />
          </button>
        </div>
      </div>

      <div
        ref={wrapRef}
        className="relative flex-1 min-h-[360px] border border-border-default border-t-0 rounded-b-lg overflow-hidden bg-black"
      >
        {src ? (
          <iframe
            key={`${src}#${reloadKey}`}
            ref={frameRef}
            src={src}
            title={title}
            // A build from Forge (its games origin when set): it needs scripts, its origin
            // (saves in IndexedDB) and pointer lock. No forms, popups or top-level navigation.
            sandbox="allow-scripts allow-same-origin allow-pointer-lock"
            allow="fullscreen; autoplay; gamepad"
            className="absolute inset-0 w-full h-full border-0"
            onLoad={() => frameRef.current?.focus()}
            data-testid="game-frame"
          />
        ) : (
          <button
            type="button"
            onClick={onStart}
            disabled={starting}
            className="absolute inset-0 w-full h-full flex flex-col items-center justify-center gap-3 text-white bg-black/80 hover:bg-black/70 transition-colors disabled:cursor-wait"
            data-testid="game-start"
          >
            <span className="w-14 h-14 rounded-full bg-accent text-on-accent flex items-center justify-center">
              <Play size={28} />
            </span>
            <span className="text-sm">{starting ? 'Getting the game ready…' : 'Click to start'}</span>
          </button>
        )}
        {src && overlay && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/70 text-white text-sm p-4 text-center pointer-events-none">
            <div className="pointer-events-auto">{overlay}</div>
          </div>
        )}
      </div>
    </div>
  );
}
