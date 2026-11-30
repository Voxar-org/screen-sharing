import type { IceServerConfig } from '@screen-sharing/protocol'
import { DeviceLink, type LinkState } from './deviceLink.js'
import { browserSocket, type SocketLike } from './socket.js'
import type { KeyValueStorage } from './storage.js'
import {
  controlPatch,
  describeCameras,
  loadDeviceSettings,
  RESOLUTIONS,
  saveDeviceSettings,
  type CameraOption,
  type DeviceCaps,
  type DeviceSettings,
  type ZoomRange,
} from './deviceControl.js'
import { isMeshSignal, PeerMesh } from './peerMesh.js'
import { isRtcPayload } from '@screen-sharing/protocol'
import { applyViewToSender, chooseEncoding } from './videoScaling.js'
import { ViewRequests, type ViewRequest } from './viewRequests.js'

export interface DeviceSnapshot {
  link: LinkState
  deviceId: string | null
  settings: DeviceSettings
  caps: DeviceCaps
  /** Local camera preview (null until capture succeeds or when cam is off). */
  previewStream: MediaStream | null
  /** Players we are currently connected (or connecting) to. */
  peerCount: number
  insecureOrigin: boolean
  camFailed: boolean
  micFailed: boolean
}

/** Feed ids must be unique per owner: a peer can pair several devices, and
    viewers key their layout by owner+feed. The durable pairing id is exactly
    that — stable across the device's reconnects, distinct between devices. */
const camFeedId = (deviceId: string | null) => `device-cam:${deviceId ?? 'pending'}`

/** Camera zoom is a standard capability/constraint Chromium and iOS 17
    Safari expose, but TS's lib.dom doesn't model it yet. */
interface ZoomCapabilities {
  zoom?: { min: number; max: number; step?: number }
}
type ZoomConstraintSet = MediaTrackConstraintSet & { zoom?: number }

function deviceLabel(): string {
  const ua = navigator.userAgent
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua)) return 'iPad'
  if (/Android/.test(ua)) return 'Android'
  return 'Camera'
}

export interface DeviceSessionOptions {
  /** The signaling server's WebSocket endpoint. */
  url: string
  /** The pairing code from the room, on a device's first visit. */
  token?: string | null
  /** The device id the pairing produced, on every visit after it. */
  deviceId?: string | null
  /** Where the credential and settings persist. Defaults to localStorage. */
  storage?: KeyValueStorage
  /** What the room calls this device. Defaults to its kind (iPhone, iPad…). */
  label?: string
  /** Pairing succeeded: the code is spent, so a reload must come back by
   *  device id. Typically rewrites the page URL. */
  onPaired?: (deviceId: string) => void
  connect?: (url: string) => SocketLike
}

/**
 * The remote-camera page's engine: authenticates via DeviceLink, captures
 * camera and/or mic, and offers send-only connections to every peer
 * through PeerMesh. Applies the owner's remote controls (validated in
 * deviceControl) and reports status back. Framework-free; the page binds
 * it with useSyncExternalStore.
 */
export class DeviceSession {
  private snapshot: DeviceSnapshot
  private listeners = new Set<() => void>()
  private stopped = false

  private link: DeviceLink
  private mesh: PeerMesh<RTCPeerConnection> | null = null
  /** Render widths the room reported, held until our sender takes them (dndtable#164).
      One camera, so the feed needs no name — the peer is the whole key. */
  private views = new ViewRequests((request) => this.attemptViewSize(request))
  private ownerId: string | null = null

  private camStream: MediaStream | null = null
  private camTrack: MediaStreamTrack | null = null
  private micRawStream: MediaStream | null = null
  private micOutTrack: MediaStreamTrack | null = null
  private gainNode: GainNode | null = null
  private audioCtx: AudioContext | null = null
  private captureStarted: Promise<void> | null = null

  private readonly storage: KeyValueStorage

  constructor(options: DeviceSessionOptions) {
    this.storage = options.storage ?? localStorage
    const origin = { token: options.token ?? null, deviceId: options.deviceId ?? null }
    this.snapshot = {
      link: 'connecting',
      deviceId: origin.deviceId,
      settings: loadDeviceSettings(this.storage),
      caps: { zoom: null, camLabel: '', cameras: [] },
      previewStream: null,
      peerCount: 0,
      insecureOrigin: false,
      camFailed: false,
      micFailed: false,
    }
    this.link = new DeviceLink(
      {
        connect: () => (options.connect ?? browserSocket)(options.url),
        storage: this.storage,
        label: options.label ?? deviceLabel(),
      },
      {
        onState: (link) => {
          this.update({ link })
          // 'rejected' means the pairing is spent, revoked or expired, and the
          // link has already stopped retrying — nothing will bring it back. A
          // phone that kept its camera open here would go on filming the room
          // after being told to stop, which is the half of revocation the
          // server cannot enforce (dndtable#74). 'incompatible' and
          // 'displaced' (another page took over the pairing) have stopped
          // retrying too. Deliberately only these: a 'reconnecting' socket is
          // coming back, and killing capture on a transient drop would be a
          // worse bug than the one being fixed.
          if (link === 'rejected' || link === 'incompatible' || link === 'displaced') this.stop()
        },
        onPaired: (deviceId) => {
          this.update({ deviceId })
          options.onPaired?.(deviceId)
        },
        onInit: (init) => void this.goLive(init),
        onPeer: (id) => {
          this.mesh?.greet(id)
          this.update({ peerCount: this.mesh?.ids().length ?? 0 })
        },
        onLeave: (id) => {
          this.mesh?.drop(id)
        },
        onRtc: (from, data) => this.handleRtc(from, data),
      },
      origin,
    )
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): DeviceSnapshot => this.snapshot

  start(): void {
    this.link.start()
  }

  /** The phone ending itself: tell the room first, then tear down. Everything
   *  stop() does still has to happen — the camera must actually go off. */
  leave(): void {
    this.link.leave()
    this.stop()
  }

  stop(): void {
    this.stopped = true
    this.views.stop()
    this.mesh?.shutdown()
    this.mesh = null
    this.link.stop()
    navigator.mediaDevices?.removeEventListener('devicechange', this.refreshCameras)
    this.camStream?.getTracks().forEach((t) => t.stop())
    this.micRawStream?.getTracks().forEach((t) => t.stop())
    this.micOutTrack?.stop()
    void this.audioCtx?.close()
    this.audioCtx = null
  }

  /** Local convenience toggles — same path as the owner's remote controls. */
  applyLocal(patch: Partial<DeviceSettings>): void {
    void this.applyPatch(patch)
  }

  private update(patch: Partial<DeviceSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) listener()
  }

  private async goLive(init: {
    deviceId: string
    ownerId: string
    peers: string[]
    iceServers: IceServerConfig[]
  }) {
    this.ownerId = init.ownerId
    this.update({ deviceId: init.deviceId })
    await this.ensureCapture()
    if (this.stopped) return
    // A reconnect gets a fresh mesh: our old pcs died with the old socket's
    // signaling, and greeting re-establishes everything.
    this.mesh?.shutdown()
    this.mesh = new PeerMesh<RTCPeerConnection>({
      // MediaSession ticks its meshes from a stats loop; this one has no
      // loop, so without this the ICE watchdog never ran here at all and a
      // wedged gatherer survived until the page was reloaded — on a phone,
      // whose holder has no console and is not told to (dndtable#308). Same cadence as
      // MediaSession's, for the same escalation thresholds.
      startWatchdog: (tick) => {
        const id = setInterval(tick, 1000)
        return () => clearInterval(id)
      },
      selfId: init.deviceId,
      createPc: () => new RTCPeerConnection({ iceServers: init.iceServers }),
      sendSignal: (to, payload) => this.link.send({ t: 'rtc', to, data: payload }),
      populatePeer: (peerId, pc) => this.populatePeer(peerId, pc),
      onDescriptionSent: (peerId) => this.sendFeedsMeta(peerId),
      onPeerDropped: (peerId) => {
        this.views.forget(peerId)
        this.update({ peerCount: this.mesh?.ids().length ?? 0 })
      },
      // Deliberate, not debug output: this is the only place a refused signal
      // becomes visible, and a caught error never reaches a global handler
      // either (dndtable#232).
      // One line per replacement, and the count is the point: the watchdog
      // replaced the same peer fifteen times during a 30-second wait and said
      // nothing, because dropping a peer is also what an ordinary leave does
      // (dndtable#298). This fires only on the escalation path.
      onPeerReplaced: (peerId, attempt) =>
        console.warn(`peer ${peerId} replaced by the ICE watchdog (attempt ${attempt})`),
      onSignalFault: (peerId, kind, cause) =>
        console.warn(`peer signal ${kind} failed for ${peerId}:`, cause),
    })
    for (const peerId of init.peers) this.mesh.greet(peerId)
    this.update({ peerCount: this.mesh.ids().length })
    this.sendStatus()
  }

  // --- capture ---

  private ensureCapture(): Promise<void> {
    this.captureStarted ??= this.captureAll()
    return this.captureStarted
  }

  private async captureAll(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.update({ insecureOrigin: true, camFailed: true, micFailed: true })
      return
    }
    await Promise.all([this.captureCamera(), this.captureMic()])
  }

  private cameraConstraints(): MediaStreamConstraints {
    const { width, height } = RESOLUTIONS[this.snapshot.settings.resolution]
    const { cameraId } = this.snapshot.settings
    return {
      video: {
        // A chosen camera is exact so we never silently capture a different
        // one; with no choice yet, prefer a rear camera — a device propped up
        // somewhere is nearly always pointed at the room, not at its holder.
        ...(cameraId ? { deviceId: { exact: cameraId } } : { facingMode: { ideal: 'environment' } }),
        width: { ideal: width },
        height: { ideal: height },
        frameRate: { ideal: 30 },
      },
    }
  }

  private async captureCamera(): Promise<void> {
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia(this.cameraConstraints())
    } catch {
      if (!this.stopped) this.update({ camFailed: true })
      return
    }
    if (this.stopped) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    const track = stream.getVideoTracks()[0]
    track.contentHint = 'motion' // latency over sharpness under pressure
    this.camStream = stream
    this.camTrack = track
    const settings = { ...this.snapshot.settings, cameraId: this.trackCameraId(track) }
    const caps: DeviceCaps = {
      zoom: this.readZoomRange(track),
      camLabel: track.label,
      cameras: await this.listCameras(),
    }
    if (settings.zoom !== null && caps.zoom) {
      settings.zoom = Math.min(caps.zoom.max, Math.max(caps.zoom.min, settings.zoom))
      void this.applyZoom(settings.zoom)
    } else {
      settings.zoom = null
    }
    track.enabled = settings.camOn
    this.update({ caps, settings, camFailed: false, previewStream: stream })
    // A camera plugged in or removed mid-session changes the picker's options.
    navigator.mediaDevices.addEventListener('devicechange', this.refreshCameras)
  }

  /** Which camera a live track actually came from (null if it won't say). */
  private trackCameraId(track: MediaStreamTrack): string | null {
    return track.getSettings().deviceId || null
  }

  private async listCameras(): Promise<CameraOption[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return []
    try {
      return describeCameras(await navigator.mediaDevices.enumerateDevices())
    } catch {
      // Enumeration can reject in locked-down configurations; the picker then
      // simply offers nothing and the current camera keeps running.
      return []
    }
  }

  private refreshCameras = async () => {
    const cameras = await this.listCameras()
    if (this.stopped) return
    this.update({ caps: { ...this.snapshot.caps, cameras } })
    this.sendStatus()
  }

  private readZoomRange(track: MediaStreamTrack): ZoomRange | null {
    // getCapabilities is still missing in some browsers (older Firefox).
    if (typeof track.getCapabilities !== 'function') return null
    const zoom = (track.getCapabilities() as MediaTrackCapabilities & ZoomCapabilities).zoom
    if (!zoom || typeof zoom.min !== 'number' || typeof zoom.max !== 'number') return null
    if (zoom.max <= zoom.min) return null
    return { min: zoom.min, max: zoom.max, step: zoom.step ?? 0.1 }
  }

  private async captureMic(): Promise<void> {
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
    } catch {
      if (!this.stopped) this.update({ micFailed: true })
      return
    }
    if (this.stopped) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    // Send-side gain only: capture → gain → destination-track that we send.
    // (Playback through WebAudio stays forbidden; this path never plays out.)
    this.micRawStream = stream
    this.audioCtx = new AudioContext({ latencyHint: 'interactive' })
    const source = this.audioCtx.createMediaStreamSource(stream)
    this.gainNode = this.audioCtx.createGain()
    this.gainNode.gain.value = this.snapshot.settings.gain
    const destination = this.audioCtx.createMediaStreamDestination()
    source.connect(this.gainNode).connect(destination)
    this.micOutTrack = destination.stream.getAudioTracks()[0]
    this.micOutTrack.enabled = this.snapshot.settings.micOn
    this.update({ micFailed: false })
  }

  // --- mesh plumbing ---

  private populatePeer(peerId: string, pc: RTCPeerConnection) {
    if (this.camTrack && this.camStream) {
      const { width } = RESOLUTIONS[this.snapshot.settings.resolution]
      const transceiver = pc.addTransceiver(this.camTrack, {
        direction: 'sendonly',
        streams: [this.camStream],
        sendEncodings: [chooseEncoding(width, width)],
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
    if (this.micOutTrack) {
      pc.addTransceiver(this.micOutTrack, { direction: 'sendonly' })
    }
  }

  private sendFeedsMeta(peerId: string) {
    const pc = this.mesh?.get(peerId)
    if (!pc || !this.camTrack) return
    for (const transceiver of pc.getTransceivers()) {
      if (transceiver.mid === null || transceiver.sender.track !== this.camTrack) continue
      this.link.send({
        t: 'rtc',
        to: peerId,
        data: {
          kind: 'feeds',
          feeds: [
            {
              mid: transceiver.mid,
              feedId: camFeedId(this.snapshot.deviceId),
              label: this.snapshot.caps.camLabel,
            },
          ],
        },
      })
    }
  }

  private handleRtc(from: string, data: unknown) {
    // Objecthood once, for every branch below — see MediaSession.handleRtc (dndtable#43).
    if (!isRtcPayload(data)) return
    const payload = data as { kind?: string; feedId?: string; width?: number }
    if (isMeshSignal(payload)) {
      this.mesh?.handleSignal(from, payload)
      return
    }
    if (payload.kind === 'view') {
      this.applyViewSize(from, payload.width ?? 0)
      return
    }
    if (payload.kind === 'dev-status-req' && from === this.ownerId) {
      this.sendStatus()
      return
    }
    const patch = controlPatch(from, this.ownerId ?? '', data, this.snapshot.caps.zoom)
    if (patch) void this.applyPatch(patch)
  }

  /** Held rather than applied outright: a report can arrive before the
      transceiver it names can be retuned, and the room will not repeat it. */
  private applyViewSize(peerId: string, viewWidth: number) {
    if (viewWidth <= 0) return
    this.views.want(peerId, 'camera', viewWidth)
  }

  /** One attempt at a held request; false means "not yet", not "never". */
  private attemptViewSize({ peerId, width }: ViewRequest): Promise<boolean> {
    const pc = this.mesh?.get(peerId)
    if (!pc || !this.camTrack) return Promise.resolve(false)
    const sender = pc.getSenders().find((s) => s.track === this.camTrack)
    if (!sender) return Promise.resolve(false)
    return applyViewToSender(sender, this.camTrack.getSettings().width ?? 1280, width)
  }

  // --- control application ---

  private async applyPatch(patch: Partial<DeviceSettings>) {
    const previous = this.snapshot.settings
    const settings = { ...previous, ...patch }
    this.update({ settings })
    saveDeviceSettings(this.storage, settings)
    if (patch.micOn !== undefined && this.micOutTrack) this.micOutTrack.enabled = patch.micOn
    if (patch.gain !== undefined && this.gainNode) this.gainNode.gain.value = patch.gain
    if (patch.camOn !== undefined && this.camTrack) this.camTrack.enabled = patch.camOn
    if (patch.zoom !== undefined && patch.zoom !== null) await this.applyZoom(patch.zoom)
    if (patch.resolution !== undefined && patch.resolution !== previous.resolution) {
      await this.applyResolution()
    }
    if (patch.cameraId !== undefined && patch.cameraId !== previous.cameraId) {
      await this.switchCamera(previous.cameraId)
    }
    this.sendStatus()
  }

  private async applyZoom(zoom: number) {
    // `zoom` is a real constraint on capable devices; lib.dom just lacks it.
    const constraints: MediaTrackConstraints = { advanced: [{ zoom } as ZoomConstraintSet] }
    await this.camTrack?.applyConstraints(constraints).catch(() => {
      // The camera refused (e.g. capability changed after a switch); the
      // status we report still reflects the track's actual state.
    })
  }

  private async applyResolution() {
    const { width, height } = RESOLUTIONS[this.snapshot.settings.resolution]
    await this.camTrack
      ?.applyConstraints({ width: { ideal: width }, height: { ideal: height } })
      .catch(() => {
        // Unsupported size; the camera keeps its closest mode.
      })
  }

  /** The selected camera changed: a new capture replaces the sent track in
      place, so viewers see a switch rather than a feed disappearing. */
  private async switchCamera(previousCameraId: string | null) {
    const old = { stream: this.camStream, track: this.camTrack }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia(this.cameraConstraints())
    } catch {
      // That camera is gone or busy: keep the running one and report the
      // truth, so the picker snaps back instead of lying about the source.
      this.update({
        settings: { ...this.snapshot.settings, cameraId: previousCameraId },
      })
      return
    }
    if (this.stopped) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    const track = stream.getVideoTracks()[0]
    track.contentHint = 'motion'
    track.enabled = this.snapshot.settings.camOn
    this.camStream = stream
    this.camTrack = track
    const caps: DeviceCaps = {
      zoom: this.readZoomRange(track),
      camLabel: track.label,
      cameras: this.snapshot.caps.cameras,
    }
    const settings = { ...this.snapshot.settings, cameraId: this.trackCameraId(track) }
    settings.zoom = caps.zoom
      ? Math.min(caps.zoom.max, Math.max(caps.zoom.min, settings.zoom ?? caps.zoom.min))
      : null
    for (const [, pc] of this.mesh?.entries() ?? []) {
      const sender = pc.getSenders().find((s) => s.track === old.track)
      if (sender) void sender.replaceTrack(track)
    }
    old.stream?.getTracks().forEach((t) => t.stop())
    this.update({ caps, settings, previewStream: stream })
    // The label likely changed ("Back Camera" → "Front Camera").
    for (const peerId of this.mesh?.ids() ?? []) this.sendFeedsMeta(peerId)
  }

  private sendStatus() {
    if (!this.ownerId) return
    this.link.send({
      t: 'rtc',
      to: this.ownerId,
      data: { kind: 'dev-status', settings: this.snapshot.settings, caps: this.snapshot.caps },
    })
  }
}
