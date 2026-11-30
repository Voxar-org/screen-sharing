import { createReadStream, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { extname, resolve, sep } from 'node:path'
import { isPeerId, isRoomId, type TokenClaims } from '@screen-sharing/protocol'
import { DeviceRegistry } from './devices.js'
import { SqliteDeviceStore } from './deviceStore.js'
import { attachSignaling, type SignalingServer } from './signaling.js'
import { createTokenVerifier, mintToken } from './tokens.js'
import { turnConfigFromEnv, type TurnConfig } from './turn.js'

/**
 * The standalone server: signaling on /ws, plus — optionally — the built client
 * app, so a deployment is one origin. A host site that already runs Node can
 * skip this and call `attachSignaling` on its own HTTP server instead.
 */

export interface AppConfig {
  tokenSecret: string
  port?: number
  host?: string
  allowedOrigins?: string[]
  turn?: TurnConfig
  /** SQLite file for device pairings. Absent: pairings live in memory and a
   *  restart unpairs every device. */
  deviceDb?: string
  /** Directory of a built client to serve. */
  staticDir?: string
  /** Serve GET /dev-token, which mints a token for anyone who asks. For local
   *  development and the demo only: it makes every room open to the world. */
  devTokens?: boolean
  timers?: boolean
}

export function configFromEnv(env: Record<string, string | undefined> = process.env): AppConfig {
  const tokenSecret = env.TOKEN_SECRET
  if (!tokenSecret) throw new Error('TOKEN_SECRET is required (generate one: openssl rand -hex 32)')
  const config: AppConfig = { tokenSecret, devTokens: env.DEV_INSECURE_TOKENS === '1' }
  if (env.PORT !== undefined) {
    const port = Number(env.PORT)
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`PORT must be a port number, got ${JSON.stringify(env.PORT)}`)
    }
    config.port = port
  }
  if (env.HOST) config.host = env.HOST
  if (env.ALLOWED_ORIGINS) {
    config.allowedOrigins = env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
  }
  const turn = turnConfigFromEnv(env)
  if (turn) config.turn = turn
  if (env.DEVICE_DB) config.deviceDb = env.DEVICE_DB
  if (env.STATIC_DIR) config.staticDir = env.STATIC_DIR
  return config
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
}

/** A file inside `root`, or null. Decoded first and resolved after, so neither
 *  `..` nor its percent-encoding can step outside. */
function fileIn(root: string, urlPath: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(urlPath)
  } catch {
    return null
  }
  if (decoded.includes('\0')) return null
  const full = resolve(root, '.' + decoded)
  if (full !== root && !full.startsWith(root + sep)) return null
  try {
    return statSync(full).isFile() ? full : null
  } catch {
    return null
  }
}

function sendFile(res: ServerResponse, path: string) {
  const stream = createReadStream(path)
  // Headers wait for the open: a file that cannot be read (permissions, or
  // replaced during a deploy since it was found) is then still a clean 500.
  // The listener is what keeps the process alive — `pipe` does not forward
  // errors, and an unheard stream error ends every call on this server.
  stream.once('open', () => {
    res.writeHead(200, {
      'content-type': MIME[extname(path)] ?? 'application/octet-stream',
      'x-content-type-options': 'nosniff',
    })
    stream.pipe(res)
  })
  stream.once('error', () => {
    if (res.headersSent) res.destroy()
    else {
      res.writeHead(500)
      res.end()
    }
  })
}

export interface App {
  http: Server
  signaling: SignalingServer
  close: () => Promise<void>
}

export function createApp(config: AppConfig): App {
  const store = config.deviceDb ? new SqliteDeviceStore(config.deviceDb) : undefined
  const devices = new DeviceRegistry(store ? { persistence: store } : {})
  const staticRoot = config.staticDir ? resolve(config.staticDir) : undefined

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('ok')
      return
    }
    if (url.pathname === '/dev-token' && config.devTokens) {
      const sub = url.searchParams.get('sub')
      const room = url.searchParams.get('room')
      const name = url.searchParams.get('name')
      if (!isPeerId(sub) || (room !== null && !isRoomId(room))) {
        res.writeHead(400, { 'content-type': 'text/plain' }).end('bad sub or room')
        return
      }
      const claims: TokenClaims = { sub }
      if (room !== null) claims.room = room
      if (name) claims.name = name.slice(0, 64)
      const token = await mintToken(claims, config.tokenSecret, { ttlSeconds: 15 * 60 })
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ token }))
      return
    }
    if (staticRoot && (req.method === 'GET' || req.method === 'HEAD')) {
      const file = fileIn(staticRoot, url.pathname)
      if (file) return sendFile(res, file)
      // A path with an extension is a file that is not there; anything else is
      // a client route (/device/<code>) and gets the app's page.
      const page = extname(url.pathname) === '' ? fileIn(staticRoot, '/index.html') : null
      if (page) return sendFile(res, page)
    }
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found')
  }

  const http = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
  const signaling = attachSignaling(http, {
    verifyToken: createTokenVerifier(config.tokenSecret),
    devices,
    ...(config.turn ? { turn: config.turn } : {}),
    ...(config.allowedOrigins ? { allowedOrigins: config.allowedOrigins } : {}),
    ...(config.timers !== undefined ? { timers: config.timers } : {}),
  })

  let closing: Promise<void> | null = null
  const close = () => {
    closing ??= (async () => {
      await signaling.close()
      await new Promise<void>((done) => http.close(() => done()))
      store?.close()
    })()
    return closing
  }
  return { http, signaling, close }
}

