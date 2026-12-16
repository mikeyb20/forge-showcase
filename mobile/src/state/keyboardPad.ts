// E17 (third try, after fixes 43 and 73): how far a screen's bottom edge must rise so the
// chat composer, the Assistant box and the login form sit just above the keyboard.
// Pure, so it is tested in node; `keyboardPad` also runs on the UI thread (worklet).
//
// The app draws edge to edge, so the window never shrinks for the keyboard. The keyboard
// provider is told the system bars are see-through (App.tsx), so the keyboard height it
// reports is the full IME inset measured from the bottom of the screen, 3-button bar
// included. The screen's own bottom edge sits `gap` above the bottom of the screen: the tab
// bar (with the mini player and the nav-bar inset it pads for) or a safe-area bottom inset.
// The screen only has to rise by what the keyboard covers beyond that gap. Nothing here
// measures the screen's position on the window (fix 73 did, and Android's measureInWindow
// leaves out the status bar), so neither bar can be counted twice or forgotten.

/** What sits between a screen's bottom edge and the bottom of the phone screen, in dp. */
export interface BottomGapParts {
  /** Tab bar height from React Navigation's context (includes the mini player and the
   *  nav-bar inset); undefined outside the tab navigator. */
  tabBar?: number | undefined;
  /** Bottom safe-area inset the screen pads for itself (a SafeAreaView with the bottom edge). */
  safeAreaBottom?: number | undefined;
}

function finiteNonNegative(v: number | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
}

/** Distance from the screen's bottom edge to the bottom of the phone screen. */
export function bottomGap(parts: BottomGapParts): number {
  return finiteNonNegative(parts.tabBar) + finiteNonNegative(parts.safeAreaBottom);
}

/**
 * Padding under the screen's content for a keyboard `keyboardHeight` dp tall (0 when closed;
 * mid-animation values follow it). The content rises only once the keyboard passes the gap.
 */
export function keyboardPad(keyboardHeight: number, gap: number): number {
  'worklet';
  const kb = Number.isFinite(keyboardHeight) ? Math.abs(keyboardHeight) : 0;
  const g = Number.isFinite(gap) && gap > 0 ? gap : 0;
  return kb > g ? kb - g : 0;
}

/** Tab bar height to report: the bar plus the mini player stacked on top of it. */
export function tabChromeHeight(tabBar: number, miniPlayer: number): number {
  return finiteNonNegative(tabBar) + finiteNonNegative(miniPlayer);
}
