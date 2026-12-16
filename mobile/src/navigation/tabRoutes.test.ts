import { describe, expect, it } from 'vitest';
import { HIDDEN_TABS, isHiddenTab, tabBarActiveIndex, VISIBLE_TABS } from './tabRoutes.ts';

const ROUTES = [...VISIBLE_TABS, ...HIDDEN_TABS];

describe('tab routes', () => {
  it('shows exactly five tabs in order', () => {
    expect(VISIBLE_TABS).toEqual(['Home', 'Files', 'Music', 'Chat', 'Apps']);
  });

  it('keeps Notes, Photos, Calendar, Projects and More as hidden routes', () => {
    expect(HIDDEN_TABS).toEqual(['Notes', 'Photos', 'Calendar', 'Projects', 'More']);
    for (const name of HIDDEN_TABS) expect(isHiddenTab(name)).toBe(true);
    for (const name of VISIBLE_TABS) expect(isHiddenTab(name)).toBe(false);
  });
});

describe('tabBarActiveIndex', () => {
  it('returns the focused index for visible tabs', () => {
    VISIBLE_TABS.forEach((_, i) => expect(tabBarActiveIndex(ROUTES, i)).toBe(i));
  });

  it('maps every hidden route to the Apps tab', () => {
    const apps = ROUTES.indexOf('Apps');
    for (const name of HIDDEN_TABS) {
      expect(tabBarActiveIndex(ROUTES, ROUTES.indexOf(name))).toBe(apps);
    }
  });

  it('leaves the index alone when there is no Apps route', () => {
    expect(tabBarActiveIndex(['Home', 'Notes'], 1)).toBe(1);
  });

  it('leaves an out-of-range index alone', () => {
    expect(tabBarActiveIndex(ROUTES, 99)).toBe(99);
  });
});
