/**
 * The demo: a server and a client, to use the library with friends.
 *
 * One process serves it all on one origin:
 * - the page — the client app, with its room screen;
 * - the rooms API (src/rooms.ts): create a room, join one with its link;
 * - signaling, from the library (`attachSignaling`), on the same HTTP server.
 *
 * This file is also the shape of an integration: a host site owns who may be
 * in which room and mints their tokens with `mintToken`; the library verifies
 * them and runs the rooms. Here, anyone may create a room, and anyone with its
 * link may join.
 *
 * `HTTPS=1` serves a self-signed certificate: a phone on the LAN gets a camera
 * and microphone only in a secure context.
 */
import { randomBytes } from 'node:crypto'
import { createServer as createHttpServer, type RequestListener } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { getCertificate } from '@vitejs/plugin-basic-ssl'
import { createServer as createVite } from 'vite'
import { attachSignaling, createTokenVerifier, MIN_SECRET_LENGTH } from '@screen-sharing/server'
import { roomsApi } from './src/rooms.js'

const PORT = Number(process.env.PORT ?? 5180)
// Signs every token. From the environment to survive a restart; otherwise
// fresh, and a restart sends everyone back to their room link.
const SECRET = process.env.TOKEN_SECRET ?? randomBytes(32).toString('hex')
if (SECRET.length < MIN_SECRET_LENGTH) throw new Error(`TOKEN_SECRET must be at least ${MIN_SECRET_LENGTH} characters`)

const rooms = roomsApi({ secret: SECRET })

const handler: RequestListener = (req, res) => {
  rooms(req, res).then(
    (handled) => {
      if (!handled) vite.middlewares(req, res)
    },
    () => {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    },
  )
}

const useHttps = process.env.HTTPS === '1'
const pem = useHttps ? await getCertificate(fileURLToPath(new URL('node_modules/.cache/demo-ssl', import.meta.url))) : null
const http = pem ? createHttpsServer({ key: pem, cert: pem }, handler) : createHttpServer(handler)

// The client app, served by Vite on this same server, hot reload included —
// which works because signaling leaves other WebSocket paths alone.
const vite = await createVite({
  configFile: false,
  root: fileURLToPath(new URL('../client', import.meta.url)),
  plugins: [react()],
  resolve: { conditions: ['source', 'module', 'browser', 'development|production'] },
  appType: 'spa',
  server: { middlewareMode: true, hmr: { server: http } },
})

attachSignaling(http, { verifyToken: createTokenVerifier(SECRET) })

http.listen(PORT, () => console.log(`demo on ${useHttps ? 'https' : 'http'}://localhost:${PORT}`))
