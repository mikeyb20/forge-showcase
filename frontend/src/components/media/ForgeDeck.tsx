import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Maximize2, Minus, Pause, Play, SkipBack, SkipForward, X } from 'lucide-react';
import { THEMES, darkenHex, formatTrackTime, trackTitle } from '@forge/sdk';
import { usePlayer } from '../../hooks/usePlayer.ts';
import { useTheme } from '../../context/ThemeContext.tsx';
import { ensureDeckGraph, type DeckGraph } from '../../deck/audioGraph.ts';
import { DeckRenderer, type DeckColors } from '../../deck/renderers.ts';
import {
  DECK_MODES,
  DECK_SKINS,
  EQ_BANDS,
  EQ_MAX_DB,
  EQ_MIN_DB,
  EQ_PRESETS,
  EQ_PRESET_NAMES,
  clampDb,
  cycle,
  matchPreset,
  type DeckSkin,
} from '../../deck/settings.ts';
import { useDeckSettings } from '../../deck/useDeckSettings.ts';
import { isTypingTarget } from '../../utils/keyboard.ts';

function skinLabel(skin: DeckSkin): string {
  return skin === 'auto' ? 'Match theme' : THEMES[skin].label;
}

function bandLabel(hz: number): string {
  return hz >= 1000 ? `${hz / 1000}k` : String(hz);
}

function formatLabel(filename: string): string {
  const ext = filename.match(/\.([a-z0-9]{2,5})$/i)?.[1];
  return ext ? ext.toUpperCase() : 'AUDIO';
}

function prefersReducedMotion(): boolean {
  return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

interface ForgeDeckProps {
  open: boolean;
  onClose: () => void;
}

/**
 * The Forge Deck: a compact, skinnable player panel with a live visualizer and
 * a 7-band EQ, floating above the player bar. It drives the same global player
 * (no second audio element) and taps its sound through `deck/audioGraph.ts`.
 */
export function ForgeDeck({ open, onClose }: ForgeDeckProps) {
  const { currentTrack, isPlaying, currentTime, duration, togglePlay, nextTrack, prevTrack, seekTo, audioRef } =
    usePlayer();
  const { palette } = useTheme();
  const [settings, update] = useDeckSettings();
  const [graph, setGraph] = useState<DeckGraph | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [drawer, setDrawer] = useState<'eq' | 'vis' | null>(null);

  const vizRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const miniRef = useRef<HTMLCanvasElement>(null);
  const renderer = useRef(new DeckRenderer());
  const miniRenderer = useRef(new DeckRenderer());

  // Pick up the audio graph when the deck opens. `useDeckToggle` already attached
  // it inside the open click / D key (the gesture an AudioContext needs), so this
  // normally just returns it; if not, the graph resumes on the next gesture.
  useEffect(() => {
    if (!open || graph) return;
    const g = ensureDeckGraph(audioRef.current, { eq: settings.eq, smoothing: settings.smoothing });
    setGraph(g);
    setUnavailable(!g);
    // settings are read once at attach time; later changes go through setEq/setSmoothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, graph, audioRef]);

  useEffect(() => {
    graph?.setEq(settings.eq);
  }, [graph, settings.eq]);
  useEffect(() => {
    graph?.setSmoothing(settings.smoothing);
  }, [graph, settings.smoothing]);

  const skinName = settings.skin === 'auto' ? palette : settings.skin;
  const skin = THEMES[skinName].dark;
  const colors = useMemo<DeckColors>(
    () => ({ a: skin.accent, b: skin.accentSecondary, lcd: darkenHex(skin.surfacePrimary, 0.35) }),
    [skin],
  );
  const style = {
    '--deck-panel': skin.surfaceSecondary,
    '--deck-panel2': skin.surfaceTertiary,
    '--deck-edge': skin.borderDefault,
    '--deck-text': skin.textPrimary,
    '--deck-text2': skin.textSecondary,
    '--deck-acc': skin.accent,
    '--deck-acc2': skin.accentSecondary,
    '--deck-on': skin.onAccent,
    '--deck-lcd': colors.lcd,
  } as CSSProperties;

  const nextMode = useCallback(() => {
    update({ mode: cycle(DECK_MODES, settings.mode) });
    renderer.current.reset();
  }, [settings.mode, update]);

  const fullscreen = useCallback(() => {
    const el = vizRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen?.();
    else void el.requestFullscreen?.().catch(() => {});
  }, []);

  // Deck-only keys while it's open. Space, arrows, S and R stay with the player.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
      switch (e.key.toLowerCase()) {
        case 'v':
          nextMode();
          break;
        case 'e':
          setDrawer((d) => (d === 'eq' ? null : 'eq'));
          break;
        case 'o':
          setDrawer((d) => (d === 'vis' ? null : 'vis'));
          break;
        case 'k':
          update({ skin: cycle(DECK_SKINS, settings.skin) });
          break;
        case 'f':
          fullscreen();
          break;
        case 'escape':
          if (!document.fullscreenElement) onClose();
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, nextMode, update, settings.skin, fullscreen, onClose]);

  // Latest settings and colours for the draw loop. Read through a ref so a slider
  // drag doesn't tear down and restart the loop on every tick.
  const drawInputs = useRef({ settings, colors });
  drawInputs.current = { settings, colors };
  // Restarts an idle (settled) loop so a change made while paused still shows.
  const wakeLoop = useRef<(() => void) | null>(null);

  // Draw loop. Runs while playing; when paused it lets peaks and embers settle,
  // then stops so an idle deck costs nothing.
  useEffect(() => {
    if (!open) return;
    const freq = graph ? new Uint8Array(graph.analyser.frequencyBinCount) : null;
    const wave = graph ? new Uint8Array(graph.analyser.fftSize) : null;
    const reducedMotion = prefersReducedMotion();
    let raf = 0;
    let idleFrames = 0;
    const frame = () => {
      raf = 0;
      const { settings: s, colors: c } = drawInputs.current;
      if (graph && freq && wave) {
        graph.analyser.getByteFrequencyData(freq);
        graph.analyser.getByteTimeDomainData(wave);
      }
      const input = {
        freq,
        wave,
        sampleRate: graph?.sampleRate ?? 44100,
        sensitivity: s.sensitivity,
        barCount: s.barCount,
        peakFall: s.peakFall,
        reducedMotion,
      };
      if (s.shade) {
        if (miniRef.current) miniRenderer.current.draw(miniRef.current, 'bars', input, c, true);
      } else if (canvasRef.current) {
        renderer.current.draw(canvasRef.current, s.mode, input, c);
      }
      idleFrames = isPlaying ? 0 : idleFrames + 1;
      // ~2 s for the analyser's smoothing and the falling peaks to reach zero.
      if (isPlaying || idleFrames < 120 || renderer.current.settling) raf = requestAnimationFrame(frame);
    };
    wakeLoop.current = () => {
      idleFrames = 0;
      if (raf === 0) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      wakeLoop.current = null;
      cancelAnimationFrame(raf);
    };
  }, [open, graph, isPlaying]);

  useEffect(() => {
    wakeLoop.current?.();
  }, [settings, colors]);

  if (!open || !currentTrack) return null;

  const title = trackTitle({ title: currentTrack.title, filename: currentTrack.filename });
  const line = currentTrack.artist ? `${currentTrack.artist} · ${title}` : title;
  const preset = matchPreset(settings.eq);
  const seekMax = duration > 0 ? duration : 0;

  const btn =
    'grid place-items-center rounded-lg border border-[var(--deck-edge)] bg-[var(--deck-panel2)] text-[var(--deck-text)] hover:border-[var(--deck-text2)] active:translate-y-px transition-colors';
  const headBtn =
    'rounded border border-[var(--deck-edge)] px-1.5 py-0.5 text-[var(--deck-text2)] hover:text-[var(--deck-text)] hover:border-[var(--deck-text2)] aria-pressed:text-[var(--deck-acc)]';
  const chip = (on: boolean) =>
    `rounded-md border px-2 py-1 text-[10px] font-mono ${
      on
        ? 'bg-[var(--deck-acc)] text-[var(--deck-on)] border-transparent'
        : 'border-[var(--deck-edge)] text-[var(--deck-text2)] hover:text-[var(--deck-text)]'
    }`;

  return (
    <section
      aria-label="Forge Deck"
      style={style}
      className="fixed right-4 bottom-[calc(var(--spacing-player-height)+0.5rem)] z-40 w-[min(560px,calc(100vw-2rem))] select-none overflow-hidden rounded-2xl border border-[var(--deck-edge)] bg-linear-to-b from-[var(--deck-panel2)] to-[var(--deck-panel)] text-[var(--deck-text)] shadow-2xl"
    >
      {/* Title strip */}
      <div className="flex items-center gap-2 border-b border-[var(--deck-edge)] px-3 py-2 font-mono text-[10px] font-bold tracking-[0.14em] text-[var(--deck-text2)]">
        <span className="h-2 w-2 rounded-full bg-[var(--deck-acc)] shadow-[0_0_8px_var(--deck-acc)]" aria-hidden="true" />
        FORGE DECK
        <span className="flex-1" />
        <button type="button" className={headBtn} aria-pressed={drawer === 'eq'} onClick={() => setDrawer(drawer === 'eq' ? null : 'eq')} title="Equalizer (E)">
          EQ
        </button>
        <button type="button" className={headBtn} aria-pressed={drawer === 'vis'} onClick={() => setDrawer(drawer === 'vis' ? null : 'vis')} title="Visualizer options (O)">
          VIS
        </button>
        <button type="button" className={headBtn} aria-pressed={settings.shade} onClick={() => update({ shade: !settings.shade })} title="Collapse" aria-label="Collapse deck">
          <Minus size={12} />
        </button>
        <button type="button" className={headBtn} onClick={onClose} title="Close (D)" aria-label="Close deck">
          <X size={12} />
        </button>
      </div>

      {!settings.shade && (
        <>
          <div className="grid grid-cols-[150px_1fr] gap-2.5 p-3 max-sm:grid-cols-1">
            {/* Screen */}
            <div className="flex flex-col justify-between gap-2 rounded-xl border border-[var(--deck-edge)] bg-[var(--deck-lcd)] p-2.5 font-mono shadow-[inset_0_2px_8px_#0008]">
              <div className="text-3xl font-bold text-[var(--deck-acc)] tabular-nums [text-shadow:0_0_12px_color-mix(in_srgb,var(--deck-acc)_50%,transparent)]">
                {formatTrackTime(currentTime)}
              </div>
              <div className="deck-marquee overflow-hidden whitespace-nowrap text-[11px]" title={line}>
                <span>{line}</span>
              </div>
              <div className="flex gap-2 text-[10px] text-[var(--deck-text2)]">
                <b className="font-medium text-[var(--deck-acc2)]">{formatLabel(currentTrack.filename)}</b>
                {graph && (
                  <span>
                    <b className="font-medium text-[var(--deck-acc2)]">{(graph.sampleRate / 1000).toFixed(1)}</b>kHz
                  </span>
                )}
                <span>{formatTrackTime(duration)}</span>
              </div>
            </div>

            {/* Visualizer */}
            <div
              ref={vizRef}
              className="relative h-28 cursor-pointer overflow-hidden rounded-xl border border-[var(--deck-edge)] bg-[var(--deck-lcd)] shadow-[inset_0_2px_8px_#0008] [&:fullscreen]:h-full [&:fullscreen]:rounded-none"
              onClick={nextMode}
              role="button"
              tabIndex={0}
              aria-label={`Visualizer: ${settings.mode}. Click for the next mode.`}
              onKeyDown={(e) => {
                if (e.key === 'Enter') nextMode();
              }}
            >
              <canvas ref={canvasRef} className="block h-full w-full" />
              <span className="pointer-events-none absolute right-2 top-1.5 font-mono text-[10px] text-[var(--deck-text2)]">
                {settings.mode.toUpperCase()}
              </span>
              {unavailable && (
                <span className="pointer-events-none absolute inset-x-2 bottom-1.5 font-mono text-[10px] text-[var(--deck-text2)]">
                  Visualizer and EQ aren&apos;t available in this browser.
                </span>
              )}
            </div>
          </div>

          <div className="px-3">
            <input
              type="range"
              min={0}
              max={seekMax}
              step={0.1}
              value={Math.min(currentTime, seekMax)}
              onChange={(e) => seekTo(parseFloat(e.target.value))}
              disabled={seekMax === 0}
              aria-label="Seek"
              className="h-1 w-full cursor-pointer accent-[var(--deck-acc)]"
            />
          </div>
        </>
      )}

      {/* Transport */}
      <div className={`flex items-center gap-2 ${settings.shade ? 'px-2.5 py-1.5' : 'px-3 pb-3 pt-2.5'}`}>
        <button type="button" className={`${btn} ${settings.shade ? 'h-7 w-7' : 'h-9 w-9'}`} onClick={prevTrack} aria-label="Previous track">
          <SkipBack size={16} />
        </button>
        <button
          type="button"
          onClick={togglePlay}
          aria-label={isPlaying ? 'Pause' : 'Play'}
          className={`grid place-items-center rounded-full bg-[var(--deck-acc)] text-[var(--deck-on)] shadow-[0_0_18px_color-mix(in_srgb,var(--deck-acc)_40%,transparent)] ${
            settings.shade ? 'h-8 w-8' : 'h-11 w-11'
          }`}
        >
          {isPlaying ? <Pause size={settings.shade ? 16 : 20} /> : <Play size={settings.shade ? 16 : 20} className="ml-0.5" />}
        </button>
        <button type="button" className={`${btn} ${settings.shade ? 'h-7 w-7' : 'h-9 w-9'}`} onClick={nextTrack} aria-label="Next track">
          <SkipForward size={16} />
        </button>
        {settings.shade ? (
          <div className="h-7 flex-1 overflow-hidden rounded-md border border-[var(--deck-edge)] bg-[var(--deck-lcd)]">
            <canvas ref={miniRef} className="block h-full w-full" />
          </div>
        ) : (
          <>
            <span className="min-w-0 flex-1 truncate pl-1 text-xs text-[var(--deck-text2)]">{currentTrack.album ?? ''}</span>
            <button type="button" className={`${btn} h-9 w-9`} onClick={fullscreen} aria-label="Full-screen visualizer" title="Full screen (F)">
              <Maximize2 size={15} />
            </button>
          </>
        )}
      </div>

      {/* EQ drawer */}
      {drawer === 'eq' && !settings.shade && (
        <div className="border-t border-[var(--deck-edge)] p-3">
          <div className="flex h-32 items-end justify-between gap-1.5">
            {EQ_BANDS.map((hz, i) => (
              <label key={hz} className="flex flex-1 flex-col items-center gap-1.5 font-mono text-[9px] text-[var(--deck-text2)]">
                <span className="tabular-nums">{settings.eq[i]! > 0 ? `+${settings.eq[i]}` : settings.eq[i]}</span>
                <input
                  type="range"
                  min={EQ_MIN_DB}
                  max={EQ_MAX_DB}
                  step={1}
                  value={settings.eq[i]}
                  onChange={(e) => {
                    const eq = [...settings.eq];
                    eq[i] = clampDb(parseFloat(e.target.value));
                    update({ eq });
                  }}
                  aria-label={`${bandLabel(hz)} Hz, decibels`}
                  className="h-24 w-5 cursor-pointer accent-[var(--deck-acc)] [direction:rtl] [writing-mode:vertical-lr]"
                />
                <span>{bandLabel(hz)}</span>
              </label>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="EQ presets">
            {EQ_PRESET_NAMES.map((name) => (
              <button key={name} type="button" className={chip(preset === name)} aria-pressed={preset === name} onClick={() => update({ eq: [...EQ_PRESETS[name]] })}>
                {name.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Visualizer options drawer */}
      {drawer === 'vis' && !settings.shade && (
        <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 border-t border-[var(--deck-edge)] p-3 font-mono text-[11px] text-[var(--deck-text2)]">
          <div className="col-span-2 flex flex-wrap gap-1.5" role="group" aria-label="Visualizer mode">
            {DECK_MODES.map((m) => (
              <button
                key={m}
                type="button"
                className={chip(settings.mode === m)}
                aria-pressed={settings.mode === m}
                onClick={() => {
                  update({ mode: m });
                  renderer.current.reset();
                }}
              >
                {m.toUpperCase()}
              </button>
            ))}
          </div>
          <Slider label="Sensitivity" min={0.5} max={2.5} step={0.05} value={settings.sensitivity} onChange={(v) => update({ sensitivity: v })} />
          <Slider label="Smoothing" min={0} max={0.95} step={0.01} value={settings.smoothing} onChange={(v) => update({ smoothing: v })} />
          <Slider label="Bars" min={12} max={96} step={4} value={settings.barCount} onChange={(v) => update({ barCount: v })} />
          <Slider label="Peak fall" min={0.2} max={3} step={0.1} value={settings.peakFall} onChange={(v) => update({ peakFall: v })} />
          <div className="col-span-2 flex flex-wrap gap-1.5" role="group" aria-label="Deck skin">
            {DECK_SKINS.map((s) => (
              <button key={s} type="button" className={chip(settings.skin === s)} aria-pressed={settings.skin === s} onClick={() => update({ skin: s })}>
                {skinLabel(s).toUpperCase()}
              </button>
            ))}
          </div>
          <p className="col-span-2 text-[10px]">D deck · V mode · E EQ · O options · K skin · F full screen</p>
        </div>
      )}
    </section>
  );
}

function Slider(props: { label: string; min: number; max: number; step: number; value: number; onChange: (v: number) => void }) {
  return (
    <label className="flex flex-col gap-1">
      {props.label}
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onChange={(e) => props.onChange(parseFloat(e.target.value))}
        className="cursor-pointer accent-[var(--deck-acc)]"
      />
    </label>
  );
}
