import {
  isRetryableError,
  isWireCompatible,
  WIRE_VERSION,
  type ClientMessage,
  type ErrorCode,
  type IceServerConfig,
  type Peer,
  type RemoteDevice,
  type ServerPacket,
} from '@screen-sharing/protocol'
import type { ConnectionStatus } from './mediaLifecycle.js'
import { reconnectDelay, socketTeardown } from './reconnect.js'

/**
 * The signaling connection: one WebSocket to the server, joined with a token
 * from the host site, kept alive across drops, and turned into a snapshot of
 * the room. Framework-free — the socket handling of dndtable's `useGame` hook,
 * without the game.
 */

/** The slice of WebSocket the client drives; tests substitute a scripted fake. */
export interface SocketLike {
  readonly readyState: number
  send(raw: string): void
  close(): void
  onopen: (() => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onclose: (() => void) | null
}

export type RtcHandler = (from: string, data: unknown) => void

export interface SignalingClientOptions {
  /** The server's WebSocket endpoint, e.g. `wss://signal.example.com/ws`. */
  url: string
  /** A join token, or a function returning one. A function is called before
   *  every connection attempt, so a reconnect after the token expired gets a
   *  fresh one — pass a function whenever the host's tokens are short-lived. */
  token: string | (() => string | Promise<string>)
  /** The room to join. Optional when the token names one. */
  room?: string
  /** Socket factory; defaults to the browser's WebSocket. */
  connect?: (url: string) => SocketLike
  /** Timer; returns a canceller. Defaults to setTimeout. */
  schedule?: (fn: () => void, ms: number) => () => void
}

export interface SignalingSnapshot {
  status: ConnectionStatus
  /** Why status is 'error', in words for a person. */
  error: string | null
  /** The server's error code, when it gave one. */
  errorCode: ErrorCode | null
  selfId: string | null
  room: string | null
  /** Everyone in the room, self included. */
  peers: Peer[]
  devices: RemoteDevice[]
  /** ICE servers for this peer, from the latest init. */
  iceServers: IceServerConfig[]
  /** Peer ids present at the FIRST join — who MediaSession greets at start.
   *  Frozen: a rejoin reconciles through `peers` instead (see reconcilePeers). */
  initialPeers: string[]
  /** The last pairing code issued to us, until cleared. */
  deviceToken: { token: string; expiresAt: number } | null
}

const INITIAL: SignalingSnapshot = {
  status: 'connecting',
  error: null,
  errorCode: null,
  selfId: null,
  room: null,
  peers: [],
  devices: [],
  iceServers: [],
  initialPeers: [],
  deviceToken: null,
}

/**
 * The message shown when this client cannot speak to the server, or null when
 * it can. The wording is the point: "protocol mismatch" is a fact about the
 * software; "reload the page" is an instruction. Both versions are named,
 * because whoever reads a screenshot of it needs to know which side is behind —
 * during a rollback it is the server, and reloading will not help until it is
 * finished (dndtable#80).
 */
export function wireRefusal(serverWire: string | undefined): string | null {
  if (isWireCompatible(serverWire, WIRE_VERSION)) return null
  const speaks = serverWire === undefined ? 'an unversioned protocol' : `protocol ${serverWire}`
  return (
    `The call server speaks ${speaks} and this page speaks ${WIRE_VERSION}. ` +
    'Reload the page to pick up the current version — if that does not help, the ' +
    'server is mid-deploy or rolled back, and it will work again once it settles.'
  )
}

/** Replace the entry with the same id in place, or append it. */
function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  return list.some((entry) => entry.id === item.id)
    ? list.map((entry) => (entry.id === item.id ? item : entry))
    : [...list, item]
}

function defaultSchedule(fn: () => void, ms: number): () => void {
  const timer = setTimeout(fn, ms)
  return () => clearTimeout(timer)
}

/** The browser's WebSocket behind the narrow interface the client drives. */
function defaultConnect(url: string): SocketLike {
  const ws = new WebSocket(url)
  const like: SocketLike = {
    get readyState() {
      return ws.readyState
    },
    send: (raw) => ws.send(raw),
    close: () => ws.close(),
    onopen: null,
    onmessage: null,
    onclose: null,
  }
  ws.onopen = () => like.onopen?.()
  ws.onmessage = (event) => like.onmessage?.(event)
  ws.onclose = () => like.onclose?.()
  return like
}

export class SignalingClient {
  private snapshot: SignalingSnapshot = INITIAL
  private listeners = new Set<() => void>()
  private rtcHandlers = new Set<RtcHandler>()
  private socket: SocketLike | null = null
  private cancelRetry: (() => void) | null = null
  private attempt = 0
  private stopped = false
  /** A refusal that can only repeat: the reconnect loop stops for it. */
  private fatal = false
  private readonly connectSocket: (url: string) => SocketLike
  private readonly schedule: (fn: () => void, ms: number) => () => void

  constructor(private readonly options: SignalingClientOptions) {
    this.connectSocket = options.connect ?? defaultConnect
    this.schedule = options.schedule ?? defaultSchedule
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): SignalingSnapshot => this.snapshot

  private update(patch: Partial<SignalingSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) listener()
  }

  start(): void {
    void this.connect()
  }

  /** Send, if the socket is open. Signaling that cannot go now is not queued:
   *  the mesh re-greets on rejoin, and a stale offer replayed later would be
   *  judged against state it was not made for. */
  send = (msg: ClientMessage): void => {
    if (this.socket?.readyState === 1) this.socket.send(JSON.stringify(msg))
  }

  onRtc = (handler: RtcHandler): (() => void) => {
    this.rtcHandlers.add(handler)
    return () => {
      this.rtcHandlers.delete(handler)
    }
  }

  requestDevicePairing = (): void => this.send({ t: 'device-pair' })
  revokeDevice = (id: string): void => this.send({ t: 'device-revoke', id })
  clearDeviceToken = (): void => this.update({ deviceToken: null })

  /** Leave on purpose: the room is told at once, rather than holding our place
   *  for the reconnect grace period, and our paired devices go with us. */
  leave(): void {
    this.send({ t: 'leave' })
    this.stop()
  }

  stop(): void {
    this.stopped = true
    this.cancelRetry?.()
    this.cancelRetry = null
    const socket = this.socket
    this.socket = null
    if (!socket) return
    if (socketTeardown(socket.readyState) === 'close-on-open') {
      // Still connecting (StrictMode's dev double-mount lands here every load):
      // aborting the handshake logs a browser warning, so let it complete and
      // close immediately. The replaced onopen also means a stopped socket
      // never sends its join.
      socket.onopen = () => socket.close()
      socket.onmessage = null
      socket.onclose = null
    } else {
      socket.close()
    }
  }

  private async connect(): Promise<void> {
    let token: string
    try {
      token = typeof this.options.token === 'string' ? this.options.token : await this.options.token()
    } catch (cause) {
      // The host's token endpoint failing is an outage like any other: back off
      // and ask again, rather than leaving a dead call on screen.
      if (this.stopped) return
      console.warn('could not get a join token:', cause)
      this.retry()
      return
    }
    if (this.stopped) return
    const socket = this.connectSocket(this.options.url)
    this.socket = socket
    socket.onopen = () => {
      const join: ClientMessage = { t: 'join', token }
      if (this.options.room !== undefined) join.room = this.options.room
      socket.send(JSON.stringify(join))
    }
    socket.onmessage = (event) => {
      let packet: ServerPacket
      try {
        packet = JSON.parse(String(event.data)) as ServerPacket
      } catch {
        return
      }
      this.handle(packet)
    }
    socket.onclose = () => {
      if (this.socket !== socket) return
      this.socket = null
      if (this.stopped || this.fatal) return
      this.retry()
    }
  }

  private retry() {
    // Anything that is not a refusal — Wi-Fi blip, server restart, backpressure
    // cut — is retried with exponential backoff.
    this.update({ status: 'reconnecting' })
    this.cancelRetry = this.schedule(() => {
      this.cancelRetry = null
      if (!this.stopped && !this.fatal) void this.connect()
    }, reconnectDelay(this.attempt++))
  }

  private handle(packet: ServerPacket) {
    switch (packet.t) {
      case 'init': {
        // Before anything is trusted. An incompatible server is refused here,
        // once and legibly, rather than misread message by message (dndtable#80).
        const refusal = wireRefusal(packet.wire)
        if (refusal !== null) {
          this.fatal = true
          this.update({ status: 'error', error: refusal, errorCode: null })
          return
        }
        this.attempt = 0 // the join went through — future drops back off afresh
        const first = this.snapshot.selfId === null
        this.update({
          status: 'joined',
          error: null,
          errorCode: null,
          selfId: packet.selfId,
          room: packet.room,
          peers: packet.peers,
          devices: packet.devices,
          iceServers: packet.iceServers,
          ...(first ? { initialPeers: packet.peers.map((peer) => peer.id) } : {}),
        })
        return
      }
      case 'error':
        // Read the CODE, never the prose (dndtable#225). A throttle is
        // temporary: leaving `fatal` false lets onclose back off and rejoin.
        if (isRetryableError(packet.code)) return
        this.fatal = true
        this.update({ status: 'error', error: packet.message, errorCode: packet.code ?? null })
        return
      case 'rtc':
        for (const handler of this.rtcHandlers) handler(packet.from, packet.data)
        return
      case 'peer':
        this.update({ peers: upsert(this.snapshot.peers, packet.peer) })
        return
      case 'leave':
        this.update({ peers: this.snapshot.peers.filter((peer) => peer.id !== packet.id) })
        return
      case 'device':
        this.update({ devices: upsert(this.snapshot.devices, packet.device) })
        return
      case 'device-gone':
        this.update({ devices: this.snapshot.devices.filter((device) => device.id !== packet.id) })
        return
      case 'device-token':
        this.update({ deviceToken: { token: packet.token, expiresAt: packet.expiresAt } })
        return
    }
  }
}
