import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GraphState } from '@forge/sdk';
import { advancePlaying, subscribeBackground } from './sliderStep.ts';

/**
 * Play sliders on the phone, like the web's useSliderAnimation: one shared speed, play state per
 * visit (not saved). Everything stops when the app leaves the foreground, and a slider that goes
 * away stops too.
 */
export function useSliderPlay(graph: GraphState, onChange: (next: GraphState) => void) {
  const [playing, setPlaying] = useState<readonly string[]>([]);
  const [speed, setSpeed] = useState(1);
  const latest = useRef({ graph, onChange });
  useEffect(() => {
    latest.current = { graph, onChange };
  }, [graph, onChange]);
  const dirs = useRef(new Map<string, 1 | -1>());
  // Stops count at once, even for a frame already queued before the re-render.
  const halts = useRef(0);

  const key = (graph.sliders ?? []).map((s) => s.name).join(',');
  const live = useMemo(() => {
    const names = new Set(key === '' ? [] : key.split(','));
    return playing.filter((n) => names.has(n));
  }, [playing, key]);
  const liveKey = live.join(',');

  useEffect(() => {
    if (liveKey === '') return;
    const names = liveKey.split(',');
    const halt = halts.current;
    let last: number | null = null;
    let id = 0;
    const tick = (now: number) => {
      if (halts.current !== halt) return;
      const dt = last === null ? 0 : now - last;
      last = now;
      if (dt > 0) {
        const next = advancePlaying(latest.current.graph, names, dirs.current, dt, speed);
        if (next !== latest.current.graph) {
          latest.current = { ...latest.current, graph: next };
          latest.current.onChange(next);
        }
      }
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [liveKey, speed]);

  useEffect(() => {
    return subscribeBackground(() => {
      halts.current++;
      setPlaying([]);
    });
  }, []);

  const toggle = useCallback((name: string) => {
    halts.current++;
    setPlaying((p) => (p.includes(name) ? p.filter((n) => n !== name) : [...p, name]));
  }, []);
  const isPlaying = useCallback((name: string) => live.includes(name), [live]);
  return { isPlaying, toggle, speed, setSpeed, anyPlaying: live.length > 0 };
}
