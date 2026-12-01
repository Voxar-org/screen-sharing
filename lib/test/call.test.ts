import { describe, expect, test } from 'vitest'
import type { ClientMessage, IceServerConfig } from '@screen-sharing/protocol'
import { Call, type MediaSessionLike } from '../src/call.js'
import { IDLE_MEDIA, type MediaSessionDeps, type MediaSnapshot } from '../src/mediaSession.js'
import type { SignalingSnapshot } from '../src/signalingClient.js'

// `Call` is the glue dndtable kept in its `useMedia` hook: when a media session
// exists, what a reconnect hands it, and when it ends. The rules are the ones
// that stopped a Wi-Fi blip from rebuilding the whole mesh (dndtable#66), now
// without React. Signaling and media are both faked here; each has its own
// tests, and this file is about the decisions between them.

class FakeSignaling {
  snapshot: SignalingSnapshot = {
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
  listeners = new Set<() => void>()
  sent: ClientMessage[] = []
  started = false
  stopped = false
  left = false
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  getSnapshot = () => this.snapshot
  start() {
    this.started = true
  }
  stop() {
    this.stopped = true
  }
  leave() {
    this.left = true
  }
  send = (msg: ClientMessage) => void this.sent.push(msg)
  rtcHandlers = new Set<(from: string, data: unknown) => void>()
  onRtc = (handler: (from: string, data: unknown) => void) => {
    this.rtcHandlers.add(handler)
    return () => this.rtcHandlers.delete(handler)
  }
  rtc(from: string, data: unknown) {
    for (const handler of this.rtcHandlers) handler(from, data)
  }
  requestDevicePairing = () => {}
  revokeDevice = () => {}
  clearDeviceToken = () => {}
  set(patch: Partial<SignalingSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const fn of this.listeners) fn()
  }
}

class FakeSession implements MediaSessionLike {
  static made: FakeSession[] = []
  // The real idle snapshot, so the call sees the fields a session always has.
  snapshot: MediaSnapshot = { ...IDLE_MEDIA }
  listeners = new Set<() => void>()
  started = false
  stopped = false
  rejoins: Array<{ iceServers: IceServerConfig[]; inRoom: readonly string[] }> = []
  roomChanges: Array<readonly string[]> = []
  constructor(readonly deps: MediaSessionDeps) {
    FakeSession.made.push(this)
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  getSnapshot = () => this.snapshot
  start() {
    this.started = true
  }
  stop() {
    this.stopped = true
  }
  rejoin(next: { iceServers: IceServerConfig[]; inRoom: readonly string[] }) {
    this.rejoins.push(next)
  }
  roomChanged(inRoom: readonly string[]) {
    this.roomChanges.push(inRoom)
  }
  goOn() {
    this.snapshot = { ...this.snapshot, status: 'on' }
    for (const fn of this.listeners) fn()
  }
  toggleMute = () => {}
  setMic = async () => {}
  setOutput = () => {}
  enableCamera = async () => {}
  disableCamera = () => {}
  setCameraZoom = async () => {}
  reportViewSize = () => {}
  measureLag = () => {}
  testLoopback = () => {}
}

function harness() {
  FakeSession.made = []
  const signaling = new FakeSignaling()
  const call = new Call({
    url: 'wss://x/ws',
    token: 't',
    room: 'r1',
    storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    // No DOM here; playback has its own browser test.
    audio: false,
    signaling,
    createMediaSession: (deps) => new FakeSession(deps),
  })
  call.start()
  return { call, signaling }
}

const ICE_A = [{ urls: ['stun:a'] }]
const ICE_B = [{ urls: ['stun:b'] }]

describe('when a media session exists', () => {
  test('none until the first join, then one bound to who we are', () => {
    const { signaling } = harness()
    expect(FakeSession.made).toHaveLength(0)
    signaling.set({ status: 'joined', selfId: 'ann', peers: [{ id: 'ann' }, { id: 'bob' }], initialPeers: ['ann', 'bob'], iceServers: ICE_A })
    expect(FakeSession.made).toHaveLength(1)
    const [session] = FakeSession.made
    expect(session.started).toBe(true)
    expect(session.deps).toMatchObject({ selfId: 'ann', initialPeers: ['ann', 'bob'], iceServers: ICE_A })
  })

  test('a reconnect keeps the same session (dndtable#66)', () => {
    const { signaling } = harness()
    signaling.set({ status: 'joined', selfId: 'ann', iceServers: ICE_A })
    signaling.set({ status: 'reconnecting' })
    signaling.set({ status: 'joined', iceServers: ICE_B })
    expect(FakeSession.made).toHaveLength(1)
    expect(FakeSession.made[0].stopped).toBe(false)
  })

  test('a refusal ends the session', () => {
    const { signaling } = harness()
    signaling.set({ status: 'joined', selfId: 'ann' })
    signaling.set({ status: 'error', error: 'no' })
    expect(FakeSession.made[0].stopped).toBe(true)
  })

  test('signaling goes out through the client, and devices are known as devices', () => {
    const { signaling } = harness()
    signaling.set({
      status: 'joined',
      selfId: 'ann',
      devices: [{ id: 'device:1', ownerId: 'ann', label: 'iPhone', online: true }],
    })
    const { deps } = FakeSession.made[0]
    deps.send({ t: 'rtc', to: 'bob', data: { kind: 'hello' } })
    expect(signaling.sent).toContainEqual({ t: 'rtc', to: 'bob', data: { kind: 'hello' } })
    expect(deps.isDevice('device:1')).toBe(true)
    expect(deps.isDevice('bob')).toBe(false)
  })
})

describe('what a reconnect hands the session', () => {
  test('nothing before its microphone is up: start() owns the first greet', () => {
    const { signaling } = harness()
    signaling.set({ status: 'joined', selfId: 'ann', iceServers: ICE_A, peers: [{ id: 'ann' }] })
    expect(FakeSession.made[0].rejoins).toEqual([])
  })

  test('once running, every rejoin hands over fresh servers and the current room', () => {
    const { signaling } = harness()
    signaling.set({ status: 'joined', selfId: 'ann', iceServers: ICE_A, peers: [{ id: 'ann' }] })
    const [session] = FakeSession.made
    session.goOn()
    signaling.set({ status: 'reconnecting' })
    signaling.set({ status: 'joined', iceServers: ICE_B, peers: [{ id: 'ann' }, { id: 'carl' }] })
    expect(session.rejoins.at(-1)).toEqual({ iceServers: ICE_B, inRoom: ['ann', 'carl'] })
  })

  test('an unrelated change does not re-reconcile', () => {
    const { signaling } = harness()
    signaling.set({ status: 'joined', selfId: 'ann', iceServers: ICE_A, peers: [{ id: 'ann' }] })
    const [session] = FakeSession.made
    session.goOn()
    const before = [session.rejoins.length, session.roomChanges.length]
    signaling.set({ deviceToken: { token: 'x', expiresAt: 1 } })
    expect([session.rejoins.length, session.roomChanges.length]).toEqual(before)
  })

  test('the microphone coming up is not a rejoin: start() has just greeted the room', () => {
    // A second hello makes every far side drop the connection it is building
    // with us and start over.
    const { signaling } = harness()
    signaling.set({ status: 'joined', selfId: 'ann', iceServers: ICE_A, peers: [{ id: 'ann' }, { id: 'bob' }] })
    const [session] = FakeSession.made
    session.goOn()
    expect(session.rejoins).toEqual([])
  })

  test('someone joining or leaving while connected is a room change, not a rejoin', () => {
    // The newcomer greets us itself; greeting it too means two hellos crossing,
    // and each one tears down the connection the other just started.
    const { signaling } = harness()
    signaling.set({ status: 'joined', selfId: 'ann', iceServers: ICE_A, peers: [{ id: 'ann' }] })
    const [session] = FakeSession.made
    session.goOn()
    signaling.set({ peers: [{ id: 'ann' }, { id: 'bob' }] })
    signaling.set({ peers: [{ id: 'ann' }] })
    expect(session.rejoins).toEqual([])
    expect(session.roomChanges.at(-1)).toEqual(['ann'])
  })

  test('a reconnect before the microphone was up still greets who arrived meanwhile', () => {
    // start() greets the roster of the first join; anyone who joined during
    // the gap greeted a socket that was closed.
    const { signaling } = harness()
    signaling.set({ status: 'joined', selfId: 'ann', iceServers: ICE_A, peers: [{ id: 'ann' }] })
    signaling.set({ status: 'reconnecting' })
    signaling.set({ status: 'joined', iceServers: ICE_B, peers: [{ id: 'ann' }, { id: 'carl' }] })
    const [session] = FakeSession.made
    session.goOn()
    expect(session.rejoins).toEqual([{ iceServers: ICE_B, inRoom: ['ann', 'carl'] }])
  })

  test("online devices are in the room: the room changing does not cut their connections", () => {
    const { signaling } = harness()
    const phone = { id: 'device:1', ownerId: 'ann', label: 'iPhone', online: true }
    signaling.set({ status: 'joined', selfId: 'ann', iceServers: ICE_A, peers: [{ id: 'ann' }], devices: [phone] })
    const [session] = FakeSession.made
    session.goOn()
    signaling.set({ peers: [{ id: 'ann' }, { id: 'bob' }] })
    expect(session.roomChanges.at(-1)).toEqual(['ann', 'bob', 'device:1'])
    signaling.set({ devices: [{ ...phone, online: false }] })
    expect(session.roomChanges.at(-1)).toEqual(['ann', 'bob'])
  })
})

describe('the combined snapshot', () => {
  test('is the same object until something changes, as useSyncExternalStore needs', () => {
    const { call, signaling } = harness()
    const a = call.getSnapshot()
    expect(call.getSnapshot()).toBe(a)
    signaling.set({ status: 'reconnecting' })
    expect(call.getSnapshot()).not.toBe(a)
  })

  test('carries an idle media snapshot before there is a session', () => {
    const { call } = harness()
    expect(call.getSnapshot().media.status).toBe('off')
  })
})

describe('ending', () => {
  test('stop closes the connection and the session', () => {
    const { call, signaling } = harness()
    signaling.set({ status: 'joined', selfId: 'ann' })
    call.stop()
    expect(signaling.stopped).toBe(true)
    expect(FakeSession.made[0].stopped).toBe(true)
  })

  test('leave says goodbye instead of holding our place', () => {
    const { call, signaling } = harness()
    signaling.set({ status: 'joined', selfId: 'ann' })
    call.leave()
    expect(signaling.left).toBe(true)
    expect(FakeSession.made[0].stopped).toBe(true)
  })
})

describe("remote control of one's own devices", () => {
  const mine = { id: 'device:1', ownerId: 'ann', label: 'iPhone', online: true }
  const theirs = { id: 'device:2', ownerId: 'bob', label: 'Pixel', online: true }
  const status = {
    kind: 'dev-status',
    settings: { camOn: true, micOn: false, gain: 1, resolution: '720p', zoom: null, cameraId: null },
    caps: { zoom: null, camLabel: 'Back Camera', cameras: [{ deviceId: 'c1', label: 'Back Camera' }] },
  }

  test('an online device of ours is asked for its state, once', () => {
    const { signaling } = harness()
    signaling.set({ status: 'joined', selfId: 'ann', devices: [mine, theirs] })
    signaling.set({ peers: [{ id: 'ann' }] })
    const asks = signaling.sent.filter((m) => m.t === 'rtc' && m.data.kind === 'dev-status-req')
    expect(asks).toEqual([{ t: 'rtc', to: 'device:1', data: { kind: 'dev-status-req' } }])
  })

  test('it is asked again when it comes back online', () => {
    const { signaling } = harness()
    signaling.set({ status: 'joined', selfId: 'ann', devices: [mine] })
    signaling.set({ devices: [{ ...mine, online: false }] })
    signaling.set({ devices: [mine] })
    expect(signaling.sent.filter((m) => m.t === 'rtc' && m.data.kind === 'dev-status-req')).toHaveLength(2)
  })

  test("what our device reports becomes its status; anyone else's report is ignored", () => {
    const { call, signaling } = harness()
    signaling.set({ status: 'joined', selfId: 'ann', devices: [mine, theirs] })
    signaling.rtc('device:1', status)
    signaling.rtc('device:2', status)
    signaling.rtc('bob', status)
    expect([...call.getSnapshot().deviceStatus.keys()]).toEqual(['device:1'])
    expect(call.getSnapshot().deviceStatus.get('device:1')?.caps.camLabel).toBe('Back Camera')
  })

  test('a report of the wrong shape is dropped, not trusted', () => {
    const { call, signaling } = harness()
    signaling.set({ status: 'joined', selfId: 'ann', devices: [mine] })
    signaling.rtc('device:1', { kind: 'dev-status', settings: 'nope', caps: null })
    signaling.rtc('device:1', { kind: 'dev-status', settings: { gain: 'loud' }, caps: { cameras: 'x' } })
    expect(call.getSnapshot().deviceStatus.size).toBe(0)
  })

  test('a device that is gone loses its status', () => {
    const { call, signaling } = harness()
    signaling.set({ status: 'joined', selfId: 'ann', devices: [mine] })
    signaling.rtc('device:1', status)
    signaling.set({ devices: [] })
    expect(call.getSnapshot().deviceStatus.size).toBe(0)
  })

  test('controlling a device sends it the change', () => {
    const { call, signaling } = harness()
    signaling.set({ status: 'joined', selfId: 'ann', devices: [mine] })
    call.controlDevice('device:1', { micOn: true })
    expect(signaling.sent.at(-1)).toEqual({ t: 'rtc', to: 'device:1', data: { kind: 'dev-ctl', patch: { micOn: true } } })
  })
})
