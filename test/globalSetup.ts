import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'

/**
 * The real signaling server for the browser project, on the port the config
 * chose and proxies to. Dev tokens are on: the tests mint their own.
 *
 * A child process, run from source exactly as `npm run dev` runs it. Imported
 * here instead, it went through Vitest's own module environment, which does
 * not apply the `source` condition: the server then ran the workspace packages'
 * last BUILD, and a protocol change showed up as a version mismatch between a
 * current client and a stale server.
 */
export default async function setup() {
  const port = Number(process.env.SS_TEST_SERVER_PORT)
  if (!Number.isInteger(port) || port <= 0) throw new Error('SS_TEST_SERVER_PORT was not set by the config')
  const server = spawn(process.execPath, ['--conditions=source', '--import', 'tsx', 'src/main.ts'], {
    cwd: fileURLToPath(new URL('../server/', import.meta.url)),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      TOKEN_SECRET: randomBytes(32).toString('hex'),
      DEV_INSECURE_TOKENS: '1',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  await new Promise<void>((resolve, reject) => {
    let out = ''
    server.stdout!.on('data', (chunk: Buffer) => {
      out += chunk
      if (out.includes('signaling at')) resolve()
    })
    server.once('exit', (code) => reject(new Error(`test server exited (${code}) before listening:\n${out}`)))
  })
  return () =>
    new Promise<void>((resolve) => {
      server.once('exit', () => resolve())
      server.kill('SIGTERM')
    })
}
