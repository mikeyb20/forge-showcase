// The tab bar (and the MiniPlayer with it) can be hidden by a screen that needs the whole
// screen for a while: the landscape graph (E15). A small store rather than navigation options,
// because options set with setOptions replace the navigator's own and would freeze the bar's
// theme colours. A screen that hides the bar shows it again when it lets go.
import { useSyncExternalStore } from 'react';

const hiders = new Set<string>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

/** Hide (true) or show (false) the bar on behalf of `who`; shown again only when nobody hides it. */
export function setTabBarHidden(who: string, hidden: boolean): void {
  const had = hiders.has(who);
  if (hidden === had) return;
  if (hidden) hiders.add(who);
  else hiders.delete(who);
  emit();
}

export function isTabBarHidden(): boolean {
  return hiders.size > 0;
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useTabBarHidden(): boolean {
  return useSyncExternalStore(subscribe, isTabBarHidden);
}
