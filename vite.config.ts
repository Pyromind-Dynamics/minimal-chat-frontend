import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
// https://vite.dev/config/
export default defineConfig({
  // Test servers prebundle fewer dependencies and must not replace the running dev server's cache.
  cacheDir: process.env.NODE_TEST_CONTEXT ? 'node_modules/.vite-test' : undefined,
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/api': {
        target: process.env.AGENT_API_PROXY_TARGET || 'http://127.0.0.1:8000',
        configure(proxy) {
          proxy.on('proxyRes', (upstream, _req, res) => {
            if (upstream.headers['content-type']?.includes('text/event-stream')) {
              upstream.on('aborted', () => res.destroy())
            }
          })
        },
      },
    },
  },
})
