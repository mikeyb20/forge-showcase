import { EQ_BANDS, clampDb } from './settings.ts';
import { logger } from '../utils/logger.ts';

/**
 * Web Audio graph for the Forge Deck, tapped onto the player's one HTMLAudioElement:
 *
 *   <audio> → MediaElementSource → 7 × BiquadFilter (EQ) → AnalyserNode → speakers
 *
 * Kept outside `WebPlayerAdapter` on purpose: the adapter still owns the element,
 * its events and crossfades; this module only listens. The graph is created lazily
 * because of two Web Audio rules:
 *  - `createMediaElementSource` can be called once per element, and from then on
 *    the element is only heard through the context. So the graph lives as long as
 *    the element.
 *  - A context made or resumed outside a user gesture stays suspended (autoplay
 *    policy; WebKit is strict about it), which silences playback. So the graph
 *    is only created from gesture handlers (deck toggle click / D key, or the
 *    first pointerdown/keydown when a saved EQ needs it, see `useDeckToggle`),
 *    never from the media `play` event, and whenever the context is not running
 *    a one-time pointerdown/keydown listener resumes it on the next gesture.
 *
 * Known gap: during a crossfade the outgoing track plays from a second Audio
 * element the adapter creates, so the visualizer and EQ see only the incoming track.
 */
export interface DeckGraph {
  readonly analyser: AnalyserNode;
  readonly sampleRate: number;
  setBand(index: number, db: number): void;
  setEq(gains: readonly number[]): void;
  setSmoothing(value: number): void;
}

type AudioContextCtor = new () => AudioContext;

const graphs = new WeakMap<HTMLMediaElement, DeckGraph>();

function defaultCtor(): AudioContextCtor | null {
  const w = globalThis as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/**
 * Audio from another origin without CORS headers comes out of a
 * MediaElementSource as silence, which would mute the player outright.
 * Forge streams are same-origin on the web build, but refuse anything else.
 */
export function isSameOriginSource(audio: HTMLMediaElement, origin = globalThis.location?.origin): boolean {
  const src = audio.currentSrc || audio.src;
  if (!src) return true; // nothing loaded yet: the next load comes from the same player
  try {
    const url = new URL(src, origin);
    return url.protocol === 'blob:' || url.protocol === 'data:' || url.origin === origin;
  } catch {
    return false;
  }
}

// pointerdown/keydown come first in a gesture; iOS Safari only counts the end of
// a touch (touchend/pointerup) as activation, so those are listened for too.
const GESTURE_EVENTS = ['pointerdown', 'pointerup', 'touchend', 'keydown'] as const;

/**
 * Resume `ctx` now (we may be inside a gesture) and, while it isn't running, on
 * the next user gesture anywhere in the page. The listener removes itself as
 * soon as the context reports `running`, and is re-armed whenever the context
 * drops out of `running` later (another tab took the audio device, an iOS
 * interruption).
 */
function armGestureResume(ctx: AudioContext, doc: Document | undefined = globalThis.document): void {
  let armed = false;
  const resume = () => {
    if (ctx.state === 'running' || ctx.state === 'closed') return;
    ctx.resume().catch((e) => logger.warn('media', 'Deck: resume failed', e));
  };
  const onGesture = () => {
    if (ctx.state === 'running') disarm();
    else resume();
  };
  const disarm = () => {
    if (!armed || !doc) return;
    armed = false;
    for (const t of GESTURE_EVENTS) doc.removeEventListener(t, onGesture, true);
  };
  const arm = () => {
    if (armed || !doc || ctx.state === 'running' || ctx.state === 'closed') return;
    armed = true;
    for (const t of GESTURE_EVENTS) doc.addEventListener(t, onGesture, true);
  };
  resume();
  arm();
  ctx.addEventListener?.('statechange', () => {
    if (ctx.state === 'running' || ctx.state === 'closed') disarm();
    else arm();
  });
}

/**
 * Attach the deck graph to `audio` (once) and return it. Returns null when the
 * browser has no Web Audio or the source is cross-origin, in which case playback
 * carries on untouched and the deck shows its "unavailable" state.
 */
export function ensureDeckGraph(
  audio: HTMLMediaElement | null,
  init: { eq: readonly number[]; smoothing: number },
  Ctor: AudioContextCtor | null = defaultCtor(),
): DeckGraph | null {
  if (!audio) return null;
  const existing = graphs.get(audio);
  if (existing) return existing;
  if (!Ctor || !isSameOriginSource(audio)) return null;

  let ctx: AudioContext;
  try {
    ctx = new Ctor();
  } catch (e) {
    logger.warn('media', 'Deck: AudioContext unavailable', e);
    return null;
  }

  try {
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = init.smoothing;

    const filters = EQ_BANDS.map((hz, i) => {
      const f = ctx.createBiquadFilter();
      f.type = i === 0 ? 'lowshelf' : i === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking';
      f.frequency.value = hz;
      f.Q.value = 1;
      f.gain.value = clampDb(init.eq[i] ?? 0);
      return f;
    });
    for (let i = 0; i < filters.length - 1; i++) filters[i]!.connect(filters[i + 1]!);
    filters[filters.length - 1]!.connect(analyser);
    analyser.connect(ctx.destination);

    const source = ctx.createMediaElementSource(audio);
    source.connect(filters[0]!);

    armGestureResume(ctx);

    const graph: DeckGraph = {
      analyser,
      sampleRate: ctx.sampleRate,
      setBand(index, db) {
        const f = filters[index];
        if (f) f.gain.value = clampDb(db);
      },
      setEq(gains) {
        filters.forEach((f, i) => {
          f.gain.value = clampDb(gains[i] ?? 0);
        });
      },
      setSmoothing(value) {
        analyser.smoothingTimeConstant = Math.min(0.95, Math.max(0, value));
      },
    };
    graphs.set(audio, graph);
    return graph;
  } catch (e) {
    // createMediaElementSource throws if something else already tapped the element.
    logger.warn('media', 'Deck: could not attach audio graph', e);
    ctx.close().catch(() => {});
    return null;
  }
}
