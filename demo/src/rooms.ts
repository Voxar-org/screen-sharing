import { randomBytes, randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createTokenVerifier, mintToken } from '@screen-sharing/server'

/**
 * The demo's rooms: what a host site does with the library, at its simplest.
 *
 * - `POST /api/rooms {name}`: a new room, a token for you in it, and the
 *   room's share code.
 * - `POST /api/join {share, name}`: a token for you in the room that code
 *   belongs to.
 * - `POST /api/share` with `Authorization: Bearer <token>`: the share code of
 *   the room that token is for, so anyone in it can hand the link on.
 *
 * Anyone who reaches the demo can create a room, and anyone with a room's link
 * can join it: that is the demo's whole access model. A real host decides who
 * may do either, behind its own sign-in.
 */

/** A link is all its holder has for every reconnect: make it last a sitting. */
const TOKEN_TTL_SECONDS = 12 * 3600
const MAX_NAME = 64
/** Per address: a burst, then one every six seconds. */
const BURST = 10
const PER_SEC = 1 / 6

function randomCode(): string {
  return randomBytes(16).toString('base64url')
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = ''
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > 4096) throw new Error('body too large')
  }
  const parsed: unknown = JSON.parse(raw || '{}')
  return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
}

function nameOf(body: Record<string, unknown>): string {
  return typeof body.name === 'string' ? body.name.trim().slice(0, MAX_NAME) : ''
}

function reply(res: ServerResponse, status: number, body?: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(body === undefined ? undefined : JSON.stringify(body))
}

/** The rooms API as a request handler; resolves false for anything not its own. */
export function roomsApi(options: { secret: string }) {
  const verify = createTokenVerifier(options.secret)
  /** Share code → room, and back. Rooms are never closed: a demo restart ends them. */
  const roomOfShare = new Map<string, string>()
  const shareOfRoom = new Map<string, string>()
  const buckets = new Map<string, { tokens: number; at: number }>()

  const allowed = (req: IncomingMessage) => {
    const now = Date.now()
    // A full bucket remembers nothing; forget it, so the map does not grow
    // with every address that ever called.
    for (const [ip, b] of buckets) if (now - b.at > 60_000) buckets.delete(ip)
    const ip = req.socket.remoteAddress ?? ''
    const b = buckets.get(ip) ?? { tokens: BURST, at: now }
    b.tokens = Math.min(BURST, b.tokens + ((now - b.at) / 1000) * PER_SEC)
    b.at = now
    buckets.set(ip, b)
    if (b.tokens < 1) return false
    b.tokens -= 1
    return true
  }

  const tokenFor = (room: string, name: string) =>
    mintToken({ sub: randomUUID(), name, room }, options.secret, { ttlSeconds: TOKEN_TTL_SECONDS })

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    if (path !== '/api/rooms' && path !== '/api/join' && path !== '/api/share') return false
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' }).end()
      return true
    }
    let body: Record<string, unknown>
    try {
      body = await readJson(req)
    } catch {
      reply(res, 400)
      return true
    }

    if (path === '/api/share') {
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
      const claims = bearer ? await verify(bearer) : null
      const share = claims?.room ? shareOfRoom.get(claims.room) : undefined
      if (!share) reply(res, 401)
      else reply(res, 200, { share })
      return true
    }

    if (!allowed(req)) {
      reply(res, 429)
      return true
    }
    const name = nameOf(body)
    if (name === '') {
      reply(res, 400)
      return true
    }
    if (path === '/api/rooms') {
      // 128 random bits: the room's name is never shown and never typed.
      const room = `room-${randomCode()}`
      const share = randomCode()
      roomOfShare.set(share, room)
      shareOfRoom.set(room, share)
      reply(res, 200, { token: await tokenFor(room, name), share })
      return true
    }
    const room = typeof body.share === 'string' ? roomOfShare.get(body.share) : undefined
    if (!room) reply(res, 404)
    else reply(res, 200, { token: await tokenFor(room, name) })
    return true
  }
}
