/**
 * Shared checks for the app's global keyboard shortcuts (player keys in
 * `PlayerContext`, deck keys in `useDeckToggle` / `ForgeDeck`).
 *
 * Range sliders (seek, volume, EQ) are deliberately not "typing": while one has
 * focus, letter shortcuts (D, V, K, S, R...) and Space still work everywhere,
 * because a slider takes no text and does nothing with those keys. Only the
 * keys a slider uses itself are left to it; see `isSliderKey`.
 */

/** Input types that take no text, so shortcuts stay live while they have focus. */
const NON_TEXT_INPUTS = new Set(['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file', 'image']);

/** True when a key event comes from somewhere the user is typing text. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return tag === 'INPUT' && !NON_TEXT_INPUTS.has((target as HTMLInputElement).type);
}

/** A focused range slider (native or ARIA). */
export function isSliderTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.tagName === 'INPUT' && (target as HTMLInputElement).type === 'range') return true;
  return target.getAttribute('role') === 'slider';
}

const SLIDER_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

/** True for keys a focused slider handles itself, so shortcuts must not also act on them. */
export function isSliderKey(e: Pick<KeyboardEvent, 'key' | 'target'>): boolean {
  return SLIDER_KEYS.has(e.key) && isSliderTarget(e.target);
}
