// login.mjs — auth helpers for the Forge web app.
//
// Verified facts (server/src/api/UserController.cpp, AppContext.cpp:330;
// frontend/src/components/auth/LoginForm.tsx; packages/forge-sdk*):
//   * POST /api/v1/auth/login  body {username_or_email, password}
//     -> 200 JSON {access_token, refresh_token, user}; also sets an HttpOnly
//        `refresh_token` cookie (Path=/api/v1/auth). 401 on bad creds.
//   * The WEB app keeps the access token in MEMORY and reads the refresh token
//     only from the HttpOnly cookie — it never reads a token from localStorage.
//     So "API login + inject into localStorage" does NOT log the app in;
//     formLogin (drive the real form) is the primary browser path. apiLogin is
//     for REST calls (authedFetch) only.
import { BASE_URL } from './browser.mjs';

export const DEFAULT_USER = process.env.FORGE_USER ?? '_seed_admin';
export const DEFAULT_PASS = process.env.FORGE_PASS ?? 'SeedPassword123!';

/**
 * REST login. Returns { accessToken, raw, requestId }. Throws on non-2xx.
 * @param {string} baseUrl
 * @param {string} [user]
 * @param {string} [pass]
 */
export async function apiLogin(baseUrl = BASE_URL, user = DEFAULT_USER, pass = DEFAULT_PASS) {
  const url = new URL('/api/v1/auth/login', baseUrl).href;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username_or_email: user, password: pass }),
  });
  const requestId = res.headers.get('x-request-id') || '-';
  const text = await res.text();
  let raw;
  try {
    raw = text ? JSON.parse(text) : {};
  } catch {
    raw = { _unparsed: text };
  }
  if (!res.ok) {
    const msg = (raw && (raw.error || raw.message)) || text || `HTTP ${res.status}`;
    throw new Error(`apiLogin failed (${res.status} rid=${requestId.slice(0, 12)}): ${msg}`);
  }
  return { accessToken: raw.access_token, raw, requestId };
}

/**
 * Drive the real login form in the browser. Navigates to /login, fills, submits,
 * and waits for the post-login dashboard route ("/"). Throws on failure/timeout.
 * @param {import('playwright-core').Page} page
 * @param {string} [user]
 * @param {string} [pass]
 */
export async function formLogin(page, user = DEFAULT_USER, pass = DEFAULT_PASS) {
  const loginUrl = new URL('/login', BASE_URL).href;
  await page.goto(loginUrl, { waitUntil: 'domcontentloaded' });
  // Selectors verified against frontend/src/components/auth/LoginForm.tsx:
  //   label "Username or email" (id usernameOrEmail), label "Password"
  //   (id password), submit button text "Log in". Inputs have NO name attr.
  await page.getByLabel('Username or email').fill(user);
  await page.getByLabel('Password').fill(pass);
  await page.getByRole('button', { name: 'Log in' }).click();
  try {
    // On success AuthPageLayout redirects to "/" (Dashboard).
    await page.waitForURL((u) => new URL(u).pathname === '/', { timeout: 15000 });
  } catch {
    throw new Error(
      `formLogin: did not reach the dashboard after submit (login likely rejected for "${user}")`,
    );
  }
  return page;
}

/**
 * fetch() with a Bearer token, resolving `path` against `baseUrl`.
 * @param {string} baseUrl
 * @param {string} token
 * @param {string} path
 * @param {RequestInit} [init]
 */
export async function authedFetch(baseUrl, token, path, init = {}) {
  const url = new URL(path, baseUrl).href;
  const headers = { ...(init.headers || {}), Authorization: `Bearer ${token}` };
  return fetch(url, { ...init, headers });
}
