import { useEffect, useSyncExternalStore } from 'react';
import { defaultNavMenu, errorMessage, uiPrefsApi } from '@forge/sdk';
import type { NavMenu } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';

// The user's menu folders (fix item 59), shared by the sidebar and Settings > Menu so an edit
// shows in the sidebar at once. Loaded from the server once per page load; until then (or if
// the load fails) the default menu shows, so the sidebar never waits on the network.

export interface NavMenuState {
  menu: NavMenu;
  /** True once the server answered (with a saved menu or none). */
  loaded: boolean;
  saving: boolean;
  /** The last save's error; the menu on screen is then the last saved one. */
  error: string | null;
}

let state: NavMenuState = { menu: defaultNavMenu(), loaded: false, saving: false, error: null };
let loading: Promise<void> | null = null;
/** Whose menu is in `state`: another user signing in on the same tab loads theirs. */
let loadedFor: number | null = null;
let saveSeq = 0;
const listeners = new Set<() => void>();

function set(next: Partial<NavMenuState>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Loads `userId`'s saved menu, once per user. */
export function loadNavMenu(userId: number): Promise<void> {
  if (loading && loadedFor === userId) return loading;
  if (loadedFor !== null && loadedFor !== userId) set({ menu: defaultNavMenu(), loaded: false, error: null });
  loadedFor = userId;
  loading = uiPrefsApi
    .navMenu()
    .then(({ menu }) => {
      if (loadedFor === userId) set({ menu, loaded: true });
    })
    .catch((e) => {
      logger.warn('api', 'Menu folders fetch failed', e);
      set({ loaded: true });
    });
  return loading;
}

/**
 * Shows `menu` at once and saves it. If the save fails, the last saved menu comes back and the
 * error is kept for Settings > Menu to show. A newer save wins over an older one still running.
 */
export async function saveNavMenu(menu: NavMenu): Promise<void> {
  const before = state.menu;
  const seq = ++saveSeq;
  set({ menu, saving: true, error: null });
  try {
    const saved = await uiPrefsApi.saveNavMenu(menu);
    if (seq === saveSeq) set({ menu: saved, saving: false });
  } catch (e) {
    logger.warn('api', 'Menu folders save failed', e);
    if (seq === saveSeq) set({ menu: before, saving: false, error: errorMessage(e, 'Could not save the menu.') });
  }
}

/** For tests: back to the default, not loaded. */
export function resetNavMenuStore() {
  state = { menu: defaultNavMenu(), loaded: false, saving: false, error: null };
  loading = null;
  loadedFor = null;
  saveSeq = 0;
  listeners.forEach((l) => l());
}

/** The signed-in user's menu; loads it on first use. No user (signed out): the default. */
export function useNavMenu(userId: number | undefined): NavMenuState {
  const snap = useSyncExternalStore(subscribe, () => state);
  useEffect(() => {
    if (userId !== undefined) void loadNavMenu(userId);
  }, [userId]);
  return snap;
}
