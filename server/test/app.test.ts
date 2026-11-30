import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, test } from 'vitest'
import { configFromEnv, createApp, type AppConfig } from '../src/app.js'
import { createTokenVerifier, MIN_SECRET_LENGTH } from '../src/tokens.js'

// The standalone server: what `screen-sharing-server` runs when nobody embeds
// the signaling endpoint in their own HTTP server.

const SECRET = 'k'.repeat(MIN_SECRET_LENGTH)
const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

async function serve(config: Partial<AppConfig> = {}) {
  const app = createApp({ tokenSecret: SECRET, timers: false, ...config })
  await new Promise<void>((resolve) => app.http.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => app.close())
  const { port } = app.http.address() as AddressInfo
  return `http://127.0.0.1:${port}`
}

function staticDir() {
  const dir = mkdtempSync(join(tmpdir(), 'ss-static-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>app</title>')
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)')
  return dir
}

describe('configFromEnv', () => {
  test('a token secret is required: a server that accepts anyone is not a default', () => {
    expect(() => configFromEnv({})).toThrow(/TOKEN_SECRET/)
  })

  test('reads what is set and leaves the rest to defaults', () => {
    const config = configFromEnv({
      TOKEN_SECRET: SECRET,
      PORT: '9000',
      ALLOWED_ORIGINS: 'https://a.example, https://b.example',
      DEVICE_DB: '/var/lib/ss/devices.sqlite',
      STATIC_DIR: '/srv/client',
      TURN_SECRET: 'relay',
      TURN_URIS: 'turn:relay.example:3478',
    })
    expect(config).toMatchObject({
      tokenSecret: SECRET,
      port: 9000,
      allowedOrigins: ['https://a.example', 'https://b.example'],
      deviceDb: '/var/lib/ss/devices.sqlite',
      staticDir: '/srv/client',
      devTokens: false,
      turn: { secret: 'relay', uris: ['turn:relay.example:3478'] },
    })
  })

  test('dev tokens are on only when asked for by name', () => {
    expect(configFromEnv({ TOKEN_SECRET: SECRET, DEV_INSECURE_TOKENS: '1' }).devTokens).toBe(true)
    expect(configFromEnv({ TOKEN_SECRET: SECRET, DEV_INSECURE_TOKENS: 'yes' }).devTokens).toBe(false)
  })

  test('a port that is not a port is refused, not defaulted', () => {
    expect(() => configFromEnv({ TOKEN_SECRET: SECRET, PORT: 'eighty' })).toThrow(/PORT/)
  })
})

describe('http', () => {
  test('health is answered', async () => {
    const base = await serve()
    const res = await fetch(`${base}/healthz`)
    expect(res.status).toBe(200)
  })

  test('the client build is served, with the page for unknown routes', async () => {
    const base = await serve({ staticDir: staticDir() })
    expect(await (await fetch(`${base}/assets/app.js`)).text()).toBe('console.log(1)')
    // Client routes (/device/<code>) are the app's, not files.
    const page = await fetch(`${base}/device/abc`)
    expect(page.headers.get('content-type')).toContain('text/html')
    expect(await page.text()).toContain('<title>app</title>')
  })

  test('a missing asset is a 404, not the page pretending to be a script', async () => {
    const base = await serve({ staticDir: staticDir() })
    expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404)
  })

  test('a file that cannot be read is a 500, and the server keeps serving', async () => {
    // Unreadable, or gone between the stat and the open during a deploy: the
    // read stream errors, and an unheard stream error ends the process along
    // with every call on it.
    const dir = staticDir()
    writeFileSync(join(dir, 'assets', 'locked.js'), 'x')
    chmodSync(join(dir, 'assets', 'locked.js'), 0o000)
    const base = await serve({ staticDir: dir })
    expect((await fetch(`${base}/assets/locked.js`)).status).toBe(500)
    expect((await fetch(`${base}/healthz`)).status).toBe(200)
  })

  test('nothing outside the static directory is reachable', async () => {
    const dir = staticDir()
    writeFileSync(join(dir, '..', 'secret.txt'), 'no')
    cleanups.push(() => rmSync(join(dir, '..', 'secret.txt'), { force: true }))
    const base = await serve({ staticDir: dir })
    for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/%2e%2e/%2e%2e/secret.txt']) {
      const res = await fetch(`${base}${path}`)
      expect(await res.text(), path).not.toBe('no')
    }
  })

  test('dev tokens are minted only when enabled', async () => {
    const off = await serve()
    expect((await fetch(`${off}/dev-token?sub=ann&room=r1`)).status).toBe(404)

    const on = await serve({ devTokens: true })
    const res = await fetch(`${on}/dev-token?sub=ann&room=r1&name=Ann`)
    const { token } = (await res.json()) as { token: string }
    expect(await createTokenVerifier(SECRET)(token)).toEqual({ sub: 'ann', room: 'r1', name: 'Ann' })
  })

  test('a dev token is still a valid token: bad ids are refused', async () => {
    const on = await serve({ devTokens: true })
    expect((await fetch(`${on}/dev-token?sub=a%20b&room=r1`)).status).toBe(400)
    expect((await fetch(`${on}/dev-token?sub=ann&room=..`)).status).toBe(400)
  })
})
