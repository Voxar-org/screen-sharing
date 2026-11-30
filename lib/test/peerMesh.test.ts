import { describe, expect, test } from 'vitest'
import { isMeshSignal, PeerMesh, type SignalPayload, MAX_REPLACEMENTS } from '../src/peerMesh.js'

/** Scriptable stand-in for RTCPeerConnection; negotiation is simulated by the
    tests flipping states and resolving gates, never by real SDP. */
class FakePc {
  localDescription: { toJSON(): unknown } | null = null
  remoteDescription: { type: string } | null = null
  signalingState: RTCSignalingState = 'stable'
  connectionState: RTCPeerConnectionState = 'new'
  onnegotiationneeded: ((ev: never) => unknown) | null = null
  onicecandidate: ((ev: never) => unknown) | null = null
  onconnectionstatechange: ((ev: never) => unknown) | null = null

  calls: string[] = []
  addedCandidates: RTCIceCandidateInit[] = []
  closed = false
  /** When set, setRemoteDescription blocks until the gate resolves. */
  remoteGate: Promise<void> | null = null

  async setLocalDescription(): Promise<void> {
    this.calls.push('setLocalDescription')
    const type = this.remoteDescription?.type === 'offer' ? 'answer' : 'offer'
    this.localDescription = { toJSON: () => ({ type }) }
    if (type === 'offer') this.signalingState = 'have-local-offer'
  }

  async setRemoteDescription(description: { type: string }): Promise<void> {
    this.calls.push(`setRemoteDescription:${description.type}`)
    if (this.remoteGate) await this.remoteGate
    // A real connection REFUSES an answer unless a local offer is outstanding:
    // "Failed to set remote answer sdp: Called in wrong state: stable". Modelled
    // because this fake used to accept anything, so the one fault that reaches
    // production here could not be written down (dndtable#298).
    if (description.type === 'answer' && this.signalingState !== 'have-local-offer') {
      throw new DOMException(
        `Failed to execute 'setRemoteDescription' on 'RTCPeerConnection': ` +
          `Failed to set remote answer sdp: Called in wrong state: ${this.signalingState}`,
        'InvalidStateError',
      )
    }
    this.remoteDescription = description
    this.signalingState = description.type === 'offer' ? 'have-remote-offer' : 'stable'
  }

  /** Set to make the next addIceCandidate reject, the way a stale or malformed
   *  candidate does against a real connection. */
  iceRejects = false

  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    this.calls.push('addIceCandidate')
    if (this.iceRejects) throw new Error('InvalidStateError')
    this.addedCandidates.push(candidate)
  }

  restartIce(): void {
    this.calls.push('restartIce')
  }

  close(): void {
    this.closed = true
    this.calls.push('close')
  }
}

interface Harness {
  mesh: PeerMesh<FakePc>
  pcs: FakePc[]
  sent: Array<{ to: string; payload: SignalPayload }>
  populated: string[]
  described: string[]
  dropped: string[]
  faults?: { peerId: string; kind: string; cause: unknown }[]
  replaced: { peerId: string; attempt: number }[]
  gaveUp: { peerId: string; attempts: number }[]
  cleared: string[]
}

function makeMesh(selfId: string): Harness {
  const h: Partial<Harness> & { pcs: FakePc[] } = {
    pcs: [],
    sent: [],
    populated: [],
    described: [],
    dropped: [],
    faults: [],
    replaced: [],
    gaveUp: [],
    cleared: [],
  }
  h.mesh = new PeerMesh<FakePc>({
    selfId,
    createPc: () => {
      const pc = new FakePc()
      h.pcs.push(pc)
      return pc
    },
    sendSignal: (to, payload) => h.sent!.push({ to, payload }),
    populatePeer: (peerId) => h.populated!.push(peerId),
    onDescriptionSent: (peerId) => h.described!.push(peerId),
    onPeerDropped: (peerId) => h.dropped!.push(peerId),
    onSignalFault: (peerId, kind, cause) => h.faults!.push({ peerId, kind, cause }),
    onPeerReplaced: (peerId, attempt) => h.replaced!.push({ peerId, attempt }),
    onPeerUnreachable: (peerId, attempts) => h.gaveUp!.push({ peerId, attempts }),
    onUnreachableCleared: (peerId) => h.cleared!.push(peerId),
  })
  return h as Harness
}

const offer: SignalPayload = { kind: 'desc', description: { type: 'offer', sdp: 'x' } }
const answer: SignalPayload = { kind: 'desc', description: { type: 'answer', sdp: 'x' } }
const ice = (n: number): SignalPayload => ({ kind: 'ice', candidate: { candidate: `c${n}` } })

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe('PeerMesh basics', () => {
  test('isMeshSignal recognizes only mesh kinds', () => {
    expect(isMeshSignal({ kind: 'desc' })).toBe(true)
    expect(isMeshSignal({ kind: 'ice' })).toBe(true)
    expect(isMeshSignal({ kind: 'hello' })).toBe(true)
    expect(isMeshSignal({ kind: 'bye' })).toBe(true)
    expect(isMeshSignal({ kind: 'feeds' })).toBe(false)
    expect(isMeshSignal({})).toBe(false)
  })

  /** The payload arrives from another participant via the server, which does
      not parse signaling. A peer that sends `null` must be a no-op here, not a
      TypeError thrown inside the socket's onmessage handler — see dndtable#43. */
  test('isMeshSignal rejects a payload that is not an object, without throwing', () => {
    for (const payload of [null, undefined, 42, 'desc', true, ['desc']]) {
      expect(isMeshSignal(payload)).toBe(false)
    }
  })

  /** the hard-won lesson (docs/media-lessons.md) "WebRTC signaling must be processed strictly
      in order": one serialized chain, and a rejection nobody catches wedges
      negotiation permanently. A payload that passes isMeshSignal but throws
      inside process — 'desc' with no description — must not be able to do
      that. Characterizing the existing `.catch` so a refactor cannot quietly
      remove it. */
  test('a signal that throws mid-process leaves the chain usable', async () => {
    const h = makeMesh('me')
    const malformed = { kind: 'desc' } as unknown as SignalPayload
    h.mesh.handleSignal('a', malformed)
    await tick()
    h.mesh.handleSignal('a', offer)
    await tick()
    expect(h.pcs[0].calls).toContain('setRemoteDescription:offer')
    expect(h.sent.map((s) => s.to)).toEqual(['a'])
  })

  test('ensurePeer creates once and populates', () => {
    const h = makeMesh('me')
    const pc = h.mesh.ensurePeer('a')
    expect(h.mesh.ensurePeer('a')).toBe(pc)
    expect(h.pcs.length).toBe(1)
    expect(h.populated).toEqual(['a'])
  })

  test('greet creates the peer and says hello', () => {
    const h = makeMesh('me')
    h.mesh.greet('a')
    expect(h.pcs.length).toBe(1)
    expect(h.sent).toEqual([{ to: 'a', payload: { kind: 'hello' } }])
  })

  test('negotiationneeded sends our description and announces it', async () => {
    const h = makeMesh('me')
    const pc = h.mesh.ensurePeer('a')
    await pc.onnegotiationneeded!(undefined as never)
    expect(h.sent[0].to).toBe('a')
    expect(h.sent[0].payload).toEqual({ kind: 'desc', description: { type: 'offer' } })
    expect(h.described).toEqual(['a'])
  })

  test('gathered candidates are trickled to the peer', () => {
    const h = makeMesh('me')
    const pc = h.mesh.ensurePeer('a')
    const candidate = { toJSON: () => ({ candidate: 'c1' }) }
    pc.onicecandidate!({ candidate } as never)
    pc.onicecandidate!({ candidate: null } as never)
    expect(h.sent).toEqual([{ to: 'a', payload: { kind: 'ice', candidate: { candidate: 'c1' } } }])
  })
})

describe('perfect negotiation', () => {
  test('an incoming offer is answered and the answer announced', async () => {
    const h = makeMesh('me')
    h.mesh.handleSignal('a', offer)
    await tick()
    const pc = h.pcs[0]
    expect(pc.calls).toEqual(['setRemoteDescription:offer', 'setLocalDescription'])
    expect(h.sent).toEqual([{ to: 'a', payload: { kind: 'desc', description: { type: 'answer' } } }])
    expect(h.described).toEqual(['a'])
  })

  test('a stale answer arriving at stable is ignored, not applied (dndtable#298)', async () => {
    // The fault the nightly hit: one healthy tile and no second one. An answer
    // is only meaningful while a local offer is outstanding, and glare produces
    // exactly this — the polite side rolls its offer back to accept a colliding
    // one, and the answer to the dead offer lands afterwards, at stable.
    //
    // Applying it throws InvalidStateError. Nothing retries, so the peer never
    // gets a remote description, never fires a track and never registers a feed
    // — and VideoTiles renders one tile per feed, so the page shows a single
    // healthy tile rather than a broken second one.
    const h = makeMesh('a')
    const pc = h.mesh.ensurePeer('z')
    expect(pc.signalingState).toBe('stable')

    h.mesh.handleSignal('z', answer)
    await tick()

    expect(pc.calls, 'a stale answer must not reach the connection').toEqual([])
    expect(h.faults, 'and it is not a fault to report — it is expected').toEqual([])
  })

  test('an answer IS applied when a local offer is outstanding', async () => {
    // The control for the test above: without this, "ignored" could mean the
    // answer path stopped working altogether and nothing would say so.
    const h = makeMesh('a')
    const pc = h.mesh.ensurePeer('z')
    pc.signalingState = 'have-local-offer'

    h.mesh.handleSignal('z', answer)
    await tick()

    expect(pc.calls).toEqual(['setRemoteDescription:answer'])
    expect(pc.signalingState).toBe('stable')
  })

  test('the impolite side ignores a colliding offer', async () => {
    // selfId 'z' > peer 'a' means we are impolite toward a.
    const h = makeMesh('z')
    const pc = h.mesh.ensurePeer('a')
    pc.signalingState = 'have-local-offer' // mid-negotiation
    h.mesh.handleSignal('a', offer)
    await tick()
    expect(pc.calls).toEqual([])
    expect(h.sent).toEqual([])
  })

  test('the polite side accepts a colliding offer (implicit rollback)', async () => {
    // selfId 'a' < peer 'z' means we are polite toward z.
    const h = makeMesh('a')
    const pc = h.mesh.ensurePeer('z')
    pc.signalingState = 'have-local-offer'
    h.mesh.handleSignal('z', offer)
    await tick()
    expect(pc.calls).toEqual(['setRemoteDescription:offer', 'setLocalDescription'])
  })

  /** @criterion dndtable#27 §the-four-hard-won-lessons-and-where-they-are-enforced
   *
   * A candidate that outruns the description it belongs to is queued and
   * applied afterwards, never dropped — losing candidates can wedge a
   * connection outright.
   */
  test('candidates arriving before the description are queued, then flushed in order', async () => {
    const h = makeMesh('me')
    h.mesh.handleSignal('a', ice(1))
    h.mesh.handleSignal('a', ice(2))
    await tick()
    const pc = h.pcs[0]
    expect(pc.addedCandidates).toEqual([])
    h.mesh.handleSignal('a', offer)
    await tick()
    expect(pc.addedCandidates).toEqual([{ candidate: 'c1' }, { candidate: 'c2' }])
    // Flushed before the answer was created.
    expect(pc.calls).toEqual([
      'setRemoteDescription:offer',
      'addIceCandidate',
      'addIceCandidate',
      'setLocalDescription',
    ])
  })

  test('candidates after the description apply directly', async () => {
    const h = makeMesh('me')
    h.mesh.handleSignal('a', offer)
    h.mesh.handleSignal('a', ice(1))
    await tick()
    expect(h.pcs[0].addedCandidates).toEqual([{ candidate: 'c1' }])
  })

  /** @criterion dndtable#27 §the-four-hard-won-lessons-and-where-they-are-enforced
   *
   * Signalling is processed strictly in order, one at a time. A signal that
   * blocks holds the ones behind it rather than letting a later message be
   * judged against half-applied state.
   */
  test('signals process strictly in order even when one blocks', async () => {
    const h = makeMesh('me')
    let release!: () => void
    const pc = h.mesh.ensurePeer('a')
    pc.remoteGate = new Promise((resolve) => (release = resolve))
    h.mesh.handleSignal('a', offer)
    h.mesh.handleSignal('a', ice(1))
    await tick()
    // The ice signal must wait for the blocked offer processing.
    expect(pc.addedCandidates).toEqual([])
    release()
    await tick()
    await tick()
    expect(pc.addedCandidates).toEqual([{ candidate: 'c1' }])
  })

  test('an offer for a failed connection replaces it first', async () => {
    const h = makeMesh('me')
    const dead = h.mesh.ensurePeer('a')
    dead.connectionState = 'failed'
    h.mesh.handleSignal('a', offer)
    await tick()
    expect(dead.closed).toBe(true)
    expect(h.dropped).toEqual(['a'])
    expect(h.pcs.length).toBe(2)
    expect(h.pcs[1].calls[0]).toBe('setRemoteDescription:offer')
  })
})

describe('hello/bye and lifecycle', () => {
  test('hello replaces any existing connection', async () => {
    const h = makeMesh('me')
    const old = h.mesh.ensurePeer('a')
    h.mesh.handleSignal('a', { kind: 'hello' })
    await tick()
    expect(old.closed).toBe(true)
    expect(h.dropped).toEqual(['a'])
    expect(h.pcs.length).toBe(2)
    expect(h.mesh.get('a')).toBe(h.pcs[1])
  })

  test('bye drops the peer', async () => {
    const h = makeMesh('me')
    const pc = h.mesh.ensurePeer('a')
    h.mesh.handleSignal('a', { kind: 'bye' })
    await tick()
    expect(pc.closed).toBe(true)
    expect(h.mesh.get('a')).toBeUndefined()
    expect(h.dropped).toEqual(['a'])
  })

  test('a connection reaching failed state drops itself', () => {
    const h = makeMesh('me')
    const pc = h.mesh.ensurePeer('a')
    pc.connectionState = 'failed'
    pc.onconnectionstatechange!(undefined as never)
    expect(h.dropped).toEqual(['a'])
    expect(pc.closed).toBe(true)
  })

  test('shutdown says bye to everyone and closes without drop callbacks', () => {
    const h = makeMesh('me')
    const a = h.mesh.ensurePeer('a')
    const b = h.mesh.ensurePeer('b')
    h.mesh.shutdown()
    expect(h.sent).toEqual([
      { to: 'a', payload: { kind: 'bye' } },
      { to: 'b', payload: { kind: 'bye' } },
    ])
    expect(a.closed).toBe(true)
    expect(b.closed).toBe(true)
    expect(h.dropped).toEqual([])
    expect(h.mesh.ids()).toEqual([])
  })

  test('entries exposes live peers for stats', () => {
    const h = makeMesh('me')
    const a = h.mesh.ensurePeer('a')
    expect(h.mesh.entries()).toEqual([['a', a]])
  })
})

/** @criterion dndtable#27 §the-four-hard-won-lessons-and-where-they-are-enforced
 *
 * A connection whose ICE gathering has wedged is escalated rather than nursed:
 * a restart is attempted once, and a connection still stuck after it is
 * replaced. Nothing waits indefinitely for a gatherer that will not recover.
 */
describe('ICE watchdog escalation', () => {
  test('a replaced peer is REPORTED, with a count that survives the replacement (dndtable#298)', () => {
    // The nightly showed fifteen connections for a two-person table — fourteen
    // closed — and nothing in the page's console at all. The watchdog was doing
    // this the whole time with no way to say so: onPeerDropped fires for every
    // drop including an ordinary leave, so it cannot carry "this is
    // pathological" without drowning the normal case.
    //
    // The count matters more than the line. ONE replacement is the design
    // working; fourteen is a loop — and the ladder cannot see it, because
    // replacing the connection builds fresh meta and resets iceRestarts.
    const h = makeMesh('me')
    const stick = (pc: FakePc) => {
      pc.connectionState = 'connecting'
      for (let i = 0; i < 6; i++) h.mesh.watchdogTick()
    }
    stick(h.mesh.ensurePeer('a'))
    expect(h.replaced).toEqual([{ peerId: 'a', attempt: 1 }])

    // The replacement is a fresh pc with fresh meta — the ladder is back at
    // zero, which is why this counter lives on the peer id instead.
    stick(h.pcs[h.pcs.length - 1])
    expect(h.replaced).toEqual([
      { peerId: 'a', attempt: 1 },
      { peerId: 'a', attempt: 2 },
    ])
  })

  /* dndtable's owner on dndtable#298: "I don't understand any of this and I don't see why you
   * can't make an informed decision on it." He was right — the ladder was
   * uncapped, it burned a core replacing a peer that was never coming back, and
   * the player saw a blank tile with nothing to explain it.
   *
   * ELEVEN replacements of one peer were measured inside a single test run, on
   * a page holding fourteen connections. The eleventh was no more connected
   * than the first. */
  test('THE CONTROL: it stops after MAX_REPLACEMENTS and says the peer is unreachable', () => {
    const h = makeMesh('me')
    const stick = (pc: FakePc) => {
      pc.connectionState = 'connecting'
      for (let i = 0; i < 6; i++) h.mesh.watchdogTick()
    }
    let pc = h.mesh.ensurePeer('a')
    // Each round is one replacement; the pc is fresh each time, which is why
    // the counter has to live on the peer id.
    for (let i = 0; i < MAX_REPLACEMENTS; i++) {
      stick(pc)
      pc = h.pcs[h.pcs.length - 1]
    }
    expect(h.replaced.length, 'it replaced more or fewer times than the cap').toBe(MAX_REPLACEMENTS)
    expect(h.gaveUp).toEqual([])

    // One more round of sticking: it must NOT replace again, and must report.
    stick(pc)
    expect(h.replaced.length, 'it replaced past the cap').toBe(MAX_REPLACEMENTS)
    expect(h.gaveUp).toEqual([{ peerId: 'a', attempts: MAX_REPLACEMENTS }])
  })

  test('and it reports ONCE, not every tick it keeps failing', () => {
    // A callback that fired every second would be the silent churn wearing a
    // different hat — the console noise this issue is about, one layer up.
    const h = makeMesh('me')
    let pc = h.mesh.ensurePeer('a')
    for (let i = 0; i < MAX_REPLACEMENTS + 4; i++) {
      pc.connectionState = 'connecting'
      for (let n = 0; n < 6; n++) h.mesh.watchdogTick()
      pc = h.pcs[h.pcs.length - 1]
    }
    expect(h.gaveUp.length, `reported ${h.gaveUp.length} times`).toBe(1)
  })

  test('a peer that connects gets the full ladder again', () => {
    // Giving up is about THIS outage. A peer that recovers and later wedges
    // must not be refused on the strength of one that is over — otherwise a
    // long session degrades permanently after any single bad patch.
    const h = makeMesh('me')
    let pc = h.mesh.ensurePeer('a')
    for (let i = 0; i < MAX_REPLACEMENTS + 1; i++) {
      pc.connectionState = 'connecting'
      for (let n = 0; n < 6; n++) h.mesh.watchdogTick()
      pc = h.pcs[h.pcs.length - 1]
    }
    expect(h.gaveUp.length).toBe(1)

    pc.connectionState = 'connected'
    h.mesh.watchdogTick()
    h.replaced.length = 0
    h.gaveUp.length = 0

    pc.connectionState = 'connecting'
    for (let n = 0; n < 6; n++) h.mesh.watchdogTick()
    expect(h.replaced, 'the ladder did not reset after a successful connection').toEqual([
      { peerId: 'a', attempt: 1 },
    ])
  })

  /** Wedge peer 'a' until the watchdog gives up on it; returns its last pc. */
  function giveUpOn(h: Harness): FakePc {
    let pc = h.mesh.ensurePeer('a')
    for (let i = 0; i < MAX_REPLACEMENTS + 1; i++) {
      pc.connectionState = 'connecting'
      for (let n = 0; n < 6; n++) h.mesh.watchdogTick()
      pc = h.pcs[h.pcs.length - 1]
    }
    expect(h.gaveUp.length).toBe(1)
    return pc
  }

  test('giving up is withdrawn, once, when the peer connects', () => {
    const h = makeMesh('me')
    const pc = giveUpOn(h)
    pc.connectionState = 'connected'
    h.mesh.watchdogTick()
    h.mesh.watchdogTick()
    expect(h.cleared).toEqual(['a'])
  })

  for (const [how, leave] of [
    ['says bye', async (h: Harness) => { h.mesh.handleSignal('a', { kind: 'bye' }); await tick() }],
    ['is dropped by the owner', async (h: Harness) => h.mesh.drop('a')],
  ] as const) {
    test(`a peer that ${how} is no longer given up on, and comes back to the full ladder`, async () => {
      // The outage that made the watchdog stop was that connection's. The
      // same person rejoining later must not inherit it: a new wedge would get
      // neither a replacement nor a report, and their tile would stay blank
      // with nothing to explain it.
      const h = makeMesh('me')
      giveUpOn(h)
      await leave(h)
      expect(h.cleared).toEqual(['a'])
      h.replaced.length = 0
      const pc = h.mesh.ensurePeer('a')
      pc.connectionState = 'connecting'
      for (let n = 0; n < 6; n++) h.mesh.watchdogTick()
      expect(h.replaced).toEqual([{ peerId: 'a', attempt: 1 }])
    })
  }

  test('~3 stuck ticks restart ICE once, then replace the connection', async () => {
    const h = makeMesh('me')
    const pc = h.mesh.ensurePeer('a')
    pc.connectionState = 'connecting'
    h.mesh.watchdogTick()
    h.mesh.watchdogTick()
    expect(pc.calls).toEqual([])
    h.mesh.watchdogTick()
    expect(pc.calls).toEqual(['restartIce'])
    h.mesh.watchdogTick()
    h.mesh.watchdogTick()
    h.mesh.watchdogTick()
    // Second escalation: the pc is unrecoverable — replace it and re-greet.
    expect(pc.closed).toBe(true)
    expect(h.dropped).toEqual(['a'])
    expect(h.pcs.length).toBe(2)
    expect(h.sent).toContainEqual({ to: 'a', payload: { kind: 'hello' } })
  })

  test('reaching connected resets the escalation counters', () => {
    const h = makeMesh('me')
    const pc = h.mesh.ensurePeer('a')
    pc.connectionState = 'connecting'
    h.mesh.watchdogTick()
    h.mesh.watchdogTick()
    pc.connectionState = 'connected'
    h.mesh.watchdogTick()
    pc.connectionState = 'disconnected'
    h.mesh.watchdogTick()
    h.mesh.watchdogTick()
    expect(pc.calls).toEqual([])
    h.mesh.watchdogTick()
    expect(pc.calls).toEqual(['restartIce'])
  })
})

// The branch that decides what a failed `addIceCandidate` means had never
// executed (dndtable#230's sweep, client half). Both halves matter and they disagree:
// for a peer whose offer we ignored, a rejected candidate is expected and must
// be dropped; for any other peer it is a real fault, and docs/media-lessons.md is explicit
// that losing candidates can wedge ICE entirely.
describe('a candidate the connection refuses', () => {
  test('is attempted and dropped, and the mesh keeps processing signals', async () => {
    // What is actually observable. The refusal must not wedge the serialized
    // chain: a later signal still has to be processed.
    const h = makeMesh('me')
    const pc = h.mesh.ensurePeer('a')
    h.mesh.handleSignal('a', offer)
    await tick()
    pc.iceRejects = true

    h.mesh.handleSignal('a', ice(1))
    await tick()
    expect(pc.calls).toContain('addIceCandidate')
    expect(pc.addedCandidates).toEqual([])

    // The chain survived the rejection.
    pc.iceRejects = false
    h.mesh.handleSignal('a', ice(2))
    await tick()
    expect(pc.addedCandidates).toEqual([{ candidate: 'c2' }])
  })

  // Now testable. It was not, and the comment that used to sit here said so:
  // `handleSignal` ended in `.catch(() => {})`, so the deliberate throw that
  // distinguishes a real fault from an ignored-offer candidate was discarded
  // one frame later and removing it left this whole file green. The chain must
  // still catch -- an unhandled rejection there breaks the ordering docs/media-lessons.md
  // requires -- so what changed is that the catch reports instead of
  // swallowing (dndtable#232).
  test('a candidate refused for a peer we are NOT ignoring is reported as a fault', async () => {
    const h = makeMesh('me')
    const pc = h.mesh.ensurePeer('a')
    h.mesh.handleSignal('a', offer)
    await tick()
    pc.iceRejects = true

    h.mesh.handleSignal('a', ice(1))
    await tick()

    expect(h.faults!.map((f) => ({ peerId: f.peerId, kind: f.kind }))).toEqual([
      { peerId: 'a', kind: 'ice' },
    ])
    expect(String((h.faults![0].cause as Error).message)).toContain('addIceCandidate failed')
  })

  test('a candidate refused for a peer whose offer we ignored is NOT a fault', async () => {
    // The distinction the branch exists for, and the half that must stay
    // quiet. Reaching it needs a remote description first -- without one the
    // candidate is queued rather than attempted -- and then a collision that
    // the impolite side ignores: selfId 'z' > peer 'a'.
    const h = makeMesh('z')
    const pc = h.mesh.ensurePeer('a')
    h.mesh.handleSignal('a', offer)
    await tick()
    expect(pc.remoteDescription).not.toBeNull()

    pc.signalingState = 'have-local-offer'
    h.mesh.handleSignal('a', offer)
    await tick()

    pc.iceRejects = true
    h.mesh.handleSignal('a', ice(1))
    await tick()

    expect(pc.calls).toContain('addIceCandidate')
    expect(h.faults).toEqual([])
  })

  test('CONTROL: the same candidate is accepted when the connection does not refuse', async () => {
    // Without this, the test above is satisfied by a mesh that never adds
    // candidates at all.
    const h = makeMesh('me')
    const pc = h.mesh.ensurePeer('a')
    h.mesh.handleSignal('a', offer)
    await tick()

    h.mesh.handleSignal('a', ice(1))
    await tick()

    expect(pc.addedCandidates).toEqual([{ candidate: 'c1' }])
  })
})

// dndtable#308: the paired device's mesh was never ticked, so the ICE watchdog — the
// only thing that recovers a wedged gatherer, since restartIce does not — never
// ran for it. MediaSession ticks its mesh from a stats loop; the device
// session has no loop, and a wedged connection there survives until someone
// reloads the page, on the device least able to diagnose it.
//
// The scheduler is injected rather than a bare interval, so the cadence can be
// tested without timers.
describe('a mesh that drives its own watchdog (dndtable#308)', () => {
  const bareDeps = (selfId: string) => ({
    selfId,
    createPc: () => new FakePc(),
    sendSignal: () => {},
    populatePeer: () => {},
    onDescriptionSent: () => {},
    onPeerDropped: () => {},
    onSignalFault: () => {},
      onPeerReplaced: () => {},
  })

  function meshWithScheduler() {
    let scheduled: (() => void) | null = null
    let cancelled = 0
    const mesh = new PeerMesh<FakePc>({
      ...bareDeps('self'),
      startWatchdog: (fn) => {
        scheduled = fn
        return () => {
          cancelled += 1
        }
      },
    })
    return {
      mesh,
      fire: () => scheduled?.(),
      started: () => scheduled !== null,
      cancelled: () => cancelled,
    }
  }

  test('the scheduler is started when the mesh is constructed', () => {
    const { started } = meshWithScheduler()
    expect(started()).toBe(true)
  })

  test('what it schedules is the watchdog, not something else', () => {
    // The tick must reach watchdogTick. Asserting only "a function was
    // scheduled" passes on a mesh that schedules a no-op.
    const { mesh, fire } = meshWithScheduler()
    let ticks = 0
    const spied = mesh as unknown as { watchdogTick: () => void }
    const original = spied.watchdogTick.bind(mesh)
    spied.watchdogTick = () => {
      ticks += 1
      original()
    }
    fire()
    fire()
    expect(ticks).toBe(2)
  })

  test('shutdown cancels it — a dead session must not keep a timer alive', () => {
    const { mesh, cancelled } = meshWithScheduler()
    expect(cancelled()).toBe(0)
    mesh.shutdown()
    expect(cancelled()).toBe(1)
  })

  test('CONTROL: a mesh given no scheduler starts nothing and still shuts down', () => {
    // MediaSession ticks its own meshes and passes no scheduler. If
    // constructing a mesh started a timer regardless, every mesh would tick
    // twice and the escalation thresholds would halve.
    const mesh = new PeerMesh<FakePc>(bareDeps('self'))
    expect(() => mesh.shutdown()).not.toThrow()
  })
})

