// Phone calculator sizes (fix items 37, 44): each tab is one page that scrolls, so nothing is
// squeezed into a leftover strip. The graph and the Scientific history get a fixed share of
// the screen height instead of `flex: 1` leftovers. Pure, so it is tested in node.

/** Graph height: ~45% of the window, or ~80% when enlarged; never below a usable minimum. */
export function graphHeight(windowHeight: number, enlarged: boolean): number {
  const share = enlarged ? 0.8 : 0.45;
  const min = enlarged ? 360 : 240;
  return Math.round(Math.max(min, windowHeight * share));
}

/** Scientific history: at least ~4 entries tall, ~30% of the window, at most 360. */
export function historyHeight(windowHeight: number): number {
  return Math.round(Math.min(360, Math.max(180, windowHeight * 0.3)));
}

/** True when a control label is safe for one line: no edge spaces and no hard breaks. */
export function isCleanLabel(label: string): boolean {
  return label.length > 0 && label === label.trim() && !/\n/.test(label);
}
