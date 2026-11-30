import { isWireCompatible, WIRE_VERSION, type DeviceClientMessage, type DevicePacket, type IceServerConfig } from '@screen-sharing/protocol'
import type { SocketLike } from './socket.js'
import type { KeyValueStorage } from './storage.js'

/** 'rejected': the pairing is spent, revoked or expired — only a fresh code
 *  helps. 'incompatible': the server speaks another protocol version — a
 *  reload (after the deploy settles) helps, and the pairing is kept.
 *  'displaced': another page holding this pairing came online and took its
 *  place — the pairing is kept, for that page. */
export type LinkState = 'connecting' | 'online' | 'reconnecting' | 'rejected' | 'incompatible' | 'displaced'

export interface LinkEvents {
  onState: (state: LinkState) => void
  /** Pairing succeeded; the page should move to the credential URL. */
  onPaired: (deviceId: string) => void
  onInit: (init: {
    deviceId: string
    ownerId: string
    peers: string[]
    iceServers: IceServerConfig[]
  }) => void
  onPeer: (id: string) => void
  onLeave: (id: string) => void
  onRtc: (from: string, data: unknown) => void
}

export interface DeviceLinkDeps {
  /** A fresh socket per attempt; the link wires the handlers. */
  connect: () => SocketLike
  storage: KeyValueStorage
  /** Human-readable device label sent when claiming (e.g. "iPhone"). */
  label: string
  /** Injectable timer; returns a cancel function. Defaults to setTimeout. */
  schedule?: (fn: () => void, ms: number) => () => void
}

interface Credential {
  deviceId: string
  secret: string
}

export function credStorageKey(deviceId: string): string {
  return `screen-sharing:device-cred:${deviceId}`
}

const BACKOFF_BASE_MS = 1000
const BACKOFF_CAP_MS = 15_000

function defaultSchedule(fn: () => void, ms: number): () => void {
  const timer = setTimeout(fn, ms)
  return () => clearTimeout(timer)
}

/**
 * The remote-camera page's connection state machine: claim a pairing token
 * once, persist the issued credential, authenticate with it thereafter, and
 * reconnect with backoff — except when the server rejects us, which means
 * the pairing is spent/revoked/expired and retrying can never succeed.
 */
export class DeviceLink {
  private socket: SocketLike | null = null
  private credential: Credential | null = null
  private state: LinkState = 'connecting'
  private attempts = 0
  private cancelRetry: (() => void) | null = null
  private stopped = false
  private schedule: (fn: () => void, ms: number) => () => void

  constructor(
    private deps: DeviceLinkDeps,
    private events: LinkEvents,
    private origin: { token: string | null; deviceId: string | null },
  ) {
    this.schedule = deps.schedule ?? defaultSchedule
    if (origin.deviceId) {
      try {
        const raw = deps.storage.getItem(credStorageKey(origin.deviceId))
        this.credential = raw ? (JSON.parse(raw) as Credential) : null
      } catch {
        this.credential = null
      }
    }
  }

  start(): void {
    if (this.stopped) return
    if (!this.credential && !this.origin.token) {
      // Nothing to claim and nothing to authenticate with — a stale URL.
      this.setState('rejected')
      return
    }
    const socket = this.deps.connect()
    this.socket = socket
    socket.onopen = () => {
      if (this.credential) {
        this.push({ t: 'device-auth', ...this.credential })
      } else {
        this.push({ t: 'device-claim', token: this.origin.token!, label: this.deps.label })
        // The token is single-use: spent now, whatever happens next.
        this.origin.token = null
      }
    }
    socket.onmessage = (raw) => this.handlePacket(raw)
    socket.onclose = () => {
      if (this.stopped || this.socket !== socket) return
      if (this.state === 'rejected' || this.state === 'incompatible' || this.state === 'displaced') return
      if (!this.credential) {
        // Claiming died before a credential arrived; the token is spent.
        this.setState('rejected')
        return
      }
      this.setState('reconnecting')
      const delay = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** this.attempts)
      this.attempts += 1
      this.cancelRetry = this.schedule(() => this.start(), delay)
    }
  }

  send(msg: DeviceClientMessage): void {
    this.push(msg)
  }

  /**
   * Say goodbye, then stop.
   *
   * The order is the point. `stop()` closes the socket, so a goodbye sent after
   * it never reaches the wire and the phone simply vanishes — which is a
   * different event: dndtable's owner's answer on dndtable#209 is that a silent disappearance is
   * "very likely just having a connection issue", and other clients correctly
   * hold the tile for it. This is the deliberate stop that a vanish is not.
   *
   * With no live socket nothing is sent, which is right rather than a gap:
   * there is nobody to tell, and the button exists while reconnecting too.
   */
  leave(): void {
    this.push({ t: 'device-leave' })
    this.stop()
  }

  stop(): void {
    this.stopped = true
    this.cancelRetry?.()
    this.cancelRetry = null
    this.socket?.close()
    this.socket = null
  }

  /** Send if open. The leave button is on screen while reconnecting, and a
   *  WebSocket throws if sent to before it opens; with no open socket there is
   *  nobody to tell. */
  private push(msg: DeviceClientMessage): void {
    if (this.socket?.readyState === 1) this.socket.send(JSON.stringify(msg))
  }

  private setState(state: LinkState): void {
    this.state = state
    this.events.onState(state)
  }

  private handlePacket(raw: string): void {
    let packet: DevicePacket
    try {
      packet = JSON.parse(raw)
    } catch {
      return
    }
    switch (packet.t) {
      case 'device-paired': {
        this.credential = { deviceId: packet.deviceId, secret: packet.secret }
        this.deps.storage.setItem(
          credStorageKey(packet.deviceId),
          JSON.stringify(this.credential),
        )
        this.events.onPaired(packet.deviceId)
        return
      }
      case 'device-init':
        // Before anything is trusted (dndtable#80). Not 'rejected': that state
        // erases nothing here, but it tells the person to re-pair, which would
        // be wrong — a mismatch is a deploy in progress or a stale page.
        if (!isWireCompatible(packet.wire, WIRE_VERSION)) {
          this.setState('incompatible')
          return
        }
        this.attempts = 0
        this.setState('online')
        this.events.onInit({
          deviceId: packet.deviceId,
          ownerId: packet.ownerId,
          peers: packet.peers,
          iceServers: packet.iceServers,
        })
        return
      case 'error':
        // Another page holding the same pairing took the seat. Terminal for
        // this page, but the pairing is good: erasing the credential would
        // unpair the phone under the page now live, and reconnecting would
        // take the seat back from it, for as long as both are open.
        if (packet.code === 'seat-taken') {
          this.setState('displaced')
          return
        }
        // Any other server error on a device socket is terminal for this
        // pairing (bad/spent token, revoked or expired credential, full room).
        //
        // Deliberately NOT keyed on `isRetryableError(packet.code)`, though the
        // codes now exist and the branch reads as an obvious place for one
        // (dndtable#225). Two reasons, either sufficient. Spec dndtable#26
        // §two-connection-kinds-one-endpoint states this outright — "Any server
        // `error` on a device socket is terminal — the credential is erased" —
        // and changing that is the owner's call, not this change's. And it
        // would be unreachable anyway: a device socket only ever receives
        // 'pairing-failed', 'pairing-revoked', 'room-full', 'not-a-member' (a
        // refused origin) or 'protocol' (server/src/signaling.ts), and every
        // one of those is non-retryable. The throttle that motivates the code
        // lives in handleJoin, which a device never reaches.
        if (this.credential) {
          this.deps.storage.removeItem(credStorageKey(this.credential.deviceId))
          this.credential = null
        }
        this.setState('rejected')
        return
      case 'peer':
        this.events.onPeer(packet.id)
        return
      case 'leave':
        this.events.onLeave(packet.id)
        return
      case 'rtc':
        this.events.onRtc(packet.from, packet.data)
        return
    }
  }
}
