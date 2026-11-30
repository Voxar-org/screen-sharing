/**
 * The WebRTC negotiation core shared by MediaSession (a person in a call) and
 * DeviceSession (a paired remote camera): peer bookkeeping, perfect negotiation with a
 * strictly serialized signal chain, trickle-candidate queueing, hello/bye
 * connection replacement, and the ICE watchdog escalation. Media capture,
 * tracks, and UI state live in the callers — this class only moves signals
 * and connections. The pc is injectable so the state machine is testable
 * without a browser.
 */

import { isRtcPayload } from '@screen-sharing/protocol'

export type SignalPayload =
  | { kind: 'desc'; description: { type: RTCSdpType; sdp?: string } }
  | { kind: 'ice'; candidate: RTCIceCandidateInit }
  | { kind: 'hello' }
  | { kind: 'bye' }

const MESH_KINDS = new Set(['desc', 'ice', 'hello', 'bye'])

/** Takes `unknown` on purpose: the payload comes off the wire from another
    participant, so "is it even an object" is this function's first question and
    not the caller's. A peer sending null must be a no-op, never a throw inside
    the socket's message handler (dndtable#43). */
export function isMeshSignal(data: unknown): data is SignalPayload {
  if (!isRtcPayload(data)) return false
  const kind = data.kind
  return typeof kind === 'string' && MESH_KINDS.has(kind)
}

/** The slice of RTCPeerConnection the mesh drives. Event-handler slots are
    typed `never` so both real pcs and richer fakes satisfy the interface;
    the mesh assigns handlers with its own narrower event shapes. */
export interface PcLike {
  localDescription: { toJSON(): unknown } | null
  remoteDescription: object | null
  signalingState: RTCSignalingState
  connectionState: RTCPeerConnectionState
  onnegotiationneeded: ((ev: never) => unknown) | null
  onicecandidate: ((ev: never) => unknown) | null
  onconnectionstatechange: ((ev: never) => unknown) | null
  setLocalDescription(): Promise<void>
  setRemoteDescription(description: { type: RTCSdpType; sdp?: string }): Promise<void>
  addIceCandidate(candidate: RTCIceCandidateInit): Promise<void>
  restartIce(): void
  close(): void
}

export interface PeerMeshDeps<TPc extends PcLike> {
  selfId: string
  createPc: () => TPc
  sendSignal: (to: string, payload: SignalPayload) => void
  /** Attach local tracks/transceivers and per-pc handlers (ontrack) to a new peer. */
  populatePeer: (peerId: string, pc: TPc) => void
  /** Our description just went out — the moment to (re)announce feed metadata. */
  onDescriptionSent: (peerId: string) => void
  /** The peer is gone (bye, replacement, failure); release per-peer state. */
  onPeerDropped: (peerId: string) => void
  /** A signal could not be processed, and it was not an expected refusal.
   *
   * Every signal runs inside one serialized promise chain whose rejection must
   * be caught -- an unhandled one breaks the ordering docs/media-lessons.md requires
   * (docs/media-lessons.md, "processed strictly in order"). Catching it is
   * therefore load-bearing and cannot simply be removed; reporting it is what
   * was missing. Without this, `addIceCandidate failed` -- raised deliberately
   * to distinguish a real fault from a candidate for an offer we ignored --
   * was discarded one frame later and had no observable effect at all (dndtable#232). */
  onSignalFault: (peerId: string, kind: string, cause: unknown) => void
  /** The ICE watchdog gave up on a connection and replaced it, for the Nth time.
   *
   * Separate from `onPeerDropped`, which fires for every drop including an
   * ordinary leave — logging those would be noise. This fires only on the
   * pathological path, and carries the count because ONE replacement is the
   * design working and fourteen is a loop nobody can see (dndtable#298).
   *
   * The count is per PEER, not per connection: the escalation ladder lives on
   * the meta, and replacing the connection builds fresh meta, so the ladder
   * resets itself every time it fires. A counter that survives replacement is
   * what makes the loop visible. */
  onPeerReplaced: (peerId: string, attempt: number) => void
  /** A peer the watchdog has given up on, after `MAX_REPLACEMENTS` tries.
   *
   * Fires ONCE per peer, not once per tick: it is a state change, and a
   * callback that repeated every second would be the silent churn wearing a
   * different hat. Clearing happens by the peer connecting or leaving.
   *
   * Separate from `onPeerReplaced` because they say opposite things. A
   * replacement is the watchdog WORKING; this is the watchdog stopping, and
   * only this one is a person's problem — their tile will stay blank, and
   * nothing else in the room is wrong (dndtable#298). */
  onPeerUnreachable?: (peerId: string, attempts: number) => void
  /** A peer reported unreachable no longer is: it connected after all, or it
   *  left. Fires once per report, so an owner can withdraw what it showed. */
  onUnreachableCleared?: (peerId: string) => void
  /** Drive `watchdogTick` from inside the mesh, for an owner that has no tick
   *  of its own. Given a function to call periodically, return a canceller.
   *
   *  MediaSession already ticks every mesh it owns from its
   *  once-a-second stats loop and passes nothing here, so its behaviour is
   *  unchanged. The paired device's session had no loop at all and therefore no
   *  watchdog: a connection whose ICE gathering wedged stayed wedged until
   *  somebody reloaded the page, on a device whose holder has no console and
   *  is not told to (dndtable#308).
   *
   *  Injected rather than a bare interval so the cadence is testable without
   *  timers — a watchdog is the code that only runs when something has already
   *  gone wrong, which is exactly the code a green suite never reaches. */
  startWatchdog?: (tick: () => void) => () => void
}

interface PeerMeta {
  /** Perfect negotiation role: the polite side yields on offer collisions. */
  polite: boolean
  makingOffer: boolean
  ignoreOffer: boolean
  /** Trickle candidates that arrived before the remote description. */
  pendingCandidates: RTCIceCandidateInit[]
  /** Consecutive watchdog ticks spent not connected. */
  iceStuckTicks: number
  /** ICE restarts attempted on this pc without reaching connected. */
  iceRestarts: number
}

/**
 * How many times the watchdog replaces one peer's connection before giving up.
 *
 * Picked in the register of the ladder it caps -- `iceStuckTicks >= 3` and
 * `iceRestarts >= 2` sit in the same function -- rather than asked of dndtable's
 * owner, who was right that this is not his call.
 *
 * Each replacement costs at least 3 stuck ticks x 2 restarts = ~6 seconds, so
 * four is roughly 24 seconds of a peer failing to connect before the tile says
 * so. The evidence that any finite cap beats none is dndtable#298's measurement: ELEVEN
 * replacements of one peer inside a single test run, fourteen connections on the
 * page, and the eleventh no more connected than the first.
 *
 * The number is a judgement; the ceiling is not. An uncapped retry that never
 * reports is the failure -- it burns a core and shows a person nothing.
 */
export const MAX_REPLACEMENTS = 4

export class PeerMesh<TPc extends PcLike> {
  private peers = new Map<string, { pc: TPc; meta: PeerMeta }>()
  // Signaling MUST be processed strictly in order: processing awaits inside,
  // and letting a later message (e.g. a re-offer) start while an earlier one
  // (its answer) is still being applied corrupts the negotiation state
  // machine — the collision detector then discards valid offers.
  private chain = Promise.resolve()

  /** Replacements per peer id, surviving the connections they replace. */
  private readonly replacements = new Map<string, number>()
  /** Peers already reported unreachable, so the report fires once. */
  private readonly givenUp = new Set<string>()
  private stopWatchdog: (() => void) | null = null

  constructor(private deps: PeerMeshDeps<TPc>) {
    this.stopWatchdog = deps.startWatchdog?.(() => this.watchdogTick()) ?? null
  }

  get(peerId: string): TPc | undefined {
    return this.peers.get(peerId)?.pc
  }

  ids(): string[] {
    return [...this.peers.keys()]
  }

  entries(): Array<[string, TPc]> {
    return [...this.peers].map(([peerId, { pc }]) => [peerId, pc])
  }

  ensurePeer(peerId: string): TPc {
    const existing = this.peers.get(peerId)
    if (existing) return existing.pc
    const pc = this.deps.createPc()
    const meta: PeerMeta = {
      // Deterministic and opposite on the two ends.
      polite: this.deps.selfId < peerId,
      makingOffer: false,
      ignoreOffer: false,
      pendingCandidates: [],
      iceStuckTicks: 0,
      iceRestarts: 0,
    }
    this.peers.set(peerId, { pc, meta })
    this.deps.populatePeer(peerId, pc)

    pc.onnegotiationneeded = async () => {
      try {
        meta.makingOffer = true
        await pc.setLocalDescription()
        this.deps.sendSignal(peerId, {
          kind: 'desc',
          description: pc.localDescription!.toJSON() as { type: RTCSdpType; sdp?: string },
        })
        this.deps.onDescriptionSent(peerId)
      } catch {
        // Negotiation aborted (e.g. peer closed mid-offer); the next
        // negotiationneeded event retries.
      } finally {
        meta.makingOffer = false
      }
    }
    const onIce = (e: { candidate: { toJSON(): RTCIceCandidateInit } | null }) => {
      if (e.candidate) {
        this.deps.sendSignal(peerId, { kind: 'ice', candidate: e.candidate.toJSON() })
      }
    }
    pc.onicecandidate = onIce
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.close(peerId)
      }
    }
    return pc
  }

  /** Make (or refresh) contact: create the peer and ask the other side to
      drop any stale connection to us and negotiate fresh. */
  greet(peerId: string): void {
    this.ensurePeer(peerId)
    this.deps.sendSignal(peerId, { kind: 'hello' })
  }

  /** The peer left: close its connection and forget its outage history, so
      the same person rejoining starts with the full escalation ladder. */
  drop(peerId: string): void {
    this.close(peerId)
    this.replacements.delete(peerId)
    this.clearGivenUp(peerId)
  }

  /** Close the connection but keep the peer's escalation history: a failed
      connection, a restarted session or the watchdog's own replacement is
      the same outage continuing, and the cap must still hold across it. */
  private close(peerId: string): void {
    const peer = this.peers.get(peerId)
    if (!peer) return
    peer.pc.close()
    this.peers.delete(peerId)
    this.deps.onPeerDropped(peerId)
  }

  private clearGivenUp(peerId: string): void {
    if (this.givenUp.delete(peerId)) this.deps.onUnreachableCleared?.(peerId)
  }

  /** Tell peers to drop their connection to us and close everything: a
      successor session must get fresh peers, not offers applied to our
      half-dead ones. Skips onPeerDropped — the owner is going away whole. */
  shutdown(): void {
    // Before the peers go: a mesh that keeps ticking after shutdown holds a
    // timer alive against a session that is gone.
    this.stopWatchdog?.()
    this.stopWatchdog = null
    for (const peerId of this.peers.keys()) {
      this.deps.sendSignal(peerId, { kind: 'bye' })
    }
    for (const { pc } of this.peers.values()) pc.close()
    this.peers.clear()
  }

  handleSignal(from: string, payload: SignalPayload): void {
    this.chain = this.chain
      .then(() => this.process(from, payload))
      .catch((cause: unknown) => {
        // The catch is load-bearing and stays: all signalling runs through this
        // one chain, and an unhandled rejection breaks the strict ordering that
        // a re-offer judged against half-applied state depends on
        // (docs/media-lessons.md). What changed is that it reports rather than
        // swallows -- `addIceCandidate failed` is raised deliberately to mark a
        // real fault, and it used to vanish here one frame later (dndtable#232).
        try {
          this.deps.onSignalFault(from, payload.kind, cause)
        } catch {
          // The reporter itself failed, so there is nowhere left to report to.
          // Swallowed on purpose and bounded to the reporting call rather than
          // the whole signal: the chain surviving matters more than this
          // second-order failure being seen, because losing ordering wedges
          // negotiation for every peer.
        }
      })
  }

  private async process(from: string, payload: SignalPayload): Promise<void> {
    switch (payload.kind) {
      case 'hello':
        // The peer's session (re)started: whatever connection we hold for it
        // is stale. Reconnect; perfect negotiation absorbs the offer glare.
        this.close(from)
        this.ensurePeer(from)
        return
      case 'bye':
        this.drop(from)
        return
    }

    // A new offer for a dead connection means the peer restarted: start clean.
    if (payload.kind === 'desc' && payload.description.type === 'offer') {
      const existing = this.peers.get(from)
      if (existing && ['failed', 'closed'].includes(existing.pc.connectionState)) {
        this.close(from)
      }
    }

    // Perfect negotiation (https://w3c.github.io/webrtc-pc/#perfect-negotiation-example)
    const pc = this.ensurePeer(from)
    const meta = this.peers.get(from)!.meta
    if (payload.kind === 'desc') {
      const description = payload.description
      // An answer is only meaningful while a local offer is outstanding, and
      // this is where glare lands: the polite side rolls its offer back to
      // accept a colliding one, and the answer to the now-dead offer arrives
      // afterwards, at `stable`. A real connection REFUSES that —
      // "Failed to set remote answer sdp: Called in wrong state: stable" — and
      // nothing retries, so the peer never gets a remote description, never
      // fires a track, and never registers a feed. The page then shows one
      // healthy tile and no second one, because VideoTiles renders per feed.
      //
      // Dropped rather than reported as a fault: a stale answer is the expected
      // aftermath of a collision this code handles correctly, not a failure.
      // The W3C perfect-negotiation example guards only offers, because it
      // assumes no description outlives the negotiation that produced it (dndtable#298).
      if (description.type === 'answer' && pc.signalingState !== 'have-local-offer') return
      const collision =
        description.type === 'offer' && (meta.makingOffer || pc.signalingState !== 'stable')
      meta.ignoreOffer = !meta.polite && collision
      if (meta.ignoreOffer) return
      await pc.setRemoteDescription(description)
      await this.flushCandidates(pc, meta)
      if (description.type === 'offer') {
        await pc.setLocalDescription()
        this.deps.sendSignal(from, {
          kind: 'desc',
          description: pc.localDescription!.toJSON() as { type: RTCSdpType; sdp?: string },
        })
        this.deps.onDescriptionSent(from)
      }
    } else {
      // Trickle candidates can outrun the offer/answer exchange (they do on
      // a LAN); adding them before a remote description exists throws and
      // losing them can wedge ICE entirely. Queue and flush instead.
      if (pc.remoteDescription === null) {
        meta.pendingCandidates.push(payload.candidate)
        return
      }
      try {
        await pc.addIceCandidate(payload.candidate)
      } catch {
        // Candidates for an ignored offer are expected to fail; drop them.
        if (!meta.ignoreOffer) throw new Error('addIceCandidate failed')
      }
    }
  }

  private async flushCandidates(pc: TPc, meta: PeerMeta): Promise<void> {
    const queued = meta.pendingCandidates.splice(0)
    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(candidate)
      } catch {
        // A rollback can invalidate queued candidates; the peer re-trickles.
      }
    }
  }

  /** Call ~once a second. Chromium's ICE gatherer can wedge permanently after
      an implicit rollback (negotiation completes, zero candidates ever emit —
      restartIce does NOT recover it), and networks change mid-session.
      Escalation: after ~3 stuck ticks, one restartIce; if still stuck,
      replace the whole connection via the hello handshake. */
  watchdogTick(): void {
    for (const [peerId, { pc, meta }] of [...this.peers]) {
      const state = pc.connectionState
      if (state === 'connected') {
        meta.iceStuckTicks = 0
        meta.iceRestarts = 0
        // A peer that connects has un-given-up: the counters reset with it, so
        // a later wedge gets the full ladder again rather than being refused on
        // the strength of an outage that is over.
        this.replacements.delete(peerId)
        this.clearGivenUp(peerId)
      } else if (state === 'new' || state === 'connecting' || state === 'disconnected') {
        if (++meta.iceStuckTicks >= 3) {
          meta.iceStuckTicks = 0
          if (++meta.iceRestarts >= 2) {
            // Counted on the peer id, which outlives the connection the meta is
            // attached to. Without it nothing distinguishes a watchdog doing its
            // job once from one replacing the same peer for the length of a
            // 30-second wait, in silence (dndtable#298).
            const attempt = (this.replacements.get(peerId) ?? 0) + 1
            if (attempt > MAX_REPLACEMENTS) {
              // Stop, and SAY so. Eleven replacements of one peer were measured
              // in a single test run (dndtable#298) and the twelfth would not have
              // helped either: past this point the mesh is spending a core on a
              // connection that is not coming back, and the person is looking
              // at a blank tile with nothing to explain it.
              if (!this.givenUp.has(peerId)) {
                this.givenUp.add(peerId)
                this.deps.onPeerUnreachable?.(peerId, attempt - 1)
              }
              continue
            }
            this.replacements.set(peerId, attempt)
            this.close(peerId)
            this.greet(peerId)
            this.deps.onPeerReplaced(peerId, attempt)
          } else {
            pc.restartIce()
          }
        }
      }
    }
  }
}
