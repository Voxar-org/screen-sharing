import { jwtVerify, SignJWT } from 'jose'
import { isPeerId, isRoomId, type TokenClaims } from '@screen-sharing/protocol'

/**
 * Join tokens: how the host site vouches for a user.
 *
 * The host owns accounts and sessions; this server owns rooms and media. The
 * host mints a short-lived JWT (HS256) with a secret the two share, the browser
 * hands it to the server in its `join`, and the server checks the signature.
 * Nothing about the user is stored here, and no call goes back to the host.
 *
 * The trade, stated: a stateless token cannot be revoked before it expires.
 * That is why it is meant to be short-lived (minutes) and why the client asks
 * the host for a fresh one on every connect — a revoked user stops getting new
 * tokens and is out at their next reconnect. A socket already open stays open,
 * like an HTTP session cookie checked only at login. A host that needs instant
 * revocation supplies its own `verifyToken` (see `SignalingOptions`) and can
 * consult its own session store there.
 */

/** Turns a token into the claims it vouches for, or null to refuse. May be
 *  replaced wholesale by a host that verifies tokens its own way. */
export type VerifyToken = (token: string) => Promise<TokenClaims | null>

/** 256 bits, the HMAC-SHA256 output size (RFC 7518 §3.2 requires a key at least
 *  that long for HS256). Counted in characters, so a hex or base64 secret of
 *  this length carries less entropy — generate it with `openssl rand -hex 32`. */
export const MIN_SECRET_LENGTH = 32

/** Meta is relayed to every peer on every join, so it is a label, not a store. */
export const MAX_META_BYTES = 1024
export const MAX_NAME_LENGTH = 128

function keyFor(secret: string): Uint8Array {
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`the token secret must be at least ${MIN_SECRET_LENGTH} characters`)
  }
  return new TextEncoder().encode(secret)
}

/** Keep only the claims this server understands, and only if well-formed.
 *  Applied to every verifier's output, the default one and a host's alike:
 *  whoever vouched for the claims, they still have to fit on the wire. */
export function checkClaims(payload: Record<string, unknown>): TokenClaims | null {
  const { sub, room, name, meta } = payload
  if (!isPeerId(sub)) return null
  const claims: TokenClaims = { sub }
  if (room !== undefined) {
    if (!isRoomId(room)) return null
    claims.room = room
  }
  if (name !== undefined) {
    if (typeof name !== 'string' || name.length > MAX_NAME_LENGTH) return null
    claims.name = name
  }
  if (meta !== undefined) {
    if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return null
    if (new TextEncoder().encode(JSON.stringify(meta)).length > MAX_META_BYTES) return null
    claims.meta = meta as Record<string, unknown>
  }
  return claims
}

export function createTokenVerifier(
  secret: string,
  options: { now?: () => number } = {},
): VerifyToken {
  const key = keyFor(secret)
  const now = options.now ?? Date.now
  return async (token) => {
    try {
      const { payload } = await jwtVerify(token, key, {
        // Pinned, never read from the token's header: a verifier that trusts the
        // header's `alg` accepts `none`, which anyone can write.
        algorithms: ['HS256'],
        requiredClaims: ['exp', 'sub'],
        currentDate: new Date(now()),
      })
      return checkClaims(payload)
    } catch {
      return null
    }
  }
}

/** Mint a join token. For hosts running on Node; any other stack can produce
 *  the same thing with its own JWT library (HS256, `sub` + `exp` required). */
export async function mintToken(
  claims: TokenClaims,
  secret: string,
  options: { ttlSeconds: number; now?: () => number },
): Promise<string> {
  const key = keyFor(secret)
  const nowSeconds = Math.floor((options.now ?? Date.now)() / 1000)
  const { sub, ...rest } = claims
  return new SignJWT({ ...rest })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(nowSeconds + options.ttlSeconds)
    .sign(key)
}
