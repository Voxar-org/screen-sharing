import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import {
  isRoomId,
  isRtcPayload,
  WIRE_VERSION,
  type DevicePacket,
  type ErrorCode,
  type Peer,
  type RemoteDevice,
  type ServerPacket,
} from '@screen-sharing/protocol'
import { DeviceRegistry, TOKEN_TTL_MS, type DeviceRecord } from './devices.js'
import { checkClaims, type VerifyToken } from './tokens.js'
import { iceServersFor, type TurnConfig } from './turn.js'
import { createBucket, sendWithBudget, takeToken, type TokenBucket } from './wire.js'

/**
 * The signaling server: rooms, presence, the WebRTC signaling relay, and device
 * pairing. Extracted from dndtable's game server, where the same jobs were
 * interleaved with game state; the rules below are the ones that survived
 * contact with a real table, each with the reason it exists.
 */

/** How long a peer's place survives a dropped socket before the room is told
 * they left. The media mesh is keyed on the peer id, so a `leave` is what makes
 * every peer tear down its RTCPeerConnection — and a Wi-Fi blip would then cost
 * the whole room its audio while the mesh rebuilds. The dndtable owner's ruling
 * (dndtable#66): a disconnected player is still at the table for this long. */
export const SEAT_GRACE_MS = 30_000

/** How many ping rounds a socket may go unanswered before it is closed. Two,
 * not one: a single lost round is a bad minute on a train, and closing costs a
 * client its socket. At the default interval a peer that has genuinely stopped
 * answering is gone within 60–90 s. */
export const LIVENESS_MISSES_ALLOWED = 2
export const LIVENESS_INTERVAL_MS = 30_000
/** How long a socket may stay open without becoming a peer or a device.
 *  Liveness cannot bound it — browsers answer pings by themselves — and the
 *  join throttle counts failed joins, which an idle socket never makes. Checked
 *  on the liveness round, so the real cut-off is up to one interval later. */
export const JOIN_DEADLINE_MS = 10_000
export const DEVICE_SWEEP_INTERVAL_MS = 60_000

/**
 * A full mesh sends every camera once per receiver: there is no fan-out encoder,
 * so each peer costs a full encode (measured in dndtable's meshMedia test: nine
 * peers, nine encodes). Paired devices count too — each is one more stream every
 * peer receives. dndtable was built for ten people at a table; sixteen leaves
 * room for their devices. Larger rooms need an SFU, not a larger number.
 */
export const MAX_PEERS_PER_ROOM = 16

/** Signaling messages are SDPs and ICE candidates. Anything larger than this is
 * not one, and is refused before `ws` buffers it or JSON.parse walks it. */
export const MAX_WS_PAYLOAD = 64 * 1024

/** Failed join attempts per source address: a burst, then one every six seconds.
 * Only failures are counted, so a whole office behind one NAT joining at 10:00
 * is never throttled — only something spraying tokens that do not verify. */
const FAILED_JOIN_BURST = 10
const FAILED_JOIN_PER_SEC = 10 / 60

const MAX_DEVICE_LABEL = 40

export interface SignalingOptions {
  /** Turns a join token into the claims it vouches for. `createTokenVerifier`
   *  for the shared-secret JWT; any function for a host that checks its own. */
  verifyToken: VerifyToken
  /** WebSocket path on the HTTP server. */
  path?: string
  turn?: TurnConfig
  /** Pairing registry; pass one with persistence to survive restarts. */
  devices?: DeviceRegistry
  seatGraceMs?: number
  maxPeersPerRoom?: number
  /** Page origins allowed to open a socket. Absent: any origin, which is the
   *  right default for a server embedded in other sites — the token, not the
   *  origin, is the credential, and a foreign page does not have one. */
  allowedOrigins?: string[]
  /** The address a connection counts against for join throttling. Defaults to
   *  the socket's peer address; behind a proxy, read the forwarded header your
   *  proxy sets, and only that one. */
  clientIp?: (req: IncomingMessage) => string
  /** Run the liveness and device-expiry timers. Tests drive them by hand. */
  timers?: boolean
  now?: () => number
}

export interface SignalingServer {
  /** Ping live sockets and close ones that stopped answering. */
  checkLiveness: () => void
  /** Drop expired device pairings. */
  sweepDevices: () => void
  /** Hang up every socket and stop the timers. Idempotent. */
  close: () => Promise<void>
}

/** The slice of a socket the room needs. */
interface Wire {
  send(raw: string): void
  close(): void
  terminate(): void
  readonly open: boolean
  readonly bufferedAmount: number
}

function wireOf(socket: WebSocket): Wire {
  return {
    send: (raw) => socket.send(raw),
    close: () => socket.close(),
    terminate: () => socket.terminate(),
    get open() {
      return socket.readyState === WebSocket.OPEN
    },
    get bufferedAmount() {
      return socket.bufferedAmount
    },
  }
}

interface PeerEntry {
  peer: Peer
  /** Undefined while the peer is away inside its grace period. */
  wire: Wire | undefined
  leaveTimer: NodeJS.Timeout | undefined
}

interface Room {
  peers: Map<string, PeerEntry>
  devices: Map<string, Wire>
}

function samePeer(a: Peer, b: Peer): boolean {
  return a.name === b.name && JSON.stringify(a.meta) === JSON.stringify(b.meta)
}

export function attachSignaling(httpServer: Server, options: SignalingOptions): SignalingServer {
  const now = options.now ?? Date.now
  const registry = options.devices ?? new DeviceRegistry({ loadedAt: now() })
  const seatGraceMs = options.seatGraceMs ?? SEAT_GRACE_MS
  const maxPeers = options.maxPeersPerRoom ?? MAX_PEERS_PER_ROOM
  const clientIp = options.clientIp ?? ((req) => req.socket.remoteAddress ?? '')
  const path = options.path ?? '/ws'
  // noServer, with our own upgrade listener: given `server` and `path`, ws
  // answers every upgrade for any OTHER path with a 400, which would break the
  // host site's own sockets (its live updates, a dev server's hot reload) on
  // the HTTP server this is attached to. Upgrades that are not ours are left
  // for whoever else listens.
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD })
  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const pathname = (req.url ?? '').split('?')[0]
    if (pathname !== path) return
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
  }
  httpServer.on('upgrade', onUpgrade)

  const rooms = new Map<string, Room>()
  const roomFor = (id: string): Room => {
    let room = rooms.get(id)
    if (!room) rooms.set(id, (room = { peers: new Map(), devices: new Map() }))
    return room
  }
  /** A room with nobody in it, not even someone inside their grace period,
   *  holds nothing worth keeping: pairings live in the registry. */
  const pruneRoom = (id: string) => {
    const room = rooms.get(id)
    if (room && room.peers.size === 0 && room.devices.size === 0) rooms.delete(id)
  }
  /** Peers (present or inside their grace) and paired devices: each is a
   *  sender every other member decodes and, for a peer, encodes for. */
  const occupants = (roomId: string) =>
    (rooms.get(roomId)?.peers.size ?? 0) + registry.listRoom(roomId).length
  const liveSockets = (room: Room) => [...room.peers.values()].filter((entry) => entry.wire?.open).length

  const failedJoins = new Map<string, TokenBucket>()
  const missedPongs = new WeakMap<WebSocket, number>()
  /** Sockets that have not yet become a peer or a device: when they opened,
   *  and how to turn them away. */
  const unclaimed = new WeakMap<WebSocket, { since: number; expire: () => void }>()

  const send = (wire: Wire | undefined, packet: ServerPacket | DevicePacket) => {
    if (wire?.open) sendWithBudget(wire, JSON.stringify(packet))
  }
  const toPeers = (room: Room, packet: ServerPacket, except?: string) => {
    const raw = JSON.stringify(packet)
    for (const [id, entry] of room.peers) {
      if (id !== except && entry.wire?.open) sendWithBudget(entry.wire, raw)
    }
  }
  const toDevices = (room: Room, packet: DevicePacket) => {
    const raw = JSON.stringify(packet)
    for (const wire of room.devices.values()) if (wire.open) sendWithBudget(wire, raw)
  }

  const deviceView = (record: DeviceRecord, room: Room | undefined): RemoteDevice => ({
    id: record.deviceId,
    ownerId: record.ownerId,
    label: record.label,
    online: room?.devices.get(record.deviceId)?.open ?? false,
  })

  /** A pairing is gone (revoked, expired, left): tell the room, hang up. */
  const dropDevice = (record: { deviceId: string; roomId: string }) => {
    const room = rooms.get(record.roomId)
    if (!room) return
    toPeers(room, { t: 'device-gone', id: record.deviceId })
    room.devices.get(record.deviceId)?.close()
    room.devices.delete(record.deviceId)
    pruneRoom(record.roomId)
  }

  /** The peer is gone for good: announce it and release its place. */
  const removePeer = (roomId: string, peerId: string) => {
    const room = rooms.get(roomId)
    const entry = room?.peers.get(peerId)
    if (!room || !entry) return
    clearTimeout(entry.leaveTimer)
    room.peers.delete(peerId)
    toPeers(room, { t: 'leave', id: peerId })
    toDevices(room, { t: 'leave', id: peerId })
    pruneRoom(roomId)
  }

  function checkLiveness(): void {
    for (const socket of wss.clients) {
      // ws throws on ping() unless the socket is open — one of those mid-round
      // would abort the sweep and leave every socket after it unchecked.
      if (socket.readyState !== WebSocket.OPEN) continue
      const pending = unclaimed.get(socket)
      if (pending && now() - pending.since > JOIN_DEADLINE_MS) {
        pending.expire()
        continue
      }
      const missed = missedPongs.get(socket) ?? 0
      if (missed >= LIVENESS_MISSES_ALLOWED) {
        // terminate(), not close(): there is nobody there to finish a closing
        // handshake with. It also sends no packet, which matters — a device
        // reads any server error as a spent pairing, and one on bad Wi-Fi must
        // come back to a reconnect, not to "pair again".
        socket.terminate()
        continue
      }
      missedPongs.set(socket, missed + 1)
      socket.ping()
    }
    // Throttle buckets refill to full within a minute; one that is full again
    // remembers nothing worth keeping.
    for (const [ip, bucket] of failedJoins) {
      if (now() - bucket.lastMs > 60_000) failedJoins.delete(ip)
    }
  }

  function sweepDevices(): void {
    for (const record of registry.expire(now())) dropDevice(record)
  }

  wss.on('connection', (socket, req) => {
    // A pong resets the count wherever it arrives from: the browser answers at
    // the protocol level, so this measures the connection rather than whether
    // the page's main thread is busy.
    missedPongs.set(socket, 0)
    socket.on('pong', () => missedPongs.set(socket, 0))
    const wire = wireOf(socket)

    // The code is REQUIRED, not defaulted: whether the client comes back is
    // decided by it (dndtable#225), so every caller must choose.
    const fail = (message: string, code: ErrorCode) => {
      send(wire, { t: 'error', message, code })
      socket.close()
    }

    if (options.allowedOrigins && !options.allowedOrigins.includes(req.headers.origin ?? '')) {
      fail('origin not allowed', 'not-a-member')
      return
    }
    unclaimed.set(socket, { since: now(), expire: () => fail('no join in time', 'protocol') })

    const ip = clientIp(req)
    // A connection is unclaimed until its first message picks a role. 'joining'
    // covers the token check, which is asynchronous: messages arriving during
    // it are dropped rather than handled against a role not yet decided.
    let role: 'new' | 'joining' | 'peer' | 'device' = 'new'
    let roomId = ''
    let selfId = ''
    let device: DeviceRecord | null = null
    /** Set by an explicit 'leave', so the close handler can tell a goodbye
     *  from a dropped link. */
    let leaving = false

    const deviceOnline = (record: DeviceRecord) => {
      role = 'device'
      unclaimed.delete(socket)
      device = record
      roomId = record.roomId
      const room = roomFor(record.roomId)
      // A reconnect can beat the old socket's close event; the room must point
      // at the live socket, so retire the stale one first.
      const stale = room.devices.get(record.deviceId)
      room.devices.set(record.deviceId, wire)
      // Told why, as a displaced peer is: closed in silence, the old socket
      // reads it as a dropped link, reconnects and displaces this one, and two
      // tabs holding the same pairing take turns for as long as both are open.
      if (stale?.open) {
        send(stale, { t: 'error', message: 'opened elsewhere', code: 'seat-taken' })
        stale.close()
      }
      toPeers(room, { t: 'device', device: deviceView(record, room) })
      send(wire, {
        t: 'device-init',
        deviceId: record.deviceId,
        ownerId: record.ownerId,
        peers: [...room.peers.keys()],
        // A device sits behind the same NATs as anyone, so it needs its own
        // relay credentials to reach the room.
        iceServers: iceServersFor(options.turn, record.deviceId, now()),
        wire: WIRE_VERSION,
      })
    }

    const handleJoin = async (msg: Record<string, unknown>) => {
      role = 'joining'
      let claims: ReturnType<typeof checkClaims> = null
      if (typeof msg.token === 'string') {
        try {
          const vouched = await options.verifyToken(msg.token)
          // Checked inside the try too: measuring meta serializes it, which
          // throws on a circular object or a BigInt a host verifier returned.
          claims = vouched === null ? null : checkClaims({ ...vouched })
        } catch {
          // A host verifier that throws (its session store is down, say), or
          // claims that cannot be checked, are a refusal, not a crash: an
          // unhandled rejection would end the process and every call on it.
          claims = null
        }
      }
      if (socket.readyState !== WebSocket.OPEN) return
      if (claims === null) {
        let bucket = failedJoins.get(ip)
        if (!bucket) failedJoins.set(ip, (bucket = createBucket(FAILED_JOIN_BURST)))
        if (!takeToken(bucket, FAILED_JOIN_BURST, FAILED_JOIN_PER_SEC, now())) {
          return fail('too many failed join attempts', 'rate-limited')
        }
        return fail('token refused', 'unauthenticated')
      }
      const asked = msg.room
      if (claims.room !== undefined && asked !== undefined && asked !== claims.room) {
        return fail('this token is for another room', 'not-a-member')
      }
      const target = claims.room ?? asked
      if (!isRoomId(target)) return fail('no valid room named', 'protocol')

      const room = roomFor(target)
      const existing = room.peers.get(claims.sub)
      if (!existing && occupants(target) >= maxPeers) {
        pruneRoom(target)
        return fail('the room is full', 'room-full')
      }
      const peer: Peer = { id: claims.sub }
      if (claims.name !== undefined) peer.name = claims.name
      if (claims.meta !== undefined) peer.meta = claims.meta

      role = 'peer'
      unclaimed.delete(socket)
      roomId = target
      selfId = claims.sub
      if (existing) {
        clearTimeout(existing.leaveTimer)
        existing.leaveTimer = undefined
        const displaced = existing.wire
        existing.wire = wire
        // One live socket per peer: the newer one wins, and the old one is told
        // why rather than left wondering. Unbound first, so its close handler
        // (the identity check there) cannot take down the place just taken.
        if (displaced?.open) {
          send(displaced, { t: 'error', message: 'opened elsewhere', code: 'seat-taken' })
          displaced.close()
        }
        const changed = !samePeer(existing.peer, peer)
        existing.peer = peer
        if (changed) toPeers(room, { t: 'peer', peer }, selfId)
      } else {
        room.peers.set(selfId, { peer, wire, leaveTimer: undefined })
        toPeers(room, { t: 'peer', peer }, selfId)
        toDevices(room, { t: 'peer', id: selfId })
      }
      registry.peersBack(target)
      send(wire, {
        t: 'init',
        selfId,
        room: target,
        peers: [...room.peers.values()].map((entry) => entry.peer),
        devices: registry.listRoom(target).map((record) => deviceView(record, room)),
        iceServers: iceServersFor(options.turn, selfId, now()),
        wire: WIRE_VERSION,
      })
    }

    const handlePeerMessage = (msg: Record<string, unknown>) => {
      const room = rooms.get(roomId)
      if (!room || room.peers.get(selfId)?.wire !== wire) return
      switch (msg.t) {
        case 'rtc': {
          // Relayed unparsed but not unchecked: the receiving client
          // dereferences the payload the moment it lands (dndtable#43).
          if (typeof msg.to !== 'string' || !isRtcPayload(msg.data)) return
          const packet = { t: 'rtc' as const, from: selfId, data: msg.data }
          const peer = room.peers.get(msg.to)
          if (peer) return send(peer.wire, packet)
          return send(room.devices.get(msg.to), packet)
        }
        case 'leave':
          leaving = true
          socket.close()
          return
        case 'device-pair': {
          const issuedAt = now()
          const token = registry.createToken(roomId, selfId, issuedAt)
          return send(wire, { t: 'device-token', token, expiresAt: issuedAt + TOKEN_TTL_MS })
        }
        case 'device-revoke': {
          if (typeof msg.id !== 'string') return
          const target = registry.listRoom(roomId).find((record) => record.deviceId === msg.id)
          // Only the owner may unpair a device; anyone else is silently ignored.
          if (!target || target.ownerId !== selfId) return
          registry.revoke(target.deviceId)
          return dropDevice(target)
        }
      }
    }

    const handleDeviceMessage = (msg: Record<string, unknown>) => {
      const record = device
      if (!record) return
      const room = rooms.get(record.roomId)
      if (!room || room.devices.get(record.deviceId) !== wire) return
      // The device is taken from the SOCKET, never from the message, which is
      // why device-leave carries no id: a device can end itself and nothing
      // else (dndtable#209). Revoke rather than just close: it is somebody's
      // personal phone, and a goodbye that left the credential live would be
      // the wrong default.
      if (msg.t === 'device-leave') {
        registry.revoke(record.deviceId)
        return dropDevice(record)
      }
      // The entire device vocabulary after init: signaling to peers.
      if (msg.t !== 'rtc' || typeof msg.to !== 'string' || !isRtcPayload(msg.data)) return
      const peer = room.peers.get(msg.to)
      send(peer?.wire, { t: 'rtc', from: record.deviceId, data: msg.data })
    }

    socket.on('message', (raw) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(String(raw))
      } catch {
        return
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return
      const msg = parsed as Record<string, unknown>

      if (role === 'peer') return handlePeerMessage(msg)
      if (role === 'device') return handleDeviceMessage(msg)
      if (role === 'joining') return

      // The first message decides the connection's role.
      if (msg.t === 'join') return void handleJoin(msg)
      if (msg.t === 'device-claim') {
        if (typeof msg.token !== 'string') return fail('pairing failed', 'pairing-failed')
        const label =
          typeof msg.label === 'string' && msg.label.trim() !== ''
            ? msg.label.trim().slice(0, MAX_DEVICE_LABEL)
            : 'Remote camera'
        const into = registry.tokenRoom(msg.token)
        if (into !== undefined && occupants(into) >= maxPeers) {
          return fail('the room is full', 'room-full')
        }
        const claimed = registry.claim(msg.token, label, now())
        if (!claimed) return fail('pairing failed', 'pairing-failed')
        send(wire, { t: 'device-paired', deviceId: claimed.deviceId, secret: claimed.secret })
        return deviceOnline(claimed)
      }
      if (msg.t === 'device-auth') {
        if (typeof msg.deviceId !== 'string' || typeof msg.secret !== 'string') {
          return fail('pairing failed', 'pairing-failed')
        }
        const authed = registry.auth(msg.deviceId, msg.secret, now())
        if (!authed) return fail('pairing revoked or expired', 'pairing-revoked')
        return deviceOnline(authed)
      }
      return fail('join first', 'protocol')
    })

    socket.on('close', () => {
      if (role === 'peer') {
        const room = rooms.get(roomId)
        const entry = room?.peers.get(selfId)
        // A newer socket may have taken this place over; then the entry is no
        // longer ours and must survive this teardown.
        if (!room || !entry || entry.wire !== wire) return
        if (leaving) {
          for (const record of registry.revokeForOwner(roomId, selfId)) dropDevice(record)
          removePeer(roomId, selfId)
        } else {
          // The place survives a brief absence (dndtable#66). What waits is the
          // presence half — the `leave` — because that is what the mesh watches.
          entry.wire = undefined
          const id = selfId
          const inRoom = roomId
          entry.leaveTimer = setTimeout(() => removePeer(inRoom, id), seatGraceMs)
          entry.leaveTimer.unref()
        }
        if (liveSockets(room) === 0) registry.peersGone(roomId, now())
      } else if (role === 'device' && device) {
        const record: DeviceRecord = device
        const room = rooms.get(record.roomId)
        // A newer socket for this device may already own the registration.
        if (!room || room.devices.get(record.deviceId) !== wire) return
        room.devices.delete(record.deviceId)
        // Revoked or expired devices were already announced as gone; only a
        // live pairing goes offline.
        if (registry.listRoom(record.roomId).some((r) => r.deviceId === record.deviceId)) {
          toPeers(room, { t: 'device', device: deviceView(record, room) })
        }
        pruneRoom(record.roomId)
      }
    })
  })

  const timers: NodeJS.Timeout[] = []
  if (options.timers !== false) {
    timers.push(setInterval(checkLiveness, LIVENESS_INTERVAL_MS), setInterval(sweepDevices, DEVICE_SWEEP_INTERVAL_MS))
    for (const timer of timers) timer.unref()
  }

  let closing: Promise<void> | null = null
  const close = () => {
    closing ??= new Promise<void>((resolve) => {
      httpServer.off('upgrade', onUpgrade)
      for (const timer of timers) clearInterval(timer)
      for (const room of rooms.values()) {
        for (const entry of room.peers.values()) clearTimeout(entry.leaveTimer)
      }
      for (const socket of wss.clients) socket.terminate()
      wss.close(() => resolve())
    })
    return closing
  }

  return { checkLiveness, sweepDevices, close }
}
