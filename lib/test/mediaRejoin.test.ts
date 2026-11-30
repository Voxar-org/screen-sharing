import { describe, expect, test, vi } from 'vitest'
import { MediaSession } from '../src/mediaSession.js'
import { MediaSettings } from '../src/mediaSettings.js'

// What a reconnect must NOT do: touch a peer connection that is working.
//
// Driven without a browser by stubbing RTCPeerConnection — the session is never
// started, so no microphone is acquired and no audio graph is built. The mesh
// is the whole subject here.

class FakePc {
  static made: FakePc[] = []
  readonly config: { iceServers: unknown[] }
  closed = false
  connectionState = 'connected'
  signalingState = 'stable'
  localDescription = null
  remoteDescription = null
  onnegotiationneeded: unknown = null
  onicecandidate: unknown = null
  onconnectionstatechange: unknown = null
  ontrack: unknown = null
  constructor(config: { iceServers: unknown[] }) {
    this.config = config
    FakePc.made.push(this)
  }
  addTransceiver() {
    return { sender: { replaceTrack: () => Promise.resolve() } }
  }
  getSenders() {
    return []
  }
  getTransceivers() {
    return []
  }
  async setLocalDescription() {}
  async setRemoteDescription() {}
  async addIceCandidate() {}
  restartIce() {}
  close() {
    this.closed = true
  }
}

function session(overrides: Partial<Parameters<typeof makeDeps>[0]> = {}) {
  FakePc.made = []
  vi.stubGlobal('RTCPeerConnection', FakePc)
  const deps = makeDeps(overrides)
  const store = new Map<string, string>()
  const s = new MediaSession(deps, new MediaSettings({
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  } as unknown as Storage))
  return { s, deps }
}

function makeDeps(o: {
  iceServers?: { urls: string[] }[]
  send?: (m: unknown) => void
  onRtc?: (h: (from: string, data: unknown) => void) => () => void
} = {}) {
  return {
    selfId: 'me',
    initialPeers: [],
    iceServers: o.iceServers ?? [{ urls: ['stun:one'] }],
    send: o.send ?? (() => {}),
    onRtc: o.onRtc ?? (() => () => {}),
    isDevice: () => false,
  }
}

// Two things this deliberately does NOT test, because the code deliberately
// does not do them: refreshing `send` and re-subscribing `onRtc`. Both are
// stable functions of the signaling client and never change identity, and
// `send` writes to whichever socket is open — so signalling already follows it
// by itself. Code to refresh them would be untested-in-production by
// construction.
describe('a reconnect leaves working connections alone', () => {

  test('an existing peer connection is not closed, and keeps the servers it allocated with', () => {
    // The credentials a live connection allocated with are the ones it is
    // using; handing it new ones would mean tearing it down, which is the
    // interruption (dndtable#66).
    const { s } = session()
    s.rejoin({ iceServers: [{ urls: ['stun:one'] }], inRoom: ['me', 'friend'] })
    const [first] = FakePc.made
    expect(first).toBeDefined()
    expect(first?.config.iceServers).toEqual([{ urls: ['stun:one'] }])

    s.rejoin({ iceServers: [{ urls: ['turn:fresh'] }], inRoom: ['me', 'friend'] })
    expect(first?.closed).toBe(false)
    expect(FakePc.made).toHaveLength(1)
  })

  test('a peer created after the rejoin gets the fresh credentials', () => {
    // The other half of the same design question: TURN credentials are
    // deliberately short-lived, so a connection made later must not allocate
    // with the ones from the first join.
    const { s } = session()
    s.rejoin({ iceServers: [{ urls: ['stun:one'] }], inRoom: ['me', 'friend'] })
    s.rejoin({ iceServers: [{ urls: ['turn:fresh'] }], inRoom: ['me', 'friend', 'newcomer'] })
    expect(FakePc.made).toHaveLength(2)
    expect(FakePc.made[1]?.config.iceServers).toEqual([{ urls: ['turn:fresh'] }])
  })

  test('a room change drops who left and greets nobody', () => {
    // A newcomer greets us itself; a hello from us as well would cross with
    // theirs, and each tears down the connection the other just started.
    const sent: unknown[] = []
    const { s } = session({ send: (m) => sent.push(m) })
    s.rejoin({ iceServers: [{ urls: ['stun:one'] }], inRoom: ['me', 'friend'] })
    const [friend] = FakePc.made
    sent.length = 0
    s.roomChanged(['me', 'newcomer'])
    expect(friend?.closed).toBe(true)
    expect(FakePc.made).toHaveLength(1)
    expect(sent).toEqual([])
  })

  test('a peer who left is dropped, and their connection closed', () => {
    const { s } = session()
    s.rejoin({ iceServers: [{ urls: ['stun:one'] }], inRoom: ['me', 'friend'] })
    const [friend] = FakePc.made
    s.rejoin({ iceServers: [{ urls: ['stun:one'] }], inRoom: ['me'] })
    expect(friend?.closed).toBe(true)
  })


})
