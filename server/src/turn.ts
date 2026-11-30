import { createHmac } from 'node:crypto'
import type { IceServerConfig } from '@screen-sharing/protocol'

// TURN relay credentials, coturn's REST convention
// (draft-uberti-behave-turn-rest-00): the server hands each peer a username of
// "<unix expiry>:<peer id>" and base64(HMAC-SHA1(secret, username)). coturn
// recomputes the same HMAC from its own copy of the secret, so credentials are
// never stored, synchronised, or revocable individually — they simply expire.
// The shared secret therefore never leaves the server.

/** Public STUN, kept even when TURN exists: a direct path costs no relay
 * bandwidth and is always lower latency, so relay is the fallback, not the
 * default. ICE prefers the direct candidate on its own. */
const STUN_URLS = ['stun:stun.l.google.com:19302']

const DEFAULT_TTL_SECONDS = 4 * 60 * 60

export interface TurnConfig {
  secret: string
  uris: string[]
  ttlSeconds: number
}

/** Undefined when TURN is not configured — the dev case, where a LAN or
 * localhost mesh connects directly and no relay exists to authenticate to. */
export function turnConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): TurnConfig | undefined {
  const secret = env.TURN_SECRET
  const uris = (env.TURN_URIS ?? '')
    .split(',')
    .map((uri) => uri.trim())
    .filter((uri) => uri !== '')
  if (secret === undefined || secret === '' || uris.length === 0) return undefined

  const raw = env.TURN_TTL_SECONDS
  const ttlSeconds = raw === undefined ? DEFAULT_TTL_SECONDS : Number(raw)
  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new Error(`TURN_TTL_SECONDS must be a positive integer, got ${JSON.stringify(raw)}`)
  }
  return { secret, uris, ttlSeconds }
}

/** The ICE servers one peer (or device) should use. Credentials outlive a session but not
 * the day, so a leaked packet capture stops being useful quickly. */
export function iceServersFor(
  config: TurnConfig | undefined,
  peerId: string,
  now: number,
): IceServerConfig[] {
  const servers: IceServerConfig[] = [{ urls: STUN_URLS }]
  if (config === undefined) return servers

  const expiry = Math.floor(now / 1000) + config.ttlSeconds
  const username = `${expiry}:${peerId}`
  servers.push({
    urls: config.uris,
    username,
    credential: createHmac('sha1', config.secret).update(username).digest('base64'),
  })
  return servers
}
