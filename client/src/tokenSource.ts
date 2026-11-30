import { isRoomId } from '@screen-sharing/protocol'
import type { KeyValueStorage } from '@screen-sharing/lib'

/**
 * Where the app's join tokens come from. The host site owns auth, and the token
 * is the whole of what it hands over — who the person is and, optionally,
 * which room. This app only carries it:
 *
 * 1. An endpoint on the host (`VITE_TOKEN_URL`) that mints a token for the
 *    signed-in user, called with their cookies before every connect — the
 *    right choice whenever tokens are short-lived, since a reconnect after
 *    expiry simply gets a fresh one.
 * 2. A link with the token in its fragment: `/#token=<jwt>`. Simple for the
 *    host, but a reconnect after the token expires is refused, and the person
 *    needs a fresh link.
 * 3. In development, the server's `/dev-token` (DEV_INSECURE_TOKENS=1).
 *
 * Served by the demo, the app also creates rooms and joins them by their share
 * links (`/#join=<code>`), through the demo server's rooms API.
 */

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

const LINK_KEY = 'screen-sharing:token'

/** Take a `#token=` out of the address bar — so it is not bookmarked, shared or
 *  left in history — and keep it for the life of the tab. */
export function takeLinkToken(
  location: { hash: string; pathname: string; search: string },
  replaceUrl: (url: string) => void,
  storage: KeyValueStorage,
): string | null {
  const fromHash = new URLSearchParams(location.hash.replace(/^#/, '')).get('token')
  if (fromHash) {
    storage.setItem(LINK_KEY, fromHash)
    replaceUrl(location.pathname + location.search)
    return fromHash
  }
  return storage.getItem(LINK_KEY)
}

/** A room's share link: `/#join=<code>`. Taken out of the address bar — it is
 *  for joining once, and the token it turns into is what the tab keeps. */
export function takeShareCode(
  location: { hash: string; pathname: string; search: string },
  replaceUrl: (url: string) => void,
): string | null {
  const code = new URLSearchParams(location.hash.replace(/^#/, '')).get('join')
  if (!code) return null
  replaceUrl(location.pathname + location.search)
  return code
}

const TOKEN_SHAPE = /^[\w-]+\.[\w-]+\.[\w-]+$/
const CODE_SHAPE = /^[\w-]+$/

/** A link pasted by hand: a room's share link, a link carrying a token, or a
 *  bare token. */
export function linkFromInput(text: string): { share: string } | { token: string } | null {
  const trimmed = text.trim()
  if (!trimmed.includes('#')) return TOKEN_SHAPE.test(trimmed) ? { token: trimmed } : null
  const params = new URLSearchParams(trimmed.slice(trimmed.indexOf('#') + 1))
  const share = params.get('join')
  if (share && CODE_SHAPE.test(share)) return { share }
  const token = params.get('token')
  return token && TOKEN_SHAPE.test(token) ? { token } : null
}

/** A fresh room name: 128 random bits, since a token without a room may join
 *  any room it can name. Never shown, never typed. */
export function newRoomName(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return `room-${btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
}

/** Whether a room name is a random one, from here or the demo's server: not
 *  worth showing anyone. */
export function isStartedRoom(room: string): boolean {
  return /^room-[\w-]{22}$/.test(room)
}

/** Keep a token for the tab, exactly as a link's would be. */
export function keepToken(storage: KeyValueStorage, token: string): void {
  storage.setItem(LINK_KEY, token)
}

/** Create a room on the demo's server: a token for us in a room of our own,
 *  and the room's share code. */
export async function createRoom(fetchImpl: Fetch, name: string): Promise<{ token: string; share: string }> {
  const res = await fetchImpl('/api/rooms', { method: 'POST', body: JSON.stringify({ name }) })
  if (res.status === 404) throw new Error('This server does not let anyone create a room. Ask for a link instead.')
  if (res.status === 429) throw new Error('Too many rooms created from here just now. Try again in a minute.')
  if (!res.ok) throw new Error(`Could not create a room (${res.status}).`)
  return (await res.json()) as { token: string; share: string }
}

/** Join a room with its share code, under a name. */
export async function joinRoom(fetchImpl: Fetch, share: string, name: string): Promise<string> {
  const res = await fetchImpl('/api/join', { method: 'POST', body: JSON.stringify({ share, name }) })
  if (res.status === 404) throw new Error('This link no longer works. Ask for a new one.')
  if (res.status === 429) throw new Error('Too many joins from here just now. Try again in a minute.')
  if (!res.ok) throw new Error(`Could not join (${res.status}).`)
  return ((await res.json()) as { token: string }).token
}

/** The share code of the room a token is for, or null where there is none to
 *  give: a server other than the demo's, or a room it did not create. */
export async function shareCodeFor(fetchImpl: Fetch, token: string): Promise<string | null> {
  const res = await fetchImpl('/api/share', { method: 'POST', headers: { authorization: `Bearer ${token}` } })
  if (!res.ok) return null
  const body = (await res.json()) as { share?: unknown }
  return typeof body.share === 'string' ? body.share : null
}

/** The room a token is pinned to, or null when it leaves the room open.
 *  Read, not verified: the server checks the signature on join, and a token
 *  that lies about its room is refused there. */
export function roomOf(token: string): string | null {
  const payload = token.split('.')[1]
  if (!payload) return null
  try {
    const room = (JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { room?: unknown }).room
    return isRoomId(room) ? room : null
  } catch {
    return null
  }
}

export interface TokenSourceOptions {
  tokenUrl?: string | undefined
  linkToken?: string | null
  /** Development identity for /dev-token, or null when not in development. */
  dev: { sub: string; name: string } | null
  fetch: Fetch
}

async function fetchToken(fetchImpl: Fetch, url: string, init?: RequestInit): Promise<string> {
  const res = await fetchImpl(url, init)
  if (!res.ok) throw new Error(`token request failed: ${res.status}`)
  const body = (await res.json()) as { token?: unknown }
  if (typeof body.token !== 'string' || body.token === '') throw new Error('token response carried no token')
  return body.token
}

export function tokenSource(options: TokenSourceOptions): () => Promise<string> {
  const { tokenUrl, linkToken, dev } = options
  if (tokenUrl) return () => fetchToken(options.fetch, tokenUrl, { credentials: 'include' })
  if (linkToken) return async () => linkToken
  if (dev) {
    const query = new URLSearchParams({ sub: dev.sub, name: dev.name })
    return () => fetchToken(options.fetch, `/dev-token?${query}`)
  }
  return async () => {
    throw new Error('No token: open the link you were given.')
  }
}

/** The signaling endpoint: configured, or this origin's /ws. */
export function signalUrl(location: { protocol: string; host: string }, configured: string | undefined): string {
  if (configured) return configured
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`
}
