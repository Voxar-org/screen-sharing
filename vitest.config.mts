import { createServer } from 'node:net'
import { cpus } from 'node:os'
import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'
import react from '@vitejs/plugin-react'

// Workspace packages resolve to their TypeScript source through the `source`
// export condition, so nothing has to be built before it can be tested.
const resolve = { conditions: ['source', 'module', 'browser', 'development|production'] }
const ssr = { resolve: { conditions: ['source', 'node', 'import'] } }

/** A port nothing is listening on: bind, read, release. Nothing is pinned, so
 *  two checkouts can run the suite at once (the gap between release and the
 *  server's bind is closed loudly by EADDRINUSE, never by stealing a port). */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.unref()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      if (address === null || typeof address === 'string') return reject(new Error('no port'))
      probe.close(() => resolve(address.port))
    })
  })
}

export default defineConfig(async () => {
  // Chosen here because the proxy below needs it and globalSetup runs later.
  const port = Number(process.env.SS_TEST_SERVER_PORT) || (await freePort())
  process.env.SS_TEST_SERVER_PORT = String(port)
  const target = `http://127.0.0.1:${port}`
  return {
  test: {
    projects: [
      {
        resolve,
        ssr,
        test: {
          name: 'node',
          environment: 'node',
          // Node first, then the browser: the projects cap workers differently,
          // and Vitest runs differently-capped projects as separate groups.
          sequence: { groupOrder: 0 },
          // Capped: this machine runs several agents at once (dndtable#144).
          maxWorkers: Math.max(1, Math.floor(cpus().length / 2)),
          include: [
            'protocol/test/**/*.test.ts',
            'server/test/**/*.test.ts',
            'lib/test/*.test.ts',
            'client/test/*.test.ts',
            'demo/test/*.test.ts',
          ],
        },
      },
      {
        resolve,
        plugins: [react()],
        // The page talks to its own origin, as the client app does in dev; the
        // proxy carries it to the real signaling server.
        server: {
          proxy: {
            '/dev-token': target,
            '/ws': { target: target.replace('http', 'ws'), ws: true },
          },
        },
        test: {
          name: 'browser',
          globalSetup: ['test/globalSetup.ts'],
          setupFiles: ['client/test/browser/setup.ts'],
          sequence: { groupOrder: 1 },
          include: ['lib/test/browser/**/*.test.{ts,tsx}', 'client/test/browser/**/*.test.tsx'],
          browser: {
            enabled: true,
            headless: true,
            // Chromium only: these tests need a camera and a microphone, and
            // only Chromium can fake both without a prompt. WebKit has no
            // equivalent flags (dndtable reached the same limit).
            provider: playwright({
              launchOptions: {
                args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
              },
            }),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
}
})
