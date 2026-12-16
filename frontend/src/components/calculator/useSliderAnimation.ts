import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { setSlider, stepSlider, type GraphSlider, type GraphState } from '@forge/sdk';

const raf = (cb: FrameRequestCallback): number =>
  typeof globalThis.requestAnimationFrame === 'function' ? globalThis.requestAnimationFrame(cb) : (setTimeout(() => cb(performance.now()), 16) as unknown as number);
const caf = (id: number): void => {
  if (typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(id);
  else clearTimeout(id);
};

/**
 * Play sliders as time (round 2, item 23 step 5a): every playing slider sweeps min → max and
 * back at the chosen speed, one step per animation frame. Hiding the tab stops them all, and a
 * slider that goes away stops too. Play state is per visit; it is not saved with the graph.
 */
export function useSliderAnimation(sliders: readonly GraphSlider[] | undefined, setGraph: (update: (g: GraphState) => GraphState) => void) {
  const [playing, setPlaying] = useState<ReadonlySet<string>>(() => new Set());
  const [speed, setSpeed] = useState(1);
  const slidersRef = useRef(sliders);
  useEffect(() => {
    slidersRef.current = sliders;
  }, [sliders]);
  const dirs = useRef(new Map<string, 1 | -1>());

  // Only names that still have a slider play.
  const key = (sliders ?? []).map((s) => s.name).join(',');
  const live = useMemo(() => {
    const names = new Set(key === '' ? [] : key.split(','));
    return [...playing].filter((n) => names.has(n));
  }, [playing, key]);
  const liveKey = live.join(',');

  useEffect(() => {
    if (liveKey === '') return;
    const names = liveKey.split(',');
    let last: number | null = null;
    let id = 0;
    const tick = (now: number) => {
      const dt = last === null ? 0 : now - last;
      last = now;
      if (dt > 0) {
        const values: Record<string, number> = {};
        const current = slidersRef.current ?? [];
        for (const n of names) {
          const s = current.find((x) => x.name === n);
          if (!s) continue;
          const r = stepSlider(s, dirs.current.get(n) ?? 1, dt, speed);
          dirs.current.set(n, r.dir);
          values[n] = r.value;
        }
        slidersRef.current = current.map((s) => (s.name in values ? { ...s, value: values[s.name]! } : s));
        setGraph((g) => Object.entries(values).reduce((acc, [n, value]) => setSlider(acc, n, { value }), g));
      }
      id = raf(tick);
    };
    id = raf(tick);
    return () => caf(id);
  }, [liveKey, speed, setGraph]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVis = () => {
      if (document.hidden) setPlaying(new Set());
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  const toggle = useCallback((name: string) => {
    setPlaying((p) => {
      const next = new Set(p);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }, []);

  const isPlaying = useCallback((name: string) => live.includes(name), [live]);
  return { isPlaying, toggle, speed, setSpeed, anyPlaying: live.length > 0 };
}
