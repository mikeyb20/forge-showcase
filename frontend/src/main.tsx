import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'
import {
  configureSdk,
  AuthStore,
  errorFromStatus,
  type RefreshResult,
} from '@forge/sdk'
import { WebStorageAdapter } from './adapters/WebStorageAdapter'
import { WebUploadAdapter } from './adapters/WebUploadAdapter'
import { WebDownloadAdapter } from './adapters/WebDownloadAdapter'

const DEFAULT_ACCESS_TOKEN_TTL_SECONDS = 15 * 60

async function webRefreshFn(refreshToken: string | null, signal?: AbortSignal): Promise<RefreshResult> {
  const res = await fetch('/api/v1/auth/refresh', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: refreshToken ? JSON.stringify({ refresh_token: refreshToken }) : undefined,
    ...(signal ? { signal } : {}),
  })
  // Typed by status so a 5xx/429 counts as "server unreachable", not "signed out".
  if (!res.ok) throw errorFromStatus(res.status, `refresh failed: ${res.status}`)
  const data = (await res.json()) as {
    access_token: string
    media_token?: string
    refresh_token?: string
    expires_in?: number
  }
  const ttl = data.expires_in ?? DEFAULT_ACCESS_TOKEN_TTL_SECONDS
  const result: RefreshResult = {
    accessToken: data.access_token,
    expiresAtMs: Date.now() + ttl * 1000,
  }
  if (data.media_token !== undefined) result.mediaToken = data.media_token
  if (data.refresh_token !== undefined) result.refreshToken = data.refresh_token
  return result
}

const storage = new WebStorageAdapter()
// Cookie mode: tabs share one refresh cookie, so they take turns renewing it through
// Web Locks where the browser has them, and retry once on a refusal (E1).
const authStore = new AuthStore({
  storage,
  refreshFn: webRefreshFn,
  cookieMode: true,
  locks: typeof navigator !== 'undefined' && navigator.locks ? navigator.locks : null,
})

configureSdk({
  baseUrl: '',
  credentialsMode: 'include',
  authStore,
  uploadAdapter: new WebUploadAdapter(),
  downloadAdapter: new WebDownloadAdapter(),
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
