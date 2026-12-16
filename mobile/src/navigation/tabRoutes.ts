import type { RootTabParamList } from './types.ts';

export type TabRouteName = keyof RootTabParamList;

/** The five tabs shown in the bar, in display order. */
export const VISIBLE_TABS = ['Home', 'Files', 'Music', 'Chat', 'Apps'] as const satisfies readonly TabRouteName[];

/**
 * Routes registered in the tab navigator but hidden from the bar. They keep their stacks so
 * deep links, `navigate('Tabs', { screen: 'Notes', ... })` and push routing still work;
 * the user reaches them from the Apps sheet.
 */
export const HIDDEN_TABS = ['Notes', 'Photos', 'Calendar', 'Projects', 'More'] as const satisfies readonly TabRouteName[];

/** The bar entry that stands in for every hidden route. */
export const APPS_TAB = 'Apps' satisfies TabRouteName;

export function isHiddenTab(name: string): boolean {
  return (HIDDEN_TABS as readonly string[]).includes(name);
}

/**
 * Index of the route the tab bar should draw as active. A hidden route has no button, so
 * while one is focused the Apps tab lights up instead (when present); otherwise the
 * focused index is returned unchanged.
 */
export function tabBarActiveIndex(routeNames: readonly string[], focusedIndex: number): number {
  const focused = routeNames[focusedIndex];
  if (focused === undefined || !isHiddenTab(focused)) return focusedIndex;
  const apps = routeNames.indexOf(APPS_TAB);
  return apps >= 0 ? apps : focusedIndex;
}
