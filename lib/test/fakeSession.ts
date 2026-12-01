import { vi } from 'vitest'
import type { ClientMessage } from '@screen-sharing/protocol'
import type { Framing } from '../src/framing.js'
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
  replaceTrack(track: unknown): Promise<void> {
    this.track = track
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
    this.zoom = deviceId.startsWith('triple-') ? 2 : 1
  }
  get label() {
    return `Fake ${this.deviceId}`
  }
  /** A camera named `zoom-…` zooms 1×–4× from 1; one named `triple-…` zooms
   *  1×–6× and starts at 2, as an iPhone's triple camera starts on its normal
   *  lens with the ultra-wide below; any other cannot zoom. */
  zoom: number
  applied: MediaTrackConstraints[] = []
  getSettings() {
    const facingMode = this.deviceId.startsWith('back') ? 'environment' : this.deviceId.startsWith('front') ? 'user' : undefined
    return { deviceId: this.deviceId, width: 1280, ...(this.canZoom ? { zoom: this.zoom } : {}), ...(facingMode ? { facingMode } : {}) }
  }
  getCapabilities() {
    if (this.deviceId.startsWith('triple-')) return { zoom: { min: 1, max: 6, step: 0.1 } }
    return this.canZoom ? { zoom: { min: 1, max: 4, step: 0.1 } } : {}
  }
  async applyConstraints(constraints: MediaTrackConstraints) {
    this.applied.push(constraints)
    const zoom = (constraints.advanced?.[0] as { zoom?: number } | undefined)?.zoom
    if (zoom !== undefined) this.zoom = zoom
  }
  private get canZoom() {
    return this.deviceId.startsWith('zoom-') || this.deviceId.startsWith('triple-')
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
  /** How many of the next camera requests fail, as a camera still busy does. */
  const refusing = { count: 0 }
  vi.stubGlobal('RTCPeerConnection', FakePc)
  vi.stubGlobal('navigator', {
    ...device,
    mediaDevices: {
      getUserMedia: async (c: { video?: { deviceId?: { exact?: string } } }) => {
        if (!c.video) throw new Error('no mic')
        if (refusing.count > 0) {
          refusing.count -= 1
          throw new DOMException('Could not start video source', 'NotReadableError')
        }
        const track = new FakeCamTrack(c.video.deviceId?.exact ?? 'cam-1')
        cameras.set(track.deviceId, track)
        return { getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [] }
      },
      enumerateDevices: async () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  })
  return { cameras, refuseNext: (n: number) => void (refusing.count = n) }
}

/** A desktop browser unless told otherwise. */
const DESKTOP = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140', maxTouchPoints: 0 }

export function startedSession(device = DESKTOP) {
  FakePc.made = []
  FakePc.startState = 'connected'
  const { cameras, refuseNext } = fakeStack(device)
  let onRtc: ((from: string, data: unknown) => void) | null = null
  const sent: ClientMessage[] = []
  const store = new Map<string, string>()
  const framed: Array<{ crop: () => Framing; stopped: boolean }> = []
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
      // The crop pipeline draws on a canvas, which a test without a browser
      // has not got: recorded instead, with the crop it would draw.
      frameCamera: (_camera, crop) => {
        const track = new FakeCamTrack('framed')
        const stream = { getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [] } as unknown as MediaStream
        const pipeline = { stream, track: track as unknown as MediaStreamTrack, crop, stopped: false, stop: () => void (pipeline.stopped = true) }
        framed.push(pipeline)
        return pipeline
      },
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
  return { session, sent, cameras, framed, refuseNext, pcs: FakePc.made, deliver: (data: unknown) => onRtc?.('bob', data) }
}

