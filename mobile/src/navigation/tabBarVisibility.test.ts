import { describe, expect, it } from 'vitest';
import { isTabBarHidden, setTabBarHidden } from './tabBarVisibility.ts';

describe('tab bar hiding (E15)', () => {
  it('stays hidden until every screen that hid it lets go', () => {
    expect(isTabBarHidden()).toBe(false);
    setTabBarHidden('calculator', true);
    setTabBarHidden('other', true);
    setTabBarHidden('calculator', false);
    expect(isTabBarHidden()).toBe(true);
    setTabBarHidden('other', false);
    expect(isTabBarHidden()).toBe(false);
    setTabBarHidden('other', false); // letting go twice is harmless
    expect(isTabBarHidden()).toBe(false);
  });
});
