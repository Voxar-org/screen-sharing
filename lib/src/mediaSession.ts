import type { IceServerConfig, ClientMessage } from '@screen-sharing/protocol'
import {
  createLoopbackProbe,
  createPingInitiator,
  createPingResponder,
  deriveLatency,
  makeToneWav,
  type LagControl,
  type LatencyStats,
  type LoopbackProbe,
  type PingInitiator,
  type PingResponder,
} from './latency.js'
import { applyZoom, readZoomRange } from './cameraZoom.js'
import type { ZoomRange } from './deviceControl.js'
import { FramedCamera, type FramedLike } from './framedCamera.js'
import { clampFraming, FULL_FRAME, MAX_FRAMING_SCALE, opticalFactor, residualFraming, type Framing } from './framing.js'
import { facingOf, type Facing } from './videoElements.js'
import { deriveVideoHealth, type VideoHealth } from './videoHealth.js'
import type { MediaSettings } from './mediaSettings.js'
import { planAfterFailedMicSwitch } from './micSwitch.js'
import { reconcilePeers } from './mediaLifecycle.js'
import { isMeshSignal, PeerMesh } from './peerMesh.js'
import { isRtcPayload } from '@screen-sharing/protocol'
import { SpeakingGate } from './speakingGate.js'
import { FeedRegistry, type FeedMeta, type RemoteFeed } from './videoFeeds.js'
import { applyViewToSender, chooseEncoding } from './videoScaling.js'
import { ViewRequests, type ViewRequest } from './viewRequests.js'

/** Non-negotiation payloads on the rtc channel (mesh signals are peerMesh's). */
interface RtcPayload {
  kind: 'feeds' | 'view' | 'lag-ping' | 'lag-armed'
  feeds?: FeedMeta[]
  feedId?: string
  width?: number
}

export interface LocalFeed {
  /** Stable feed identity (matches the tile key), survives id rotation. */
  feedId: string
  /** Runtime deviceId — what the device pickers in settings match against. */
  deviceId: string
  label: string
  stream: MediaStream
  /** What part of the camera is sent; the whole picture unless framed. */
  framing: Framing
  /** The camera itself, for our own tile, and the crop still left after its
   *  own zoom, asked as the zoom catches up: the tile shows the framed region
   *  by moving and clipping the camera (see `previewTransform`). `stream` is
   *  what is sent. */
  camera: MediaStream
  crop: () => Framing
  /** How far it frames: in, its own optical zoom times a crop on top; out,
   *  as wide as its own zoom goes (below 1 where it starts zoomed in). */
  maxFraming: number
  minFraming: number
  /** Which way it faces, where known: a back camera is never shown mirrored. */
  facing: Facing
}

export interface MediaSnapshot {
  status: 'off' | 'on' | 'error'
  muted: boolean
  /** Peer (and device) ids currently speaking (includes self). */
  speaking: Set<string>
  remoteStreams: Map<string, MediaStream>
  /** Available devices (labels populate once the mic permission is granted). */
  mics: MediaDeviceInfo[]
  outputs: MediaDeviceInfo[]
  cameras: MediaDeviceInfo[]
  micId: string
  outputId: string
  /** Cameras this client is currently sending. */
  localFeeds: LocalFeed[]
  /** Other peers' camera feeds that have both metadata and a live track. */
  remoteFeeds: RemoteFeed<MediaStream>[]
  /** Windowed getStats() averages per remote peer, refreshed every second. */
  latency: Map<string, LatencyStats>
  /** Why a peer's picture looks the way it does, from the same tick (dndtable#83).
   * Person-facing: `videoHealth.ts` turns these into one glanceable line. */
  video: Map<string, VideoHealth>
  /** Peers the ICE watchdog has given up on (dndtable#298).
   *
   * Deliberately NOT derived from `video`: a peer that never connected produces
   * no stats at all, so `isPoorVideo` reads it as "not bad" and the tile shows
   * nothing. That blank tile with no explanation is the whole complaint. */
  unreachable: Set<string>
  /** Last measured one-way media latency per peer (null = timed out). */
  lagResults: Map<string, number | null>
  /** Peer id currently being measured, if any. */
  measuring: string | null
  /** Local speaker→mic round trip; raw=true means echo cancellation ate the
      first beep and the retry used an unprocessed capture stream. */
  loopResult: { ms: number | null; raw: boolean } | null
  loopTesting: boolean
  /** Why status is 'error': the page origin blocks capture, or the device/permission failed. */
  mediaError: 'insecure-origin' | 'capture-failed' | null
  /**
   * A device you PICKED did not open (dndtable#233). Deliberately not `status:'error'`:
   * the session is fine and the other device is still running, so claiming the
   * whole of media is broken would be a louder lie than the silence it
   * replaces.
   *
   * `recovered` says whether the previous microphone had to be re-opened —
   * Safari ends the live track on its way to failing a second capture, so
   * "your pick failed" and "and your voice went with it" are different
   * sentences and the user needs the second one.
   */
  deviceError: { kind: 'mic' | 'camera'; recovered: boolean } | null
  /** This device captures from one camera at a time: turning a camera on
   *  switches to it rather than adding it. Known up front on iOS and iPadOS
   *  (`capturesOneCameraAtATime`); learned anywhere else (`watchTakeover`). */
  oneCameraAtATime: boolean
}

/** Media before any session exists: nothing captured, nothing connected. Never
 *  mutated — every update builds new collections. */
export const IDLE_MEDIA: MediaSnapshot = Object.freeze({
  status: 'off',
  muted: false,
  speaking: new Set<string>(),
  remoteStreams: new Map<string, MediaStream>(),
  mics: [],
  outputs: [],
  cameras: [],
  micId: '',
  outputId: '',
  localFeeds: [],
  remoteFeeds: [],
  latency: new Map(),
  video: new Map(),
  unreachable: new Set<string>(),
  lagResults: new Map(),
  measuring: null,
  loopResult: null,
  loopTesting: false,
  mediaError: null,
  deviceError: null,
  oneCameraAtATime: false,
})

export interface MediaSessionDeps {
  selfId: string
  /** Peer ids present when we joined — the peers we must offer media to. */
  initialPeers: string[]
  /** ICE servers from the server's init packet: STUN, plus short-lived TURN
      credentials where a relay is configured. Without a relay, people behind
      symmetric NAT or CGNAT cannot connect to each other at all. */
  iceServers: IceServerConfig[]
  send: (msg: ClientMessage) => void
  onRtc: (handler: (from: string, data: unknown) => void) => () => void
  /** Whether a peer id is a send-only remote device: we receive its media
      but never offer ours toward it. */
  isDevice: (id: string) => boolean
  /** Draw a cropped camera; a canvas by default. Tests without a browser
   *  substitute one. */
  frameCamera?: (camera: MediaStream, crop: () => Framing) => FramedLike
}

const TONE_HZ = 6000
const TONE_MS = 150
const TONE_THRESHOLD = 160 // getByteFrequencyData is 0-255
const DETECT_INTERVAL_MS = 10
const ANALYSER_FFT = 512
/**
 * Whether this device captures from one camera at a time. iOS and iPadOS do,
 * and every browser there is WebKit, so the platform answers it; iPadOS says
 * it is a Mac and only its touch screen gives it away. Anywhere else the
 * session learns it when a camera is taken over (`watchTakeover`).
 */
function capturesOneCameraAtATime(): boolean {
  const nav = typeof navigator === 'undefined' ? null : navigator
  if (!nav) return false
  return /iPhone|iPad|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1)
}

/** How long a switch waits before asking again for a camera that would not
 *  open: the one just let go may still be busy. */
const SWITCH_RETRY_MS = 400

/** How soon after another camera starts a mute counts as being taken over. */
const TAKEOVER_WINDOW_MS = 3000

/** Ask the receiver to keep its jitter buffer as small as it dares. */
function minimizeReceiverBuffer(receiver: RTCRtpReceiver): void {
  const r = receiver as RTCRtpReceiver & { jitterBufferTarget?: number; playoutDelayHint?: number }
  try {
    r.jitterBufferTarget = 0 // milliseconds (standard)
    r.playoutDelayHint = 0 // seconds (legacy Chrome)
  } catch {
    // Optional tuning; some browsers reject the properties entirely.
  }
}

type Sinkable = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }

interface Camera {
  deviceId: string
  /** Stable feed identity announced to peers and used in tile layouts —
      NOT the deviceId, which browsers rotate between sessions. */
  feedKey: string
  label: string
  stream: MediaStream
  track: MediaStreamTrack
  framing: Framing
  /** The region of the camera's picture that is sent, as its own zoom
   *  catches up: one function per camera, so a page can tell a new camera
   *  from the same one reframed. */
  crop: () => Framing
  /** Drawing the crop, for as long as the camera is framed at all. */
  framed: FramedLike | null
  /** The camera's own zoom range, and its zoom when it started — framing is
   *  relative to that view, never wider. Null range: it cannot zoom. */
  zoomRange: ZoomRange | null
  baseZoom: number
  /** The zoom asked of the camera last, and whether a request is in flight:
   *  a pinch asks many times a second, and only the latest matters. */
  zoomWanted: number
  zooming: boolean
}

/** How far a camera's own zoom reaches past where it started, in and out, as
 *  factors: an iPhone's triple camera starts on its normal lens, with the
 *  ultra-wide below and the telephoto above. */
const maxOptical = (camera: Camera) => (camera.zoomRange ? camera.zoomRange.max / camera.baseZoom : 1)
const minOptical = (camera: Camera) => (camera.zoomRange ? camera.zoomRange.min / camera.baseZoom : 1)

/** How far the camera has actually zoomed, as a factor of where it started:
 *  what the crop is worked out against, so it never runs ahead of the lens. */
const opticalNow = (camera: Camera) => {
  if (!camera.zoomRange) return 1
  const now = (camera.track.getSettings() as MediaTrackSettings & { zoom?: number }).zoom
  return typeof now === 'number' ? now / camera.baseZoom : 1
}

/** What a camera sends: its framed picture while framed, else the camera. */
const sentTrack = (camera: Camera) => camera.framed?.track ?? camera.track

/**
 * One media mesh membership: microphone + camera capture, WebRTC peers with
 * perfect negotiation, speaking detection, latency measurement, and device
 * preferences. Framework-free; `Call` drives it from the signaling connection.
 */
export class MediaSession {
  private snapshot: MediaSnapshot
  private listeners = new Set<() => void>()
  private stopped = false

  private localStream: MediaStream | null = null
  private mesh: PeerMesh<RTCPeerConnection>
  private cameras = new Map<string, Camera>()
  /** When the latest camera started, to tell a takeover from a locked phone. */
  private lastCameraStart = 0
  /** The identity of the one camera feed, on a device that runs one at a time. */
  private soleFeedKey: string | null = null
  /** The camera started last, and how many camera requests have been made:
   *  a switch answered after a newer one was asked for is dropped. */
  private lastStarted: Camera | null = null
  private cameraRequest = 0
  private feedRegistry = new FeedRegistry<MediaStream>()
  private analysers = new Map<string, AnalyserNode>()
  /** The source feeding each analyser, disconnected when it is replaced or its
   *  peer goes: a connected source keeps pulling a dead stream. */
  private volumeSources = new Map<string, MediaStreamAudioSourceNode>()
  private speakingGate = new SpeakingGate()
  private audioCtx: AudioContext | null = null
  private toneTrack: MediaStreamTrack | null = null
  private beepEl: HTMLAudioElement | null = null

  private initiators = new Map<string, PingInitiator>()
  private responders = new Map<string, PingResponder>()
  private prevStats = new Map<string, Record<string, unknown>[]>()
  private toneAbove = new Map<string, boolean>()
  /** Widths WE reported to senders, to suppress chatter about a tile that
      has barely moved. */
  private lastReportedView = new Map<string, number>()
  /** Widths receivers reported to US, held until our senders take them (dndtable#164). */
  private views = new ViewRequests((request) => this.attemptViewSize(request))
  private loopback: {
    probe: LoopbackProbe
    analyser: AnalyserNode
    wasAbove: boolean
  } | null = null

  private timers: ReturnType<typeof setInterval>[] = []
  private unsubscribeRtc: (() => void) | null = null
  private freqBuf = new Uint8Array(ANALYSER_FFT / 2)
  private timeBuf = new Uint8Array(ANALYSER_FFT / 2)

  constructor(
    private deps: MediaSessionDeps,
    private settings: MediaSettings,
  ) {
    this.mesh = new PeerMesh<RTCPeerConnection>({
      selfId: deps.selfId,
      createPc: () => new RTCPeerConnection({ iceServers: this.deps.iceServers }),
      sendSignal: (to, payload) => deps.send({ t: 'rtc', to, data: payload }),
      populatePeer: (peerId, pc) => this.populatePeer(peerId, pc),
      onDescriptionSent: (peerId) => this.sendFeedsMeta(peerId),
      onPeerDropped: (peerId) => this.releasePeer(peerId),
      // Deliberate, not debug output: this is the only place a refused signal
      // becomes visible, and a caught error never reaches a global handler
      // either (dndtable#232).
      // One line per replacement, and the count is the point: the watchdog
      // replaced the same peer fifteen times during a 30-second wait and said
      // nothing, because dropping a peer is also what an ordinary leave does
      // (dndtable#298). This fires only on the escalation path.
      onPeerReplaced: (peerId, attempt) =>
        console.warn(`peer ${peerId} replaced by the ICE watchdog (attempt ${attempt})`),
      // The watchdog stopping is a different event from the watchdog working,
      // and only this one is a person's problem: their tile stays blank while
      // the rest of the room is fine.
      onPeerUnreachable: (peerId, attempts) => {
        console.warn(`peer ${peerId} unreachable after ${attempts} replacements — giving up`)
        this.update({ unreachable: new Set(this.snapshot.unreachable).add(peerId) })
      },
      onUnreachableCleared: (peerId) => {
        const unreachable = new Set(this.snapshot.unreachable)
        unreachable.delete(peerId)
        this.update({ unreachable })
      },
      onSignalFault: (peerId, kind, cause) =>
        console.warn(`peer signal ${kind} failed for ${peerId}:`, cause),
    })
    this.snapshot = {
      ...IDLE_MEDIA,
      oneCameraAtATime: capturesOneCameraAtATime(),
      muted: settings.muted,
      micId: settings.micId,
      outputId: settings.outputId,
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): MediaSnapshot => this.snapshot

  private update(patch: Partial<MediaSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) listener()
  }

  // --- lifecycle ---

  /**
   * The socket came back. Refresh what a rejoin refreshes, and touch nothing
   * else.
   *
   * dndtable used to rebuild the whole session here, which tore down every
   * `RTCPeerConnection` and renegotiated the mesh for a call whose media path
   * had not gone anywhere (dndtable#66). The connections are independent of the
   * WebSocket and survive a blip on their own; `PeerMesh` already self-heals
   * what does not, through the ICE watchdog and the hello handshake.
   *
   * Two things genuinely change across a rejoin. The socket is a third that
   * looks like it should and does not: `send` is the signaling client's, which
   * writes to whichever socket is open when called, and `PeerMesh`'s
   * `sendSignal` reads `deps.send` at call time — so signalling already goes
   * down the new socket, with nothing to refresh.
   *
   * - **ICE servers.** TURN credentials are minted per join and deliberately
   *   short-lived. `createPc` reads them at peer-creation time, so updating
   *   them in place gives a connection made *later* current credentials while a
   *   live one keeps the ones it allocated with — which are the ones it is
   *   actually using. Handing a working connection new credentials would mean
   *   replacing it, which is the interruption itself.
   * - **Who is in the room.** See `reconcilePeers`: a peer who arrived while
   *   we were away greeted a socket that was closed, and the server drops a
   *   relayed signal rather than queueing it.
   */
  rejoin(next: { iceServers: IceServerConfig[]; inRoom: readonly string[] }): void {
    if (this.stopped) return
    // Mutated rather than replaced: PeerMesh's callbacks closed over this
    // object at construction, and `createPc` reads `iceServers` off it every
    // time it makes a connection.
    this.deps.iceServers = next.iceServers

    const { greet, drop } = this.reconcileWith(next.inRoom)
    for (const peerId of drop) this.mesh.drop(peerId)
    for (const peerId of greet) {
      if (this.deps.isDevice(peerId)) continue
      this.mesh.greet(peerId)
    }
  }

  /**
   * Someone joined or left while we stayed connected. Only the leaving half is
   * ours: a newcomer greets the room itself, and a hello from us as well would
   * cross with theirs — each one makes the far side tear down the connection
   * the other just started.
   */
  roomChanged(inRoom: readonly string[]): void {
    if (this.stopped) return
    for (const peerId of this.reconcileWith(inRoom).drop) this.mesh.drop(peerId)
  }

  private reconcileWith(inRoom: readonly string[]) {
    return reconcilePeers({ selfId: this.deps.selfId, inRoom, inMesh: this.mesh.ids() })
  }

  start(): void {
    // Mesh signals keep their strict ordering inside PeerMesh's chain; the
    // remaining payload kinds are synchronous and order-independent.
    this.unsubscribeRtc = this.deps.onRtc((from, data) => this.handleRtc(from, data))
    void this.acquireMic()
    this.timers.push(
      setInterval(() => this.speakingTick(), 150),
      setInterval(() => this.toneTick(), DETECT_INTERVAL_MS),
      setInterval(() => this.statsTick(), 1000),
    )
  }

  stop(): void {
    this.stopped = true
    this.views.stop()
    this.mesh.shutdown()
    this.unsubscribeRtc?.()
    for (const timer of this.timers) clearInterval(timer)
    navigator.mediaDevices.removeEventListener('devicechange', this.refreshDevices)
    this.beepEl?.pause()
    this.toneTrack?.stop()
    this.analysers.clear()
    for (const camera of this.cameras.values()) {
      camera.stream.getTracks().forEach((t) => t.stop())
    }
    this.cameras.clear()
    this.localStream?.getTracks().forEach((t) => t.stop())
    this.localStream = null
    void this.audioCtx?.close()
    this.audioCtx = null
  }

  // --- public actions ---

  toggleMute = (): void => {
    this.settings.muted = !this.settings.muted
    this.applyMute()
    this.update({ muted: this.settings.muted })
  }

  setMic = async (deviceId: string): Promise<void> => {
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia(this.micConstraints(deviceId))
    } catch {
      // dndtable#233. This used to `return // keep the current mic`, which was wrong
      // twice: it told the user nothing, and on Safari there may be no current
      // mic left to keep. A failed switch is still a SECOND getUserMedia, and
      // media.md records that one ends the first stream's tracks.
      if (this.stopped) return
      const track = this.localStream?.getAudioTracks()[0]
      const plan = planAfterFailedMicSwitch(
        track === undefined ? 'missing' : track.readyState === 'ended' ? 'ended' : 'live',
      )
      let recovered = false
      if (plan.reacquire) {
        try {
          const back = await navigator.mediaDevices.getUserMedia(
            this.micConstraints(this.settings.micId),
          )
          if (this.stopped) {
            back.getTracks().forEach((t) => t.stop())
            return
          }
          this.adoptMicStream(back)
          recovered = true
        } catch {
          // Both the new device and the old one are gone. That IS a session
          // failure rather than a rejected pick, so it says so in the loud way.
          if (!this.stopped) this.update({ status: 'error', mediaError: 'capture-failed' })
          return
        }
      }
      this.update({ deviceError: { kind: 'mic', recovered } })
      return
    }
    if (this.stopped) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    this.adoptMicStream(stream)
    this.settings.micId = deviceId
    // Clearing on success is the other half of reporting: a message that
    // outlives the problem is one nobody trusts the next time.
    this.update({ micId: deviceId, deviceError: null })
  }

  /** Put a capture stream on the air: mute state, every peer's sender, the
   *  volume meter, and stopping whatever it replaced. Shared by a successful
   *  switch and by the recovery path above, so the two cannot drift (dndtable#233). */
  private adoptMicStream(stream: MediaStream): void {
    const newTrack = stream.getAudioTracks()[0]
    const old = this.localStream
    this.localStream = stream
    this.applyMute()
    for (const [, pc] of this.mesh.entries()) {
      const sender = pc.getSenders().find((s) => s.track?.kind === 'audio')
      if (sender) void sender.replaceTrack(newTrack)
    }
    old?.getTracks().forEach((t) => t.stop())
    this.watchVolume(this.deps.selfId, stream)
  }

  setOutput = (deviceId: string): void => {
    // The audio elements apply the sink on render; here we just persist it.
    this.settings.outputId = deviceId
    this.update({ outputId: deviceId })
  }

  /** Turn a camera on, or with `switching`, switch the one on to it: a choice
   *  of camera (Front or Back, a lens) is a switch even before the device has
   *  shown it runs one camera at a time. */
  enableCamera = async (deviceId: string, switching = false): Promise<void> => {
    if (this.cameras.has(deviceId)) return
    // One at a time: switching, not adding. The new camera takes the place of
    // the one on, inside the same feed: the same identity (the feed's place,
    // here and on everyone else's screen, goes by it), the same element on our
    // own tile, and the same outgoing video, its track swapped in place — no
    // renegotiation, so nobody's window is rebuilt. The old camera stops
    // first, so the device is free for the new one rather than muting it.
    const replacing = this.snapshot.oneCameraAtATime || switching ? [...this.cameras.values()][0] : undefined
    // Tap after tap: only the last camera asked for is switched to.
    const request = ++this.cameraRequest
    if (replacing) {
      for (const other of [...this.cameras.values()].slice(1)) this.disableCamera(other.deviceId)
      replacing.framed?.stop()
      replacing.stream.getTracks().forEach((t) => t.stop())
    }
    const open = () =>
      navigator.mediaDevices.getUserMedia({
        video: {
          // Pre-permission device lists can have empty ids (Safari); ask for
          // any camera then and identify it from the acquired track.
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
        },
      })
    let stream: MediaStream
    const superseded = () => replacing !== undefined && request !== this.cameraRequest
    try {
      stream = await open().catch(async (first: unknown) => {
        // Switching: the camera just let go may still be busy. Once more,
        // after a moment, before the feed is given up.
        if (!replacing) throw first
        await new Promise((resolve) => setTimeout(resolve, SWITCH_RETRY_MS))
        return open()
      })
    } catch {
      // A later switch has taken over: it owns the feed now.
      if (superseded()) return
      // The camera being replaced is already stopped: its feed goes too.
      if (replacing) this.disableCamera(replacing.deviceId)
      // Device gone or refused; forget it so we stop retrying on rejoin. The
      // forgetting is right and doing it in silence was not (dndtable#233): the camera
      // vanishes from the panel with no account of why.
      this.settings.savedCameras = this.settings.savedCameras.filter((c) => c.id !== deviceId)
      if (!this.stopped) this.update({ deviceError: { kind: 'camera', recovered: false } })
      return
    }
    const track = stream.getVideoTracks()[0]
    // Key the feed by the id the track actually reports, so the device list
    // (which may only expose real ids after this permission) matches it.
    const realId = track.getSettings().deviceId || deviceId || `cam-${this.cameras.size + 1}`
    // Turned off while the new camera opened: nothing to switch any more.
    const gone = replacing && this.cameras.get(replacing.deviceId) !== replacing
    if (this.stopped || gone || superseded() || (this.cameras.has(realId) && this.cameras.get(realId) !== replacing)) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    track.contentHint = 'motion' // latency over sharpness under pressure
    // Stable feed identity: reuse the saved entry's key when re-enabling a
    // known camera (restore rewrites entry ids first), mint one otherwise.
    const savedEntry = this.settings.savedCameras.find(
      (c) => c.id === realId || c.id === deviceId,
    )
    const zoomRange = readZoomRange(track)
    const startZoom = (track.getSettings() as MediaTrackSettings & { zoom?: number }).zoom
    const baseZoom = zoomRange && typeof startZoom === 'number' ? startZoom : (zoomRange?.min ?? 1)
    const camera: Camera = {
      deviceId: realId,
      // A device that runs one camera at a time has one camera feed, and one
      // identity for it all call: off and on again, on another camera, it is
      // the same window, here and on every other screen.
      feedKey: replacing?.feedKey ?? (this.snapshot.oneCameraAtATime ? this.soleFeedKey : null) ?? savedEntry?.key ?? crypto.randomUUID(),
      label: track.label || `Camera ${this.cameras.size + 1}`,
      stream,
      track,
      framing: FULL_FRAME,
      crop: () => residualFraming(camera.framing, opticalNow(camera)),
      framed: null,
      zoomRange,
      baseZoom,
      zoomWanted: baseZoom,
      zooming: false,
    }
    if (replacing) {
      const was = sentTrack(replacing)
      this.cameras.delete(replacing.deviceId)
      this.settings.savedCameras = this.settings.savedCameras.filter((c) => c.id !== replacing.deviceId)
      this.cameras.set(realId, camera)
      for (const [, pc] of this.mesh.entries()) {
        void pc.getSenders().find((sender) => sender.track === was)?.replaceTrack(track)
      }
    } else {
      this.cameras.set(realId, camera)
      for (const [peerId, pc] of this.mesh.entries()) {
        if (!this.deps.isDevice(peerId)) this.addCameraToPeer(peerId, pc, camera)
      }
    }
    if (this.snapshot.oneCameraAtATime) this.soleFeedKey = camera.feedKey
    this.lastCameraStart = Date.now()
    this.lastStarted = camera
    this.watchTakeover(camera)
    // Persist id AND label AND the stable key: ids rotate between browser
    // sessions (Safari by design); the label re-resolves the device and the
    // key keeps feed identity — and therefore tile layouts — stable.
    this.settings.savedCameras = [
      ...this.settings.savedCameras.filter((c) => c.id !== deviceId && c.id !== realId),
      { id: realId, label: camera.label, key: camera.feedKey },
    ]
    this.publishLocalFeeds()
    // Camera permission may have just unlocked real ids/labels in the list.
    void this.refreshDevices()
  }

  /**
   * A camera muted just as another one started was taken over: the device
   * captures from one camera at a time (iOS Safari mutes the first when a
   * second opens), and a muted camera shows black for as long as it stays
   * on. Turn it off and remember, so the next pick switches cameras.
   *
   * Only right after a start: a locked phone or a backgrounded tab mutes every
   * camera too, and those come back by themselves.
   */
  private watchTakeover(camera: Camera) {
    // A camera the browser ended (unplugged, or taken by another capture) is
    // gone: drop it, rather than leave its tile black for the rest of the call.
    camera.track.addEventListener('ended', () => {
      if (!this.stopped && this.cameras.get(camera.deviceId) === camera) this.disableCamera(camera.deviceId)
    })
    camera.track.addEventListener('mute', () => {
      if (this.stopped || this.cameras.get(camera.deviceId) !== camera) return
      // Only a camera another one started after: the one just started has
      // taken nothing over by muting (iOS can mute a camera as it settles).
      if (camera === this.lastStarted) return
      if (Date.now() - this.lastCameraStart > TAKEOVER_WINDOW_MS) return
      this.disableCamera(camera.deviceId)
      this.update({ oneCameraAtATime: true })
    })
  }

  disableCamera = (deviceId: string): void => {
    const camera = this.cameras.get(deviceId)
    if (!camera) return
    this.cameras.delete(deviceId)
    for (const [, pc] of this.mesh.entries()) {
      const sender = pc.getSenders().find((s) => s.track === sentTrack(camera))
      if (sender) pc.removeTrack(sender) // triggers renegotiation
    }
    camera.framed?.stop()
    camera.stream.getTracks().forEach((t) => t.stop())
    this.settings.savedCameras = this.settings.savedCameras.filter((c) => c.id !== deviceId)
    this.publishLocalFeeds()
    // Announce the shrunken feed set even before renegotiation settles.
    for (const peerId of this.mesh.ids()) this.sendFeedsMeta(peerId)
  }

  /** Receiver → sender: how large this feed is rendered here, in device px. */
  reportViewSize = (peerId: string, feedId: string, width: number): void => {
    const key = `${peerId}/${feedId}`
    const last = this.lastReportedView.get(key)
    // Skip chatter for sub-10% changes; layout nudges shouldn't renegotiate bitrate.
    if (last !== undefined && Math.abs(last - width) / last < 0.1) return
    this.lastReportedView.set(key, width)
    this.deps.send({ t: 'rtc', to: peerId, data: { kind: 'view', feedId, width } })
  }

  measureLag = (peerId: string): void => {
    const initiator = createPingInitiator({
      now: () => performance.now(),
      sendControl: this.sendControl(peerId),
      emitTone: () => this.emitTone(peerId),
      onResult: (ms) => {
        this.initiators.delete(peerId)
        const lagResults = new Map(this.snapshot.lagResults)
        lagResults.set(peerId, ms === null ? null : Math.round(ms))
        this.update({
          lagResults,
          measuring: this.snapshot.measuring === peerId ? null : this.snapshot.measuring,
        })
      },
    })
    this.initiators.set(peerId, initiator)
    this.update({ measuring: peerId })
    initiator.start()
  }

  testLoopback = (): void => {
    if (this.loopback) return
    const selfAnalyser = this.analysers.get(this.deps.selfId)
    if (!selfAnalyser) return
    this.update({ loopTesting: true })
    // Phase 1: listen on the real (processed) voice capture stream.
    this.runLoopbackPhase(selfAnalyser, (ms) => {
      if (ms !== null) {
        this.update({ loopResult: { ms: Math.round(ms), raw: false }, loopTesting: false })
        return
      }
      // Phase 2: echo cancellation likely removed our own beep — retry on an
      // unprocessed capture stream.
      void this.loopbackRawPhase()
    })
  }

  // --- internals ---

  private micConstraints(deviceId: string, processed = true): MediaStreamConstraints {
    return {
      audio: {
        echoCancellation: processed,
        noiseSuppression: processed,
        autoGainControl: processed,
        // 'ideal' falls back to the default device if the saved one is gone.
        ...(deviceId ? { deviceId: { ideal: deviceId } } : {}),
      },
    }
  }

  /** Track enabled state always derives from the persisted mute setting. */
  private applyMute() {
    for (const track of this.localStream?.getAudioTracks() ?? []) {
      track.enabled = !this.settings.muted
    }
  }

  private async acquireMic() {
    // Insecure origins (http on anything but localhost) don't even expose
    // mediaDevices — a different problem than a missing/denied microphone.
    if (!navigator.mediaDevices?.getUserMedia) {
      this.update({ status: 'error', mediaError: 'insecure-origin' })
      return
    }
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia(
        this.micConstraints(this.settings.micId),
      )
    } catch {
      if (!this.stopped) this.update({ status: 'error', mediaError: 'capture-failed' })
      return
    }
    if (this.stopped) {
      this.localStream.getTracks().forEach((t) => t.stop())
      return
    }
    this.applyMute()
    // Connections made while capture was starting — someone greeted us during
    // the permission prompt — were populated with no microphone to add. Give
    // them ours now; addTrack renegotiates the connection in place. Without
    // this they would hear nothing from us for the rest of the call, while we
    // heard them (inherited from dndtable, found by two calls joining at once).
    for (const [peerId, pc] of this.mesh.entries()) {
      if (this.deps.isDevice(peerId)) continue
      for (const track of this.localStream.getTracks()) pc.addTrack(track, this.localStream)
    }
    this.update({ status: 'on' })
    this.watchVolume(this.deps.selfId, this.localStream)
    void this.refreshDevices()
    navigator.mediaDevices.addEventListener('devicechange', this.refreshDevices)
    // Whoever joins last calls everyone already in the room; negotiation
    // itself is driven by onnegotiationneeded once the peer exists. The hello
    // additionally makes existing peers drop any stale connection to us and
    // reconnect — vital when sessions restart (dev hot reload) and both
    // sides' teardown/offer messages can cross mid-flight.
    for (const peerId of this.deps.initialPeers) {
      if (peerId === this.deps.selfId) continue
      this.mesh.greet(peerId)
    }
    // Restore the cameras this person had enabled last time.
    void this.restoreCameras()
  }

  /**
   * Re-enable the saved cameras. Browsers rotate deviceIds between sessions
   * (a reload is enough in practice), so a saved id that no longer enumerates
   * is resolved by label, or — for the everyday one-camera case, where labels
   * may be unavailable before permission (Safari) — falls back to the only
   * camera there is. An unresolvable entry is KEPT: its device may be back
   * next session, and forgetting it here is how camera restore used to
   * self-destruct on the first reload.
   */
  private async restoreCameras(): Promise<void> {
    const saved = this.settings.savedCameras
    if (saved.length === 0) return
    let inputs: MediaDeviceInfo[] = []
    try {
      inputs = (await navigator.mediaDevices.enumerateDevices()).filter(
        (d) => d.kind === 'videoinput',
      )
    } catch {
      return
    }
    for (const cam of saved) {
      if (this.stopped) return
      let targetId: string | undefined
      if (inputs.some((d) => d.deviceId === cam.id)) {
        targetId = cam.id
      } else {
        const byLabel = inputs.filter((d) => d.label !== '' && d.label === cam.label)
        if (byLabel.length === 1) targetId = byLabel[0].deviceId
        else if (saved.length === 1 && inputs.length === 1) targetId = inputs[0].deviceId
      }
      if (targetId === undefined) continue
      if (targetId !== cam.id) {
        // Rewrite the stale id first so enableCamera's bookkeeping (success
        // and failure alike) operates on the id it was actually given.
        this.settings.savedCameras = this.settings.savedCameras.map((entry) =>
          entry.id === cam.id ? { ...entry, id: targetId } : entry,
        )
      }
      await this.enableCamera(targetId)
    }
  }

  private refreshDevices = async () => {
    let devices: MediaDeviceInfo[]
    try {
      devices = await navigator.mediaDevices.enumerateDevices()
    } catch {
      // The lists stay as they were; the next device change tries again.
      return
    }
    if (this.stopped) return
    this.update({
      mics: devices.filter((d) => d.kind === 'audioinput'),
      outputs: devices.filter((d) => d.kind === 'audiooutput'),
      cameras: devices.filter((d) => d.kind === 'videoinput'),
    })
  }

  private ensureCtx(): AudioContext {
    this.audioCtx ??= new AudioContext({ latencyHint: 'interactive' })
    // Autoplay policy can leave the context suspended, which would silence
    // the analysers and therefore speaking detection and tone probes.
    if (this.audioCtx.state === 'suspended') void this.audioCtx.resume()
    return this.audioCtx
  }

  /** Analysis only — playback stays on <audio> elements. A
      MediaStreamAudioSourceNode does no clock-drift compensation, so its
      buffer (and latency) grows without bound on sample-rate mismatch. */
  private watchVolume(id: string, stream: MediaStream) {
    const ctx = this.ensureCtx()
    const source = ctx.createMediaStreamSource(stream)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = ANALYSER_FFT
    source.connect(analyser)
    this.unwatchVolume(id)
    this.volumeSources.set(id, source)
    this.analysers.set(id, analyser)
  }

  private unwatchVolume(id: string) {
    this.volumeSources.get(id)?.disconnect()
    this.volumeSources.delete(id)
    this.analysers.delete(id)
    this.toneAbove.delete(id)
  }

  private addCameraToPeer(peerId: string, pc: RTCPeerConnection, camera: Camera) {
    // sendEncodings at addTransceiver time so caps apply from the first frame.
    const transceiver = pc.addTransceiver(sentTrack(camera), {
      direction: 'sendonly',
      streams: [camera.stream],
      sendEncodings: [chooseEncoding(1280, 1280)],
    })
    try {
      transceiver.sender.setParameters({
        ...transceiver.sender.getParameters(),
        degradationPreference: 'maintain-framerate', // latency beats resolution
      })
    } catch {
      // Some browsers reject degradationPreference; the encodings still apply.
    }
    // This peer may have told us its render size before it had this track.
    this.views.replay(peerId)
  }

  /** PeerMesh hook: attach our outgoing media and receive handlers to a new pc. */
  private populatePeer(peerId: string, pc: RTCPeerConnection) {
    // Remote devices are send-only: adding our tracks would push media at a
    // participant that must receive nothing.
    if (!this.deps.isDevice(peerId)) {
      for (const track of this.localStream?.getTracks() ?? []) {
        pc.addTrack(track, this.localStream!)
      }
      for (const camera of this.cameras.values()) this.addCameraToPeer(peerId, pc, camera)
    }
    pc.ontrack = (e) => {
      minimizeReceiverBuffer(e.receiver)
      const stream = e.streams[0] ?? new MediaStream([e.track])
      if (e.track.kind === 'audio') {
        this.watchVolume(peerId, stream)
        this.update({ remoteStreams: new Map(this.snapshot.remoteStreams).set(peerId, stream) })
      } else {
        this.feedRegistry.onTrack(peerId, e.transceiver.mid ?? '', stream)
        this.update({ remoteFeeds: this.feedRegistry.resolved() })
      }
    }
  }

  /** PeerMesh hook: the peer's connection is gone; release everything we
   *  kept for it. A rebuilt connection starts from nothing on both ends — the
   *  sender forgot our view sizes, readings describe the connection that
   *  closed — so nothing of the old one may survive here either. */
  private releasePeer(peerId: string) {
    this.speakingGate.forget(peerId)
    this.views.forget(peerId)
    this.feedRegistry.removePeer(peerId)
    this.unwatchVolume(peerId)
    this.prevStats.delete(peerId)
    this.initiators.delete(peerId)
    this.responders.delete(peerId)
    for (const key of this.lastReportedView.keys()) {
      if (key.startsWith(`${peerId}/`)) this.lastReportedView.delete(key)
    }
    const remoteStreams = new Map(this.snapshot.remoteStreams)
    remoteStreams.delete(peerId)
    const latency = new Map(this.snapshot.latency)
    latency.delete(peerId)
    const video = new Map(this.snapshot.video)
    video.delete(peerId)
    this.update({
      remoteFeeds: this.feedRegistry.resolved(),
      remoteStreams,
      latency,
      video,
      // A measurement of a connection that closed will not finish, and its
      // initiator went with it.
      measuring: this.snapshot.measuring === peerId ? null : this.snapshot.measuring,
    })
  }

  /** Tell one peer which of our video mids is which camera. */
  private sendFeedsMeta(peerId: string) {
    const pc = this.mesh.get(peerId)
    if (!pc) return
    const feeds: FeedMeta[] = []
    for (const transceiver of pc.getTransceivers()) {
      if (transceiver.mid === null || transceiver.sender.track?.kind !== 'video') continue
      const camera = [...this.cameras.values()].find((c) => sentTrack(c) === transceiver.sender.track)
      if (camera) feeds.push({ mid: transceiver.mid, feedId: camera.feedKey, label: camera.label })
    }
    this.deps.send({ t: 'rtc', to: peerId, data: { kind: 'feeds', feeds } })
  }

  private publishLocalFeeds() {
    this.update({
      localFeeds: [...this.cameras.values()].map((c) => ({
        feedId: c.feedKey,
        deviceId: c.deviceId,
        label: c.label,
        stream: c.framed?.stream ?? c.stream,
        framing: c.framing,
        camera: c.stream,
        crop: c.crop,
        maxFraming: maxOptical(c) * MAX_FRAMING_SCALE,
        minFraming: minOptical(c),
        facing: facingOf(c.track.getSettings().facingMode, c.label),
      })),
    })
  }

  /**
   * Frame one of our cameras: send only the chosen region of it, zoomed in.
   *
   * The camera's own zoom first — real optical detail; on a phone's
   * multi-lens camera, the telephoto lens — as far as the region still fits
   * in its view, which is centred. Whatever the optics cannot reach (further
   * in, or off the middle) is cropped from the zoomed picture. Out, as wide as
   * the camera's own zoom goes. Everyone receives the framed picture, and our
   * own feed shows it. Nothing is drawn at the whole picture.
   */
  setCameraFraming = (deviceId: string, framing: Framing): void => {
    const camera = this.cameras.get(deviceId)
    if (!camera) return
    const was = sentTrack(camera)
    camera.framing = clampFraming(framing, maxOptical(camera) * MAX_FRAMING_SCALE, minOptical(camera))
    const optical = opticalFactor(camera.framing, maxOptical(camera), minOptical(camera))
    if (camera.zoomRange) this.zoomTo(camera, camera.baseZoom * optical)
    // Drawn for as long as it is framed at all, whether or not a crop is left
    // after the optics: switching between the camera and the drawn picture
    // mid-pinch blanks the picture, for everyone, every time it switches.
    const cropNeeded = camera.framing !== FULL_FRAME
    if (cropNeeded && !camera.framed) {
      const make = this.deps.frameCamera ?? ((stream: MediaStream, crop: () => Framing) => new FramedCamera(stream, crop))
      camera.framed = make(camera.stream, () => residualFraming(camera.framing, opticalNow(camera)))
    } else if (!cropNeeded && camera.framed) {
      camera.framed.stop()
      camera.framed = null
    }
    const now = sentTrack(camera)
    if (now !== was) {
      // Swapped in place: no renegotiation, and the receiver's feed stays the
      // same feed.
      for (const [, pc] of this.mesh.entries()) {
        void pc.getSenders().find((sender) => sender.track === was)?.replaceTrack(now)
      }
    }
    this.publishLocalFeeds()
  }

  /** Ask the camera for a zoom; while one request is in flight, only the
   *  latest asked for follows it. */
  private zoomTo(camera: Camera, zoom: number) {
    camera.zoomWanted = zoom
    if (camera.zooming) return
    camera.zooming = true
    void (async () => {
      let applied: number | null = null
      while (applied !== camera.zoomWanted && this.cameras.get(camera.deviceId) === camera) {
        applied = camera.zoomWanted
        await applyZoom(camera.track, applied)
      }
      camera.zooming = false
    })()
  }

  private handleRtc(from: string, rawData: unknown) {
    // The mesh branch guards itself, but the branches below dereference too —
    // so objecthood is established once, here, for all of them (dndtable#43). Without
    // this the client's safety would rest entirely on the server, and any
    // future relay path would reintroduce the original TypeError.
    if (!isRtcPayload(rawData)) return
    const data = rawData as RtcPayload | { kind?: string }
    if (isMeshSignal(data)) {
      this.mesh.handleSignal(from, data)
      return
    }
    switch ((data as RtcPayload).kind) {
      case 'lag-ping':
        this.responderFor(from).handleControl({ kind: 'lag-ping' })
        return
      case 'lag-armed':
        this.initiators.get(from)?.handleControl({ kind: 'lag-armed' })
        return
      case 'feeds':
        this.feedRegistry.onFeedsMeta(from, (data as RtcPayload).feeds ?? [])
        this.update({ remoteFeeds: this.feedRegistry.resolved() })
        return
      case 'view': {
        const payload = data as RtcPayload
        this.applyViewSize(from, payload.feedId ?? '', payload.width ?? 0)
        return
      }
    }
  }

  /** Scale one receiver's encoding of one camera to its rendered size.
      Held rather than applied outright: this can arrive before the transceiver
      it names can be retuned, and the receiver will not say it twice (dndtable#164). */
  private applyViewSize(peerId: string, feedId: string, viewWidth: number) {
    if (viewWidth <= 0) return
    this.views.want(peerId, feedId, viewWidth)
  }

  /** One attempt at a held request; false means "not yet", not "never". */
  private attemptViewSize({ peerId, feedId, width }: ViewRequest): Promise<boolean> {
    // Receivers name feeds by their stable key, not the runtime deviceId.
    const camera = [...this.cameras.values()].find((c) => c.feedKey === feedId)
    const pc = this.mesh.get(peerId)
    if (!camera || !pc) return Promise.resolve(false)
    const sender = pc.getSenders().find((s) => s.track === sentTrack(camera))
    if (!sender) return Promise.resolve(false)
    return applyViewToSender(sender, camera.track.getSettings().width ?? 1280, width)
  }

  private sendControl(peerId: string) {
    return (control: LagControl) => this.deps.send({ t: 'rtc', to: peerId, data: control })
  }

  private responderFor(peerId: string): PingResponder {
    let responder = this.responders.get(peerId)
    if (!responder) {
      responder = createPingResponder({
        now: () => performance.now(),
        sendControl: this.sendControl(peerId),
        emitTone: () => this.emitTone(peerId),
      })
      this.responders.set(peerId, responder)
    }
    return responder
  }

  /** Swap the outgoing track for a tone briefly — the peer probe's signal. */
  private emitTone(peerId: string) {
    const pc = this.mesh.get(peerId)
    const sender = pc?.getSenders().find((s) => s.track?.kind === 'audio')
    const mic = this.localStream?.getAudioTracks()[0]
    if (!sender || !mic) return
    void sender.replaceTrack(this.ensureToneTrack())
    setTimeout(() => {
      void sender.replaceTrack(mic)
    }, TONE_MS)
  }

  private ensureToneTrack(): MediaStreamTrack {
    if (this.toneTrack) return this.toneTrack
    const ctx = this.ensureCtx()
    const osc = ctx.createOscillator()
    osc.frequency.value = TONE_HZ
    const gain = ctx.createGain()
    gain.gain.value = 0.6
    const dest = ctx.createMediaStreamDestination()
    osc.connect(gain).connect(dest)
    osc.start()
    this.toneTrack = dest.stream.getAudioTracks()[0]
    return this.toneTrack
  }

  private ensureBeep(): HTMLAudioElement {
    if (this.beepEl) return this.beepEl
    // Pre-rendered WAV via a plain element — no WebAudio, no MediaStream —
    // because Safari renders WebAudio-generated streams glitchy ("scrambled").
    const wav = makeToneWav(TONE_HZ, TONE_MS, 44100)
    let bin = ''
    for (let i = 0; i < wav.length; i += 8192) {
      bin += String.fromCharCode(...wav.subarray(i, i + 8192))
    }
    const el = new Audio(`data:audio/wav;base64,${btoa(bin)}`)
    // Match the voices' output device (Chromium only, like the voice elements).
    const sinkable = el as Sinkable
    if (this.settings.outputId && sinkable.setSinkId) {
      void sinkable.setSinkId(this.settings.outputId).catch(() => {})
    }
    this.beepEl = el
    return el
  }

  private playBeep = () => {
    const el = this.ensureBeep()
    el.currentTime = 0
    // Stamp t0 when rendering actually starts, not when play() is called, so
    // element startup time doesn't count against the audio path.
    el.addEventListener('playing', () => this.loopback?.probe.toneEmitted(), { once: true })
    void el.play().catch(() => {})
  }

  private runLoopbackPhase(analyser: AnalyserNode, onResult: (ms: number | null) => void) {
    const probe = createLoopbackProbe({
      now: () => performance.now(),
      emitTone: this.playBeep,
      onResult: (ms) => {
        this.loopback = null
        onResult(ms)
      },
    })
    this.loopback = { probe, analyser, wasAbove: false }
    probe.start()
  }

  private async loopbackRawPhase() {
    let rawStream: MediaStream
    try {
      rawStream = await navigator.mediaDevices.getUserMedia(
        this.micConstraints(this.settings.micId, false),
      )
    } catch {
      this.update({ loopResult: { ms: null, raw: true }, loopTesting: false })
      return
    }
    const ctx = this.ensureCtx()
    const source = ctx.createMediaStreamSource(rawStream)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = ANALYSER_FFT
    source.connect(analyser)
    this.runLoopbackPhase(analyser, (rawMs) => {
      rawStream.getTracks().forEach((t) => t.stop())
      // Safari allows only one live capture at a time, so acquiring the raw
      // test stream can kill the voice track. Re-acquire it if that happened.
      if (this.localStream?.getAudioTracks().every((t) => t.readyState === 'ended')) {
        void this.setMic(this.settings.micId)
      }
      this.update({
        loopResult: { ms: rawMs === null ? null : Math.round(rawMs), raw: true },
        loopTesting: false,
      })
    })
  }

  // --- periodic work ---

  private speakingTick() {
    const at = performance.now()
    for (const [id, analyser] of this.analysers) {
      analyser.getByteTimeDomainData(this.timeBuf)
      let sum = 0
      for (let i = 0; i < this.timeBuf.length; i++) {
        const v = (this.timeBuf[i] - 128) / 128
        sum += v * v
      }
      // The gate holds through the pauses between words; a bare threshold
      // here made every indicator blink several times a sentence.
      this.speakingGate.observe(id, Math.sqrt(sum / this.timeBuf.length) > 0.04, at)
    }
    const now = this.speakingGate.speaking(at)
    const prev = this.snapshot.speaking
    if (prev.size === now.size && [...now].every((id) => prev.has(id))) return
    this.update({ speaking: now })
  }

  /** Fast tone detector; idles cheaply unless a probe is live. */
  private toneTick() {
    const active =
      this.initiators.size > 0 ||
      this.loopback !== null ||
      [...this.responders.values()].some((r) => r.isArmed())
    if (!active || !this.audioCtx) return
    const bin = Math.round(TONE_HZ / (this.audioCtx.sampleRate / ANALYSER_FFT))
    if (this.loopback) {
      // Hold a local ref: toneDetected() can finish the probe and null the
      // shared field from inside its result callback.
      const lb = this.loopback
      lb.analyser.getByteFrequencyData(this.freqBuf)
      const above = this.freqBuf[bin] > TONE_THRESHOLD
      if (above && !lb.wasAbove) lb.probe.toneDetected()
      lb.wasAbove = above
    }
    for (const [id, analyser] of this.analysers) {
      if (id === this.deps.selfId) continue
      analyser.getByteFrequencyData(this.freqBuf)
      const above = this.freqBuf[bin] > TONE_THRESHOLD
      // Rising edge only, so a single tone can't double-trigger.
      if (above && !this.toneAbove.get(id)) {
        this.initiators.get(id)?.toneDetected()
        this.responders.get(id)?.toneDetected()
      }
      this.toneAbove.set(id, above)
    }
  }

  private statsTick() {
    for (const initiator of this.initiators.values()) initiator.poll()
    for (const responder of this.responders.values()) responder.poll()
    this.loopback?.probe.poll()
    this.mesh.watchdogTick()
    // One update() for the whole tick, not one per peer (dndtable#82).
    //
    // Each getStats promise used to call update() itself, so the React tree
    // re-rendered once per peer per second — nine cascades a second at
    // dndtable's ten-player number, where one would do. It also copied both Maps
    // nine times to deliver nine single-key changes.
    //
    // The peers are still polled concurrently; only the notification is
    // collected. `allSettled`, not `all`: a peer whose getStats rejects (it
    // closed mid-tick) must not cost the other eight their readings.
    //
    // The trade, stated: one peer that is slow to answer now delays this tick's
    // readings for every peer, where before each arrived on its own. It does
    // not compound — the interval fires again in a second regardless, so a
    // wedged promise costs one tick's freshness and not the stream of them.
    const peers = [...this.mesh.entries()]
    if (peers.length === 0) return
    void Promise.allSettled(peers.map(([peerId, pc]) => pc.getStats().then((report) => {
      const entries = [...report.values()] as Record<string, unknown>[]
      const prev = this.prevStats.get(peerId)
      this.prevStats.set(peerId, entries)
      return prev ? { peerId, prev, entries } : null
    }))).then((results) => {
      if (this.stopped) return
      const latency = new Map(this.snapshot.latency)
      const video = new Map(this.snapshot.video)
      let changed = false
      for (const result of results) {
        if (result.status !== 'fulfilled' || result.value === null) continue
        const { peerId, prev, entries } = result.value
        latency.set(peerId, deriveLatency(prev, entries))
        // Same two snapshots, second reading: one poll serves both the
        // developer panel and the person-facing verdict, so nothing extra is
        // asked of the connection and nothing here runs per frame.
        video.set(peerId, deriveVideoHealth(prev, entries))
        changed = true
      }
      // The first tick after a peer joins has no previous sample for it, so
      // there is nothing to derive and nothing to notify about. Without this,
      // every tick before the second sample would re-render for no change.
      if (changed) this.update({ latency, video })
    })
  }
}
