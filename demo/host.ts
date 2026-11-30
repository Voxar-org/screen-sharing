/**
 * The demo's "host site": a stand-in for YOUR web app, showing the server half
 * of an integration in one file.
 *
 * 1. Your site already has users. Here that is a cookie holding a name, set by
 *    a one-field form — a placeholder for real sign-in, with no security of
 *    its own.
 * 2. Your site mints a join token for the signed-in user (`/api/call-token`),
 *    with the secret it shares with the signaling server.
 * 3. The signaling server runs on your HTTP server (`attachSignaling`), so the
 *    page, the token endpoint and the WebSocket share one origin.
 *
 * The page itself (src/main.ts) only ever sees tokens.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import { createServer as createVite } from 'vite'
import { attachSignaling, createTokenVerifier, mintToken } from '@screen-sharing/server'

const PORT = Number(process.env.PORT ?? 5180)
// Shared by the token minter and the verifier. In a real deployment it comes
// from configuration, and the signaling server may be another process.
const SECRET = process.env.TOKEN_SECRET ?? randomBytes(32).toString('hex')

interface DemoUser {
  id: string
  name: string
}

function userOf(req: IncomingMessage): DemoUser | null {
  const cookie = (req.headers.cookie ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith('demo-user='))
  if (!cookie) return null
  try {
    const user = JSON.parse(decodeURIComponent(cookie.slice('demo-user='.length))) as DemoUser
    return typeof user.id === 'string' && typeof user.name === 'string' ? user : null
  } catch {
    return null
  }
}

async function body(req: IncomingMessage): Promise<string> {
  let raw = ''
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > 4096) throw new Error('too large')
  }
  return raw
}

const http = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  try {
    if (url.pathname === '/api/me') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(userOf(req)))
      return
    }
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const name = String(JSON.parse(await body(req)).name ?? '').trim().slice(0, 64)
      if (!name) {
        res.writeHead(400).end()
        return
      }
      const user: DemoUser = { id: `demo-${randomUUID().slice(0, 8)}`, name }
      res
        .writeHead(200, {
          'set-cookie': `demo-user=${encodeURIComponent(JSON.stringify(user))}; Path=/; HttpOnly; SameSite=Lax`,
          'content-type': 'application/json',
        })
        .end(JSON.stringify(user))
      return
    }
    if (url.pathname === '/api/call-token') {
      const user = userOf(req)
      const room = url.searchParams.get('room')
      if (!user || !room) {
        res.writeHead(401).end()
        return
      }
      // The host decides who may join which room; this demo lets anyone signed
      // in join any room. The token pins the room, so it cannot be reused for
      // another, and expires in minutes — the lib asks again on reconnect.
      const token = await mintToken({ sub: user.id, name: user.name, room }, SECRET, { ttlSeconds: 300 })
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ token }))
      return
    }
    vite.middlewares(req, res)
  } catch {
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
})

// Vite serves the page and its hot reload on the same server — which only works
// because the signaling endpoint leaves other WebSocket paths alone.
const vite = await createVite({
  root: import.meta.dirname,
  appType: 'spa',
  server: { middlewareMode: true, hmr: { server: http } },
})

attachSignaling(http, { verifyToken: createTokenVerifier(SECRET) })

http.listen(PORT, () => console.log(`demo on http://localhost:${PORT}`))
