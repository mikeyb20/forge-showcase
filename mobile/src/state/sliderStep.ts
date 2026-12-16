import { AppState } from 'react-native';
import { setSlider, stepSlider, type GraphState } from '@forge/sdk';

/**
 * One frame for the playing sliders (round 2, item 23 step 5a, phone): each named slider moves
 * by the SDK's stepSlider (the web's sweep and bounce) and its direction is kept in `dirs`.
 * Names without a slider are skipped. Pure, so it is tested without a device.
 */
export function advancePlaying(
  graph: GraphState,
  names: readonly string[],
  dirs: Map<string, 1 | -1>,
  dtMs: number,
  speed: number,
): GraphState {
  let next = graph;
  for (const n of names) {
    const s = (next.sliders ?? []).find((x) => x.name === n);
    if (!s) continue;
    const r = stepSlider(s, dirs.get(n) ?? 1, dtMs, speed);
    dirs.set(n, r.dir);
    if (r.value !== s.value) next = setSlider(next, n, { value: r.value });
  }
  return next;
}

/** Calls `stop` whenever the app leaves the foreground (AC-282); returns an unsubscribe. */
export function subscribeBackground(stop: () => void): () => void {
  const sub = AppState.addEventListener('change', (state) => {
    if (state !== 'active') stop();
  });
  return () => sub.remove();
}
