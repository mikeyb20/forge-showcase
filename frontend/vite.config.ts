import path from 'path'
import { execSync } from 'child_process'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Shown on Settings > About (AC-67): the commit the bundle was built from, or "dev".
function buildVersion(): string {
  if (process.env.FORGE_VERSION) return process.env.FORGE_VERSION
  try {
    return execSync('git rev-parse --short HEAD', { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString().trim()
  } catch {
    return 'dev'
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __FORGE_VERSION__: JSON.stringify(buildVersion()),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    port: 3000,
    proxy: {
      '/api': 'http://127.0.0.1:8080',
      '/storage': 'http://127.0.0.1:8080',
      // Game demo builds (fix item 80); same origin so the game keeps its saves here.
      '/games': 'http://127.0.0.1:8080',
      // Offline library (kiwix-serve --urlRootLocation=/kiwix), as the front door does it.
      '/kiwix': process.env.FORGE_KIWIX_URL ?? 'http://127.0.0.1:8090',
      '/ws': {
        target: 'ws://127.0.0.1:8080',
        ws: true,
        configure: (proxy) => {
          proxy.on('error', (err: NodeJS.ErrnoException) => {
            if (err.code === 'ECONNRESET') return;
            console.error('[vite-ws-proxy]', err.message);
          });
        },
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2022',
    rollupOptions: {
      // The SDK has no import-time side effects (no bare imports; module tables like the
      // calculator's units only fill themselves), so unused parts of its barrel can be
      // dropped: without this the calculator engine lands in the first download (fix list 49).
      treeshake: {
        moduleSideEffects: (id: string) => !/[\\/]packages[\\/]forge-sdk(-react)?[\\/]src[\\/]/.test(id),
      },
    },
  },
})
