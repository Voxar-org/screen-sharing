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
  removeTrack(sender: FakeSender) {
    this.senders = this.senders.filter((s) => s !== sender)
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

/** A camera track that can be muted the way a browser mutes one. */
export class FakeCamTrack extends EventTarget {
  kind = 'video'
  enabled = true
  contentHint = ''
  muted = false
  readyState = 'live'
  stopped = false
  constructor(readonly deviceId: string) {
    super()
  }
  get label() {
    return `Fake ${this.deviceId}`
  }
  /** A camera named `zoom-…` can zoom 1×–4×; any other cannot. */
  zoom = 1
  applied: MediaTrackConstraints[] = []
  getSettings() {
    const facingMode = this.deviceId.startsWith('back') ? 'environment' : this.deviceId.startsWith('front') ? 'user' : undefined
    return { deviceId: this.deviceId, width: 1280, ...(this.canZoom ? { zoom: this.zoom } : {}), ...(facingMode ? { facingMode } : {}) }
  }
  getCapabilities() {
    return this.canZoom ? { zoom: { min: 1, max: 4, step: 0.1 } } : {}
  }
  async applyConstraints(constraints: MediaTrackConstraints) {
    this.applied.push(constraints)
    const zoom = (constraints.advanced?.[0] as { zoom?: number } | undefined)?.zoom
    if (zoom !== undefined) this.zoom = zoom
  }
  private get canZoom() {
    return this.deviceId.startsWith('zoom-')
  }
  stop() {
    this.stopped = true
    this.readyState = 'ended'
  }
  /** The browser ending the camera on its own: unplugged, or taken away. */
  end() {
    this.readyState = 'ended'
    this.dispatchEvent(new Event('ended'))
  }
  /** A browser muting the camera (another took it, or the phone locked). */
  mute() {
    this.muted = true
    this.dispatchEvent(new Event('mute'))
  }
}

/** One fake camera per device id asked for (`cam-1` when any will do); the
 *  microphone is refused, which keeps a real AudioContext out entirely. */
function fakeStack(device: { userAgent: string; maxTouchPoints: number }) {
  const cameras = new Map<string, FakeCamTrack>()
  vi.stubGlobal('RTCPeerConnection', FakePc)
  vi.stubGlobal('navigator', {
    ...device,
    mediaDevices: {
      getUserMedia: async (c: { video?: { deviceId?: { exact?: string } } }) => {
        if (!c.video) throw new Error('no mic')
        const track = new FakeCamTrack(c.video.deviceId?.exact ?? 'cam-1')
        cameras.set(track.deviceId, track)
        return { getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [] }
      },
      enumerateDevices: async () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  })
  return { cameras }
}

/** A desktop browser unless told otherwise. */
const DESKTOP = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140', maxTouchPoints: 0 }

export function startedSession(device = DESKTOP) {
  FakePc.made = []
  FakePc.startState = 'connected'
  const { cameras } = fakeStack(device)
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
  return { session, sent, cameras, deliver: (data: unknown) => onRtc?.('bob', data) }
}

