import { cpus } from 'node:os'
import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'

// Workspace packages resolve to their TypeScript source through the `source`
// export condition, so nothing has to be built before it can be tested.
const resolve = { conditions: ['source', 'module', 'browser', 'development|production'] }
const ssr = { resolve: { conditions: ['source', 'node', 'import'] } }

export default defineConfig({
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
          ],
        },
      },
      {
        resolve,
        test: {
          name: 'browser',
          sequence: { groupOrder: 1 },
          include: ['lib/test/browser/**/*.test.ts', 'client/test/browser/**/*.test.tsx'],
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
})
