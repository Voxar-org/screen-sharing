import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import basicSsl from '@vitejs/plugin-basic-ssl'

// The signaling server the dev server proxies to; overridable so several
// checkouts can run side by side.
const serverPort = Number(process.env.SERVER_PORT ?? 8080)

// HTTPS=1 serves a self-signed certificate. Needed to test with a phone on the
// LAN: browsers allow camera and microphone only in secure contexts, and only
// localhost is exempt.
const useHttps = process.env.HTTPS === '1'

export default defineConfig({
  plugins: [react(), ...(useHttps ? [basicSsl()] : [])],
  resolve: { conditions: ['source', 'module', 'browser', 'development|production'] },
  server: {
    host: true,
    proxy: {
      '/dev-token': `http://localhost:${serverPort}`,
      '/ws': { target: `ws://localhost:${serverPort}`, ws: true },
    },
  },
})
