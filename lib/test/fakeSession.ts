import { vi } from 'vitest'
import type { ClientMessage } from '@screen-sharing/protocol'
import { MediaSession } from '../src/mediaSession.js'
import { MediaSettings } from '../src/mediaSettings.js'

/**
 * A started MediaSession without a browser: RTCPeerConnection and
 * mediaDevices stubbed, a camera but no microphone (which keeps a real
 * AudioContext out), and the signaling ends in the test's hands. Callers use
 * fake timers and `vi.unstubAllGlobals()` afterwards.
 */
interface Params {
  encodings?: { scaleResolutionDownBy?: number; maxBitrate?: number }[]
}

class FakeSender {
  track: unknown
  params: Params = {}
  applied: Params[] = []
  constructor(track: unknown) {
    this.track = track
  }
  getParameters(): Params {
    return this.params
  }
  async setParameters(p: Params): Promise<void> {
    this.applied.push(p)
  }
  replaceTrack(): Promise<void> {
    return Promise.resolve()
  }
}

export class FakePc {
  static made: FakePc[] = []
  /** The state each new connection starts in. */
  static startState = 'connected'
  senders: FakeSender[] = []
  connectionState = FakePc.startState
  signalingState = 'stable'
  localDescription = null
  remoteDescription = null
  onnegotiationneeded: unknown = null
  onicecandidate: unknown = null
  onconnectionstatechange: unknown = null
  ontrack: unknown = null
  constructor() {
    FakePc.made.push(this)
  }
  addTransceiver(track: unknown) {
    const sender = new FakeSender(track)
    this.senders.push(sender)
    return { sender, mid: '0' }
  }
  addTrack(track: unknown) {
    const sender = new FakeSender(track)
    this.senders.push(sender)
    return sender
  }
  getSenders() {
    return this.senders
  }
  getTransceivers() {
    return []
  }
  async getStats() {
    return new Map()
  }
  async setLocalDescription() {}
  async setRemoteDescription() {}
  async addIceCandidate() {}
  restartIce() {}
  close() {}
}

function fakeCamTrack() {
  return {
    kind: 'video',
    label: 'Fake cam',
    enabled: true,
    contentHint: '',
    getSettings: () => ({ deviceId: 'cam-1', width: 1280 }),
    stop: () => {},
  }
}

function fakeStack() {
  const track = fakeCamTrack()
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
    getAudioTracks: () => [],
  }
  vi.stubGlobal('RTCPeerConnection', FakePc)
  vi.stubGlobal('navigator', {
    mediaDevices: {
      // Only a camera exists here: the mic is refused, which keeps the audio
      // graph (and a real AudioContext) out of this test entirely.
      getUserMedia: async (c: { video?: unknown }) => {
        if (!c.video) throw new Error('no mic')
        return stream
      },
      enumerateDevices: async () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  })
  return { track, stream }
}

export function startedSession() {
  FakePc.made = []
  FakePc.startState = 'connected'
  fakeStack()
  let onRtc: ((from: string, data: unknown) => void) | null = null
  const sent: ClientMessage[] = []
  const store = new Map<string, string>()
  const session = new MediaSession(
    {
      selfId: 'me',
      initialPeers: ['bob'],
      iceServers: [{ urls: ['stun:one'] }],
      send: (msg) => void sent.push(msg),
      onRtc: (h) => {
        onRtc = h
        return () => {}
      },
      isDevice: () => false,
    },
    new MediaSettings({
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    } as unknown as Storage),
  )
  session.start()
  // `start` only greets the room once a microphone is acquired, and this
  // session has none; `rejoin` is the other door to the same mesh.
  session.rejoin({ iceServers: [{ urls: ['stun:one'] }], inRoom: ['me', 'bob'] })
  return { session, sent, deliver: (data: unknown) => onRtc?.('bob', data) }
}

