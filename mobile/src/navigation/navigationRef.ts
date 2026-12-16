import { createNavigationContainerRef } from '@react-navigation/native';
import type { DeeplinkTarget } from '../state/deeplink.ts';
import type { LibraryNav } from '../state/libraryRoute.ts';
import type { AppTileTarget } from './appTiles.ts';
import type { RootStackParamList } from './types.ts';

export const navigationRef = createNavigationContainerRef<RootStackParamList>();

export function navigateToTarget(target: DeeplinkTarget): boolean {
  if (!navigationRef.isReady()) return false;
  switch (target.stack) {
    case 'Chat':
      navigationRef.navigate('Tabs', {
        screen: 'Chat',
        params: { screen: target.screen, params: target.params },
      });
      return true;
    case 'Files':
      navigationRef.navigate('Tabs', {
        screen: 'Files',
        params: { screen: target.screen, params: target.params },
      });
      return true;
    case 'Notes':
      if (target.screen === 'NoteList') {
        // Reports list; it opens the newest report itself (AC-55).
        navigationRef.navigate('Tabs', {
          screen: 'Notes',
          params: { screen: 'NoteList', params: target.params },
        });
      } else {
        navigationRef.navigate('Tabs', {
          screen: 'Notes',
          params: { screen: target.screen, params: target.params },
        });
      }
      return true;
    case 'Calendar':
      navigationRef.navigate('Tabs', {
        screen: 'Calendar',
        params: { screen: target.screen, params: target.params },
      });
      return true;
    case 'Projects':
      navigationRef.navigate('Tabs', {
        screen: 'Projects',
        // initial:false mounts ProjectList beneath the detail, so back lands on the list.
        params: { screen: target.screen, params: target.params, initial: false },
      });
      return true;
    case 'More':
      openMoreStack(target.screen);
      return true;
  }
}

type MoreScreen = Extract<DeeplinkTarget, { stack: 'More' }>['screen'] | 'MoreMenu' | 'Library' | 'Assistant' | 'Todos';

/**
 * Open a More-stack screen with the stack reset to MoreMenu (+ that screen).
 * React Navigation 7's navigate() pushes instead of going back, so a plain
 * navigate left Settings on top of an open Calculator, with Back returning
 * to Calculator. Passing `state` makes the nested stack reset to it.
 */
function openMoreStack(screen: MoreScreen): void {
  const routes: { name: MoreScreen }[] =
    screen === 'MoreMenu' ? [{ name: 'MoreMenu' }] : [{ name: 'MoreMenu' }, { name: screen }];
  navigationRef.navigate('Tabs', {
    screen: 'More',
    params: { state: { routes, index: routes.length - 1 } },
  });
}

/**
 * Open a Library screen (M-45) from anywhere: More > Library with the books beneath, so Back
 * from a search or an article returns to the Library, then to Settings.
 */
export function openLibrary(nav: LibraryNav): boolean {
  if (!navigationRef.isReady()) return false;
  navigationRef.navigate('Tabs', {
    screen: 'More',
    params: {
      state: {
        routes: [
          { name: 'MoreMenu' },
          { name: 'Library', params: { screen: nav.screen, params: nav.params, initial: nav.screen === 'LibraryHome' } },
        ],
        index: 1,
      },
    },
  } as never);
  return true;
}

/** Open an Apps-sheet tile's in-app destination. */
export function navigateToAppTile(target: AppTileTarget): boolean {
  if (!navigationRef.isReady()) return false;
  switch (target.kind) {
    case 'tab':
      navigationRef.navigate('Tabs', { screen: target.tab });
      return true;
    case 'more':
      openMoreStack(target.screen);
      return true;
    case 'inbox':
      // initial:false keeps the Notes list beneath, so back leads to all notes.
      navigationRef.navigate('Tabs', { screen: 'Notes', params: { screen: 'Inbox', initial: false } });
      return true;
  }
}
