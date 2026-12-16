// E17: the composer clears the keyboard on both navigation modes.
import { describe, expect, test } from 'vitest';
import { bottomGap, keyboardPad, tabChromeHeight } from './keyboardPad.ts';

// A57/A54-class numbers in dp: Samsung keyboard with its toolbar about 330 dp of keys and
// toolbar, plus the nav bar under it (3-button 48 dp, gesture 16 dp). Tab bar content 49 dp.
const KEYS = 330;
const NAV_3BUTTON = 48;
const NAV_GESTURE = 16;
const TAB_CONTENT = 49;

/** Where the composer's bottom edge ends up, in dp above the bottom of the screen. */
function composerBottom(gap: number, ime: number): number {
  return gap + keyboardPad(ime, gap);
}

describe('keyboard padding (E17)', () => {
  test('Keyboard: composer clears the keyboard with a 48 dp nav bar (E17)', () => {
    const ime = KEYS + NAV_3BUTTON; // full IME inset: see-through nav bar
    const gap = bottomGap({ tabBar: TAB_CONTENT + NAV_3BUTTON });
    expect(composerBottom(gap, ime)).toBe(ime); // sits exactly on the keyboard's top
    expect(keyboardPad(ime, gap)).toBe(KEYS - TAB_CONTENT);
  });

  test('Keyboard: same result with gesture navigation (E17)', () => {
    const ime = KEYS + NAV_GESTURE;
    const gap = bottomGap({ tabBar: TAB_CONTENT + NAV_GESTURE });
    expect(composerBottom(gap, ime)).toBe(ime);
  });

  test('Keyboard: the mini player counts as part of the tab bar (E17)', () => {
    const ime = KEYS + NAV_3BUTTON;
    const gap = bottomGap({ tabBar: tabChromeHeight(TAB_CONTENT + NAV_3BUTTON, 56) });
    expect(composerBottom(gap, ime)).toBe(ime);
  });

  test('Keyboard: login and onboarding pad for the safe-area inset (E17)', () => {
    const ime = KEYS + NAV_3BUTTON;
    const gap = bottomGap({ safeAreaBottom: NAV_3BUTTON });
    expect(gap).toBe(NAV_3BUTTON);
    expect(composerBottom(gap, ime)).toBe(ime);
  });

  test('Keyboard: closed or still under the tab bar means no padding (E17)', () => {
    expect(keyboardPad(0, 97)).toBe(0);
    expect(keyboardPad(60, 97)).toBe(0); // opening, still behind the tab bar
    expect(keyboardPad(98, 97)).toBe(1);
  });

  test('Keyboard: the library sign convention (negative height) gives the same pad (E17)', () => {
    expect(keyboardPad(-378, 97)).toBe(keyboardPad(378, 97));
  });

  test('Keyboard: missing or bad numbers never push the content down (E17)', () => {
    expect(bottomGap({})).toBe(0);
    expect(bottomGap({ tabBar: Number.NaN, safeAreaBottom: -4 })).toBe(0);
    expect(keyboardPad(Number.NaN, 10)).toBe(0);
    expect(keyboardPad(300, Number.NaN)).toBe(300);
    expect(tabChromeHeight(97, Number.NaN)).toBe(97);
  });
});
