import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { mockRef } = vi.hoisted(() => ({
  mockRef: { isReady: vi.fn(), navigate: vi.fn() },
}));

vi.mock('@react-navigation/native', () => ({
  createNavigationContainerRef: () => mockRef,
}));

import { navigateToAppTile, navigateToTarget, openLibrary } from './navigationRef.ts';

beforeEach(() => {
  mockRef.isReady.mockReset();
  mockRef.navigate.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('navigateToTarget', () => {
  test('returns false when nav ref is not ready', () => {
    mockRef.isReady.mockReturnValue(false);
    expect(
      navigateToTarget({ stack: 'Chat', screen: 'MessageThread', params: { channelId: 1 } }),
    ).toBe(false);
    expect(mockRef.navigate).not.toHaveBeenCalled();
  });

  test('AC-55: the brief-ready target opens the Reports list, which opens the newest', () => {
    mockRef.isReady.mockReturnValue(true);
    expect(
      navigateToTarget({
        stack: 'Notes',
        screen: 'NoteList',
        params: { kind: 'report', openLatest: true },
      }),
    ).toBe(true);
    expect(mockRef.navigate).toHaveBeenCalledWith('Tabs', {
      screen: 'Notes',
      params: { screen: 'NoteList', params: { kind: 'report', openLatest: true } },
    });
  });

  test('navigates Chat → MessageThread with params', () => {
    mockRef.isReady.mockReturnValue(true);
    expect(
      navigateToTarget({ stack: 'Chat', screen: 'MessageThread', params: { channelId: 7 } }),
    ).toBe(true);
    expect(mockRef.navigate).toHaveBeenCalledWith('Tabs', {
      screen: 'Chat',
      params: { screen: 'MessageThread', params: { channelId: 7 } },
    });
  });

  test('navigates Files → FileDetail with params', () => {
    mockRef.isReady.mockReturnValue(true);
    expect(
      navigateToTarget({ stack: 'Files', screen: 'FileDetail', params: { fileId: 9 } }),
    ).toBe(true);
    expect(mockRef.navigate).toHaveBeenCalledWith('Tabs', {
      screen: 'Files',
      params: { screen: 'FileDetail', params: { fileId: 9 } },
    });
  });

  test('navigates More → Notifications', () => {
    mockRef.isReady.mockReturnValue(true);
    expect(navigateToTarget({ stack: 'More', screen: 'Notifications' })).toBe(true);
    expect(mockRef.navigate).toHaveBeenCalledWith('Tabs', {
      screen: 'More',
      params: { state: { routes: [{ name: 'MoreMenu' }, { name: 'Notifications' }], index: 1 } },
    });
  });

  test('navigates Projects → ProjectDetail above the list', () => {
    mockRef.isReady.mockReturnValue(true);
    expect(
      navigateToTarget({ stack: 'Projects', screen: 'ProjectDetail', params: { projectId: 4 } }),
    ).toBe(true);
    expect(mockRef.navigate).toHaveBeenCalledWith('Tabs', {
      screen: 'Projects',
      params: { screen: 'ProjectDetail', params: { projectId: 4 }, initial: false },
    });
  });

  test('navigates More → Calculator', () => {
    mockRef.isReady.mockReturnValue(true);
    expect(navigateToTarget({ stack: 'More', screen: 'Calculator' })).toBe(true);
    expect(mockRef.navigate).toHaveBeenCalledWith('Tabs', {
      screen: 'More',
      params: { state: { routes: [{ name: 'MoreMenu' }, { name: 'Calculator' }], index: 1 } },
    });
  });
});

describe('navigateToAppTile', () => {
  test('returns false when nav ref is not ready', () => {
    mockRef.isReady.mockReturnValue(false);
    expect(navigateToAppTile({ kind: 'tab', tab: 'Notes' })).toBe(false);
    expect(mockRef.navigate).not.toHaveBeenCalled();
  });

  test('opens a hidden tab route without resetting its stack', () => {
    mockRef.isReady.mockReturnValue(true);
    expect(navigateToAppTile({ kind: 'tab', tab: 'Projects' })).toBe(true);
    expect(mockRef.navigate).toHaveBeenCalledWith('Tabs', { screen: 'Projects' });
  });

  test('Settings resets the More stack to the menu (not pushed on top of Calculator)', () => {
    mockRef.isReady.mockReturnValue(true);
    expect(navigateToAppTile({ kind: 'more', screen: 'MoreMenu' })).toBe(true);
    expect(mockRef.navigate).toHaveBeenCalledWith('Tabs', {
      screen: 'More',
      params: { state: { routes: [{ name: 'MoreMenu' }], index: 0 } },
    });
  });

  test('Notifications resets the More stack to menu + Notifications', () => {
    mockRef.isReady.mockReturnValue(true);
    expect(navigateToAppTile({ kind: 'more', screen: 'Notifications' })).toBe(true);
    expect(mockRef.navigate).toHaveBeenCalledWith('Tabs', {
      screen: 'More',
      params: { state: { routes: [{ name: 'MoreMenu' }, { name: 'Notifications' }], index: 1 } },
    });
  });

  test('AC-265: the Library tile opens the in-app Library in the More stack, not the browser', () => {
    mockRef.isReady.mockReturnValue(true);
    expect(navigateToAppTile({ kind: 'more', screen: 'Library' })).toBe(true);
    expect(mockRef.navigate).toHaveBeenCalledWith('Tabs', {
      screen: 'More',
      params: { state: { routes: [{ name: 'MoreMenu' }, { name: 'Library' }], index: 1 } },
    });
  });
});

describe('openLibrary (M-45)', () => {
  test('an article opens with the books beneath it, so Back returns to the Library', () => {
    mockRef.isReady.mockReturnValue(true);
    expect(openLibrary({ screen: 'LibraryArticle', params: { book: 'b', path: 'A/Water' } })).toBe(true);
    expect(mockRef.navigate).toHaveBeenCalledWith('Tabs', {
      screen: 'More',
      params: {
        state: {
          routes: [
            { name: 'MoreMenu' },
            { name: 'Library', params: { screen: 'LibraryArticle', params: { book: 'b', path: 'A/Water' }, initial: false } },
          ],
          index: 1,
        },
      },
    });
  });

  test('the Library home search opens as the first Library screen; not ready does nothing', () => {
    mockRef.isReady.mockReturnValue(true);
    openLibrary({ screen: 'LibraryHome', params: { q: 'water' } });
    expect(mockRef.navigate.mock.calls[0]![1].params.state.routes[1]).toEqual({
      name: 'Library',
      params: { screen: 'LibraryHome', params: { q: 'water' }, initial: true },
    });
    mockRef.isReady.mockReturnValue(false);
    expect(openLibrary({ screen: 'LibraryHome', params: {} })).toBe(false);
  });
});
