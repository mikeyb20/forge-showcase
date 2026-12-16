/// <reference types="node" />
import { act, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { FONTS, FONT_NAMES } from '@forge/sdk';
import { ThemeProvider, useTheme } from '../context/ThemeContext.tsx';
import { FontPicker } from '../components/common/FontPicker.tsx';

vi.mock('@forge/sdk', async (orig) => {
  const real = await orig<typeof import('@forge/sdk')>();
  return { ...real, usersApi: { ...real.usersApi, updateMe: vi.fn().mockResolvedValue({}) } };
});

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.font;
  window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
afterEach(() => {
  delete document.documentElement.dataset.font;
});

function FontProbe() {
  const { font } = useTheme();
  return <output data-testid="font">{font}</output>;
}

describe('font choice (F-33)', () => {
  test('AC-142: the picker offers the five fonts, each drawn in its own font', () => {
    render(<ThemeProvider><FontPicker /></ThemeProvider>);
    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => r.textContent)).toEqual(
      FONT_NAMES.map((n) => `${FONTS[n].label}The quick brown fox, 0123456789`),
    );
    radios.forEach((r) => expect(r.style.fontFamily).not.toBe(''));
    expect(radios[1].style.fontFamily).toContain('OpenDyslexic');
    expect(screen.getByRole('radio', { name: /^Inter/ })).toHaveAttribute('aria-checked', 'true');
  });

  test('AC-143, AC-144: picking a font applies it at once and keeps it on this device', () => {
    render(<ThemeProvider><FontPicker /><FontProbe /></ThemeProvider>);
    act(() => { fireEvent.click(screen.getByRole('radio', { name: /^OpenDyslexic/ })); });
    expect(document.documentElement.dataset.font).toBe('opendyslexic');
    expect(localStorage.getItem('theme-font')).toBe('opendyslexic');
    expect(screen.getByTestId('font')).toHaveTextContent('opendyslexic');
    act(() => { fireEvent.click(screen.getByRole('radio', { name: /^Inter/ })); });
    expect(document.documentElement.dataset.font).toBeUndefined();
  });

  test('AC-143: after a reload the stored font is used; unknown values fall back to Inter', () => {
    localStorage.setItem('theme-font', 'lexend');
    const { unmount } = render(<ThemeProvider><FontProbe /></ThemeProvider>);
    expect(screen.getByTestId('font')).toHaveTextContent('lexend');
    expect(document.documentElement.dataset.font).toBe('lexend');
    unmount();
    localStorage.setItem('theme-font', 'papyrus');
    render(<ThemeProvider><FontProbe /></ThemeProvider>);
    expect(screen.getByTestId('font')).toHaveTextContent('inter');
  });

  test('AC-143: index.html sets data-font before first paint (no flash of the old font)', () => {
    // The first-paint script is a file loaded before the app (no inline script, so
    // the CSP can refuse inline scripts); index.html must load it ahead of main.tsx.
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    expect(html.indexOf('<script src="/theme-init.js"></script>')).toBeGreaterThan(-1);
    expect(html.indexOf('/theme-init.js')).toBeLessThan(html.indexOf('/src/main.tsx'));
    expect(html).not.toMatch(/<script>/);
    const script = readFileSync(resolve(process.cwd(), 'public/theme-init.js'), 'utf8');
    for (const name of FONT_NAMES) {
      delete document.documentElement.dataset.font;
      localStorage.setItem('theme-font', name);
      new Function(script)();
      expect(document.documentElement.dataset.font).toBe(name === 'inter' ? undefined : name);
    }
  });

  test('AC-145: every font is self-hosted from a bundled package, no outside font host', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
    for (const pkg of ['@fontsource-variable/inter', '@fontsource/opendyslexic/', '@fontsource/atkinson-hyperlegible/', '@fontsource-variable/lexend/']) {
      expect(css).toContain(`@import '${pkg}`);
    }
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    expect(`${css}\n${html}`).not.toMatch(/fonts\.(googleapis|gstatic)\.com|https?:\/\/[^'"\s]*\.(woff2?|ttf|otf)/);
  });
});
