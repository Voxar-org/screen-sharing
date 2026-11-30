/**
 * The wire between the signaling server and its clients.
 *
 * Extracted from dndtable, where signaling rode the game socket. Here the
 * socket carries nothing else: who is in a room, the WebRTC signaling relayed
 * between them, and the pairing of extra camera/mic devices. Media itself
 * never touches the server.
 *
 * Every message is one JSON object with a `t` tag. Two kinds of socket share
 * one endpoint: a *peer* (a person, authenticated by the host site's token)
 * and a *device* (a phone or tablet paired to a peer as an extra send-only
 * camera/mic). A socket becomes one or the other with its first message.
 */

export * from './wireVersion.js'

/** One ICE server for RTCPeerConnection. Shaped like RTCIceServer, but declared
 * here because it crosses the wire: the server mints short-lived TURN
 * credentials per peer, so the client must be told them rather than holding
 * any relay secret of its own. */
export interface IceServerConfig {
  urls: string[]
  username?: string
  credential?: string
}

/** A person in a room. `id` is the token's subject, so a reconnect with a fresh
 * token for the same user is the same peer. `name` and `meta` come from the
 * token too: the host site signed them, so other peers may trust them as much
 * as they trust the host. */
export interface Peer {
  id: string
  name?: string
  meta?: Record<string, unknown>
}

/** A phone/tablet paired to a peer as an extra send-only camera/mic. */
export interface RemoteDevice {
  id: string
  ownerId: string
  label: string
  online: boolean
}

/** Room ids: letters, digits, dot, hyphen and underscore, 1-64 — but never only
 * dots. Narrow enough that a room id cannot carry a path segment, a query string
 * or a control character into a URL or a log line. */
export const ROOM_ID = /^(?!\.+$)[A-Za-z0-9._-]{1,64}$/

/** Peer ids (token subjects): the room-id alphabet plus `:` and `@`, which
 * identity providers commonly put in a subject. Device ids are minted by the
 * server under the reserved `device:` prefix, which no subject may claim. */
export const PEER_ID = /^(?!\.+$)[A-Za-z0-9._:@-]{1,128}$/
export const DEVICE_ID_PREFIX = 'device:'

export function isRoomId(value: unknown): value is string {
  return typeof value === 'string' && ROOM_ID.test(value)
}

export function isPeerId(value: unknown): value is string {
  return typeof value === 'string' && PEER_ID.test(value) && !value.startsWith(DEVICE_ID_PREFIX)
}

/**
 * Whether an `rtc` payload is one the server will relay.
 *
 * The server deliberately does not parse WebRTC signaling — SDP and ICE are
 * none of its business, and validating their contents would make it a
 * bottleneck on a protocol it does not own. But "is this an object at all" is
 * its business, because the receiving client dereferences the payload the
 * moment it arrives: a peer sending `null` throws inside another participant's
 * message handler (dndtable#43). This is the least the server can check while
 * still refusing to be a conduit for something it has not looked at.
 *
 * Arrays are refused too. Nothing in the mesh vocabulary is an array, and
 * `[].kind` is a silent `undefined` rather than an honest rejection.
 */
export function isRtcPayload(data: unknown): data is Record<string, unknown> {
  return typeof data === 'object' && data !== null && !Array.isArray(data)
}

/** Why the server is refusing a connection, or ending one.
 *
 * The message beside it is prose for a human and is free to be reworded; this
 * is the part control flow may read. A client deciding whether to come back
 * must not do it by matching English — that decision silently inverts the day
 * someone improves the wording. `isRetryableError` says why.
 */
export type ErrorCode =
  | 'unauthenticated'
  | 'not-a-member'
  | 'seat-taken'
  | 'room-full'
  | 'rate-limited'
  | 'pairing-failed'
  | 'pairing-revoked'
  | 'protocol'

/** Whether reconnecting could ever succeed.
 *
 * Exhaustive on purpose: the switch has no default, so adding a code without
 * deciding this fails the typecheck rather than defaulting to a behaviour
 * nobody chose.
 *
 * `undefined` is a real case: a server that sends `{t:'error', message}` with no
 * code is one this client does not understand, and the safe reading of "I do
 * not know" is to stop. Retrying on an unknown refusal would hammer a server
 * that will never accept this client.
 */
export function isRetryableError(code: ErrorCode | undefined): boolean {
  if (code === undefined) return false
  switch (code) {
    // A throttle is temporary, and backing off is precisely what it asked for.
    // The join limiter is keyed per IP and everyone behind one NAT shares it,
    // so one blip herds them all through a shared budget; treating that as
    // fatal is how a momentary throttle became a permanent dead client
    // (dndtable#225).
    case 'rate-limited':
      return true
    // Nothing a reconnect does changes these: a token the server will not
    // accept, a room the token does not cover, displaced by the same user's
    // newer connection, or speaking the protocol wrongly.
    case 'unauthenticated':
    case 'not-a-member':
    case 'seat-taken':
    case 'protocol':
      return false
    // A full room may empty, but a client polling for that is a load nobody
    // asked for; the person decides when to try again.
    case 'room-full':
      return false
    // A pairing is spent or revoked. Getting a new one is a human action —
    // scanning a fresh code — so retrying can only fail forever.
    case 'pairing-failed':
    case 'pairing-revoked':
      return false
  }
}

/** What a peer socket may send. */
export type ClientMessage =
  /** The first message. `room` is required unless the token names one; when
   *  both do, they must agree. */
  | { t: 'join'; token: string; room?: string }
  // `data` is declared as an object, not `unknown`: the server refuses anything
  // else (isRtcPayload), so a sender typed `unknown` could compile, ship, and
  // have every message silently dropped.
  | { t: 'rtc'; to: string; data: Record<string, unknown> }
  /** Leaving on purpose. Without it a closed socket is treated as a blip and
   *  the seat is held for the grace period, which is right for a reload and
   *  wrong for someone who pressed "leave". */
  | { t: 'leave' }
  /** Ask for a single-use code a device can redeem to pair itself to us. */
  | { t: 'device-pair' }
  /** Unpair one of our own devices. Anyone else's is silently ignored. */
  | { t: 'device-revoke'; id: string }

/** Everything the server sends a peer socket. */
export type ServerPacket =
  // `wire`: the protocol version this server speaks (dndtable#80). The
  // handshake is the only place a client can be told before it starts trusting
  // what it reads.
  | {
      t: 'init'
      selfId: string
      room: string
      /** Everyone in the room, self included. */
      peers: Peer[]
      devices: RemoteDevice[]
      iceServers: IceServerConfig[]
      wire: string
    }
  | { t: 'peer'; peer: Peer }
  | { t: 'leave'; id: string }
  | { t: 'rtc'; from: string; data: unknown }
  | { t: 'device'; device: RemoteDevice }
  | { t: 'device-gone'; id: string }
  /** Reply to 'device-pair', direct to the asker only. */
  | { t: 'device-token'; token: string; expiresAt: number }
  | { t: 'error'; message: string; code: ErrorCode }

/** What a device socket may send — its entire vocabulary. */
export type DeviceClientMessage =
  | { t: 'device-claim'; token: string; label: string }
  | { t: 'device-auth'; deviceId: string; secret: string }
  /** The device saying goodbye deliberately, which closing the tab does not.
   *  Carries no id: it revokes the device on the socket it arrived on, so a
   *  device can only ever end itself (dndtable#209). */
  | { t: 'device-leave' }
  | { t: 'rtc'; to: string; data: Record<string, unknown> }

/** Everything the server sends a device socket — deliberately tiny: identity,
    room membership, and signaling. Never names, metadata or other feeds. */
export type DevicePacket =
  | { t: 'device-paired'; deviceId: string; secret: string }
  | {
      t: 'device-init'
      deviceId: string
      ownerId: string
      peers: string[]
      iceServers: IceServerConfig[]
      wire: string
    }
  | { t: 'peer'; id: string }
  | { t: 'leave'; id: string }
  | { t: 'rtc'; from: string; data: unknown }
  | { t: 'error'; message: string; code: ErrorCode }

/** The claims a host site puts in a join token. Transported as a JWT; see the
 * server's `verifyToken` for the format. Only `sub` is required (besides the
 * token's own expiry). */
export interface TokenClaims {
  /** The user. Becomes the peer id: visible to everyone in the room. */
  sub: string
  /** Restricts the token to one room. Absent: the client names the room. */
  room?: string
  name?: string
  meta?: Record<string, unknown>
}
