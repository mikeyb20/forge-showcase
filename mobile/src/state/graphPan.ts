/**
 * One-finger graph drag (fix list 74). Re-sampling every curve on each finger move made the
 * drag lag behind the finger, so the graph slides the drawing under the finger at once (an
 * SVG shift) and only re-samples for the new window every PAN_COMMIT_MS and when the finger
 * lifts.
 */
export const PAN_COMMIT_MS = 120;

export interface PanTracker {
  /** The finger's travel (from touch-down) when the window was last re-sampled. */
  committed: { x: number; y: number };
  /** When that happened (ms). */
  at: number;
}

export function startPan(now: number): PanTracker {
  return { committed: { x: 0, y: 0 }, at: now };
}

/**
 * One finger move. `commit` says to move the window to the full travel now; otherwise the
 * drawing is shown shifted by `shift` pixels from the last committed window.
 */
export function panStep(
  tracker: PanTracker,
  tx: number,
  ty: number,
  now: number,
  every = PAN_COMMIT_MS,
): { commit: boolean; shift: { x: number; y: number } } {
  if (now - tracker.at >= every) {
    tracker.committed = { x: tx, y: ty };
    tracker.at = now;
    return { commit: true, shift: { x: 0, y: 0 } };
  }
  return { commit: false, shift: { x: tx - tracker.committed.x, y: ty - tracker.committed.y } };
}
