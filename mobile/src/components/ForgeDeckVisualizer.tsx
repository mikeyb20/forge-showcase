import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated';
import { mixHex, visualFrameAt } from '@forge/sdk';
import type { VisualTrackStatus } from '../hooks/useVisualTrack.ts';
import type { VisualTrack } from '@forge/sdk';
import {
  DECK_BAR_COUNT,
  barGradient,
  createDeckFrameLoop,
  deckFrameIntervalMs,
  extrapolatePosition,
  idleShimmer,
  isSettled,
  packDeckFrame,
  stepLevels,
  stepPeaks,
  syncAnchor,
  upsampleBands,
  type DeckMode,
  type PositionAnchor,
} from '../state/deckVisualizer.ts';

export interface DeckColors {
  /** Primary accent. */
  a: string;
  /** Secondary accent (gradient end, peak caps). */
  b: string;
  /** Muted text on the LCD. */
  dim: string;
}

export interface ForgeDeckVisualizerProps {
  mode: DeckMode;
  onToggleMode: () => void;
  status: VisualTrackStatus;
  track: VisualTrack | null;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  /** False while the screen is blurred or the app is backgrounded: the loop winds down. */
  active: boolean;
  colors: DeckColors;
  height: number;
}

const N = DECK_BAR_COUNT;
const MIN_SCALE = 0.02;
const now = (): number => globalThis.performance?.now?.() ?? Date.now();
const zeros = (): number[] => new Array<number>(N * 2).fill(0);

/**
 * Forge Deck visualizer for NowPlaying, drawn from the server's precomputed
 * spectrum (no microphone). One JS timer loop at ~30 fps (~12 fps with reduced
 * motion; see `createDeckFrameLoop`) samples the visual track at the
 * extrapolated playback position and writes bar levels and peaks into one
 * Reanimated shared value; each bar's transform is then applied on the UI
 * thread, so React never re-renders per frame. The loop only runs while
 * playing + focused, and after a pause it keeps going just long enough for the
 * bars to fall to zero.
 */
export function ForgeDeckVisualizer(p: ForgeDeckVisualizerProps) {
  const reducedMotion = useReducedMotion();
  // Levels at [0, N), peak caps at [N, 2N): see packDeckFrame.
  const frame = useSharedValue<number[]>(zeros());
  const [size, setSize] = useState({ w: 0, h: p.height });

  // Latest inputs for the frame loop, read through refs so the loop never restarts.
  const anchorRef = useRef<PositionAnchor | null>(null);
  anchorRef.current = syncAnchor(anchorRef.current, p.currentTime, p.isPlaying, now());
  const live = useRef({ track: p.track, status: p.status, duration: p.duration, reducedMotion });
  live.current = { track: p.track, status: p.status, duration: p.duration, reducedMotion };

  const animate =
    p.active &&
    p.isPlaying &&
    (p.status === 'ready' || (p.status === 'loading' && !reducedMotion));
  const animateRef = useRef(animate);
  animateRef.current = animate;

  const bufs = useRef({
    bands: new Float32Array(16),
    target: new Float32Array(N),
    lvl: new Float32Array(N),
    peak: new Float32Array(N),
  });

  // One loop for the component's lifetime. A tick returns false once paused and
  // settled, which stops the timer until `animate` turns true again.
  const loopRef = useRef<ReturnType<typeof createDeckFrameLoop> | null>(null);
  if (!loopRef.current) {
    loopRef.current = createDeckFrameLoop({
      interval: () => deckFrameIntervalMs(live.current.reducedMotion),
      tick: (t, dt) => {
        const { track, status, duration, reducedMotion: rm } = live.current;
        const b = bufs.current;
        const on = animateRef.current;
        if (on && status === 'ready' && track) {
          if (b.bands.length !== track.bands) b.bands = new Float32Array(track.bands);
          const pos = extrapolatePosition(anchorRef.current!, t, duration);
          visualFrameAt(track, pos, b.bands);
          upsampleBands(b.bands, N, b.target);
        } else if (on) {
          idleShimmer(N, t / 1000, b.target);
        } else {
          b.target.fill(0);
        }
        stepLevels(b.lvl, b.target, dt);
        if (rm) b.peak.fill(0);
        else stepPeaks(b.peak, b.lvl, dt);
        frame.value = packDeckFrame(b.lvl, b.peak);
        return on || !isSettled(b.lvl, b.peak);
      },
    });
  }

  useEffect(() => {
    const l = loopRef.current!;
    return () => l.stop();
  }, []);

  useEffect(() => {
    // No stop when `animate` turns false: the loop lets the bars fall, then stops itself.
    if (animate) loopRef.current!.start();
  }, [animate]);

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width !== size.w || height !== size.h) setSize({ w: width, h: height });
  };

  const unavailable = p.status === 'unavailable';
  return (
    <Pressable
      onPress={p.onToggleMode}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={[styles.box, { height: p.height }]}
      onLayout={onLayout}
    >
      {unavailable ? (
        <UnavailableLine colors={p.colors} />
      ) : p.mode === 'ring' ? (
        <Ring frame={frame} colors={p.colors} w={size.w} h={size.h} reducedMotion={reducedMotion} />
      ) : (
        <Bars
          frame={frame}
          colors={p.colors}
          h={size.h}
          showCaps={!reducedMotion}
        />
      )}
    </Pressable>
  );
}

// --- Bars ------------------------------------------------------------------------------

interface BarsProps {
  frame: SharedValue<number[]>;
  colors: DeckColors;
  h: number;
  showCaps: boolean;
}

const Bars = memo(function Bars({ frame, colors, h, showCaps }: BarsProps) {
  const fills = useMemo(() => barGradient(colors.a, colors.b, N), [colors.a, colors.b]);
  const barH = Math.max(0, h - 4); // leave room for a cap at full height
  return (
    <View style={styles.barsRow}>
      {fills.map((fill, i) => (
        <Bar
          key={i}
          index={i}
          frame={frame}
          fill={fill}
          cap={colors.b}
          h={barH}
          showCap={showCaps}
        />
      ))}
    </View>
  );
});

interface BarProps {
  index: number;
  frame: SharedValue<number[]>;
  fill: string;
  cap: string;
  h: number;
  showCap: boolean;
}

function Bar({ index, frame, fill, cap, h, showCap }: BarProps) {
  // Scale a full-height bar about its bottom edge: shift down by half the lost height.
  const barStyle = useAnimatedStyle(() => {
    const v = Math.max(MIN_SCALE, frame.value[index] ?? 0);
    return { transform: [{ translateY: (h * (1 - v)) / 2 }, { scaleY: v }] };
  });
  const capStyle = useAnimatedStyle(() => {
    const v = frame.value[N + index] ?? 0;
    return { opacity: v > 0.01 ? 1 : 0, transform: [{ translateY: -v * h }] };
  });
  return (
    <View style={styles.barSlot}>
      <Animated.View style={[styles.bar, { height: h, backgroundColor: fill }, barStyle]} />
      {showCap ? (
        <Animated.View style={[styles.cap, { backgroundColor: cap }, capStyle]} />
      ) : null}
    </View>
  );
}

// --- Ring ------------------------------------------------------------------------------

interface RingProps {
  frame: SharedValue<number[]>;
  colors: DeckColors;
  w: number;
  h: number;
  reducedMotion: boolean;
}

const Ring = memo(function Ring({ frame, colors, w, h, reducedMotion }: RingProps) {
  const S = Math.max(0, Math.min(w, h));
  const R = S * 0.2;
  const L = S * 0.28;
  // Symmetric sweep a → b → a so there's no colour seam at 12 o'clock.
  const fills = useMemo(
    () =>
      Array.from({ length: N }, (_, i) =>
        mixHex(colors.a, colors.b, 1 - Math.abs((2 * i) / N - 1)),
      ),
    [colors.a, colors.b],
  );
  const coreStyle = useAnimatedStyle(() => {
    // The pulse follows the bass: mean of the four lowest bars (inlined: worklet).
    const lv = frame.value;
    const bass = ((lv[0] ?? 0) + (lv[1] ?? 0) + (lv[2] ?? 0) + (lv[3] ?? 0)) / 4;
    const k = reducedMotion ? 0.15 : 0.5;
    return { transform: [{ scale: 0.8 + bass * k }] };
  });
  if (S <= 0) return null;
  return (
    <View style={[styles.ringBox, { width: S, height: S }]}>
      <Animated.View
        style={[
          styles.core,
          {
            width: R * 2,
            height: R * 2,
            borderRadius: R,
            left: S / 2 - R,
            top: S / 2 - R,
            backgroundColor: `${colors.a}26`,
            borderColor: `${colors.b}66`,
          },
          coreStyle,
        ]}
      />
      {fills.map((fill, i) => (
        <Spoke key={i} index={i} frame={frame} fill={fill} S={S} R={R} L={L} />
      ))}
    </View>
  );
});

interface SpokeProps {
  index: number;
  frame: SharedValue<number[]>;
  fill: string;
  S: number;
  R: number;
  L: number;
}

function Spoke({ index, frame, fill, S, R, L }: SpokeProps) {
  // Mirror the 32 bars around the circle: low notes at the top, highs at the bottom.
  const band = index < N / 2 ? index * 2 : (N - 1 - index) * 2 + 1;
  const spokeStyle = useAnimatedStyle(() => {
    const v = Math.max(0.08, frame.value[band] ?? 0);
    return { transform: [{ translateY: (L * (1 - v)) / 2 }, { scaleY: v }] };
  });
  const angle = `${(index / N) * 360}deg`;
  return (
    <View style={[StyleSheet.absoluteFill, { transform: [{ rotate: angle }] }]} pointerEvents="none">
      <Animated.View
        style={[
          styles.spoke,
          { left: S / 2 - 1.5, top: S / 2 - R - L, height: L, backgroundColor: fill },
          spokeStyle,
        ]}
      />
    </View>
  );
}

// --- Unavailable -----------------------------------------------------------------------

function UnavailableLine({ colors }: { colors: DeckColors }) {
  return (
    <View style={styles.unavailable}>
      <View style={[styles.flatLine, { backgroundColor: colors.a }]} />
      <Text style={[styles.caption, { color: colors.dim }]}>Visualizer unavailable</Text>
    </View>
  );
}

const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

const styles = StyleSheet.create({
  box: { width: '100%', overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  barsRow: {
    ...StyleSheet.absoluteFillObject,
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 2,
  },
  barSlot: { flex: 1, height: '100%', marginHorizontal: 1.5, justifyContent: 'flex-end' },
  bar: { width: '100%', borderTopLeftRadius: 2, borderTopRightRadius: 2 },
  cap: { position: 'absolute', left: 0, right: 0, bottom: 2, height: 2, borderRadius: 1 },
  ringBox: { position: 'relative' },
  core: { position: 'absolute', borderWidth: 1 },
  spoke: { position: 'absolute', width: 3, borderRadius: 1.5 },
  unavailable: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  flatLine: { alignSelf: 'stretch', height: 1, opacity: 0.45, marginHorizontal: 4 },
  caption: { fontFamily: MONO, fontSize: 10, letterSpacing: 1, marginTop: 8 },
});
