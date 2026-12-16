// browser.mjs — launch the SYSTEM Chrome (never a Playwright-downloaded browser).
// There is no Playwright browser cache on this box, so we always point
// executablePath at the installed Chrome/Brave. Do NOT call `playwright install`.
import { chromium } from 'playwright-core';

// Base URL of the Vite dev server. Use `localhost` (NOT 127.0.0.1) — Vite binds [::1].
export const BASE_URL = process.env.FORGE_BASE ?? 'http://localhost:3000';

// Path to the system Chrome. Override with FORGE_CHROME (e.g. /usr/bin/brave-browser).
export const CHROME_PATH = process.env.FORGE_CHROME ?? '/usr/bin/google-chrome';

/**
 * Launch the system Chrome under Playwright control.
 * `dark` is accepted for a symmetric call signature; the effective
 * prefers-color-scheme emulation is applied per-context in newContext({ dark }).
 * @param {{ headless?: boolean, dark?: boolean }} [opts]
 */
export async function launchBrowser({ headless = true, dark = false } = {}) {
  void dark; // color scheme is emulated at the context level (see newContext)
  const args = [
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-dev-shm-usage',
    // Lets Claude-driven flows exercise media without a user gesture (harmless for Calendar).
    '--autoplay-policy=no-user-gesture-required',
  ];
  return chromium.launch({
    executablePath: CHROME_PATH,
    headless,
    args,
  });
}

/**
 * Create a fresh browser context with a consistent viewport + color scheme.
 * @param {import('playwright-core').Browser} browser
 * @param {{ dark?: boolean }} [opts]
 */
export async function newContext(browser, { dark = false } = {}) {
  return browser.newContext({
    viewport: { width: 1280, height: 800 },
    colorScheme: dark ? 'dark' : 'light',
  });
}
