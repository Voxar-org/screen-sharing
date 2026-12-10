import type { IceServerConfig } from '@screen-sharing/protocol'
import { AudioPlayback } from './audioPlayback.js'
import { parseDeviceStatus, type DeviceSettings, type DeviceStatus } from './deviceControl.js'
import { mediaSessionKey, shouldReconcile } from './mediaLifecycle.js'
import { IDLE_MEDIA, MediaSession, type MediaSessionDeps, type MediaSnapshot } from './mediaSession.js'
import { MediaSettings } from './mediaSettings.js'
import { SignalingClient, type SignalingClientOptions, type SignalingSnapshot } from './signalingClient.js'
import type { Framing } from './framing.js'
import type { KeyValueStorage } from './storage.js'
import { VideoElements, type CallVideo } from './videoElements.js'

/**
 * A call: one signaling connection and the media session riding on it.
 *
 * This is the drop-in entry point. A host page constructs one with its server
 * URL, a token (or a function that fetches one) and a room, calls `start()`,
 * subscribes to the snapshot, and renders it however it likes.
 *
 * The decisions here are the ones dndtable kept in its `useMedia` hook: a media
 * session is bound to who we are and nothing a reconnect refreshes, so a Wi-Fi
 * blip does not rebuild the mesh (dndtable#66); a rejoin hands the live session
 * the fresh TURN credentials and the current room, and only once the session's
 * own start-up greeting has happened.
 */

/** What Call needs of a MediaSession; tests substitute a fake. */
export type MediaSessionLike = Pick<
  MediaSession,
  | 'subscribe'
  | 'getSnapshot'
  | 'start'
  | 'stop'
  | 'rejoin'
  | 'roomChanged'
  | 'toggleMute'
  | 'setMic'
  | 'setOutput'
  | 'enableCamera'
  | 'disableCamera'
  | 'setCameraFraming'
  | 'reportViewSize'
  | 'measureLag'
  | 'testLoopback'
>

/** What Call needs of a SignalingClient; tests substitute a fake. */
export type SignalingLike = Pick<
  SignalingClient,
  | 'subscribe'
  | 'getSnapshot'
  | 'start'
  | 'stop'
  | 'leave'
  | 'send'
  | 'onRtc'
  | 'requestDevicePairing'
  | 'revokeDevice'
  | 'clearDeviceToken'
>

export interface CallOptions extends SignalingClientOptions {
  /** Where device preferences persist. Defaults to localStorage. */
  storage?: KeyValueStorage
  /** Prefix for persisted preferences, for a page running two calls. */
  storagePrefix?: string
  /** Where remote voices play. Default: a hidden container the call adds to
   *  <body> and removes when it ends. `false`: the host plays
   *  `media.remoteStreams` itself — through <audio> elements, never WebAudio
   *  (docs/media-lessons.md). */
  audio?: HTMLElement | false
  /** Injection points for tests. */
  signaling?: SignalingLike
  createMediaSession?: (deps: MediaSessionDeps, settings: MediaSettings) => MediaSessionLike
}

export interface CallSnapshot {
  connection: SignalingSnapshot
  media: MediaSnapshot
  /** What each of OUR paired devices last reported: its settings and what it
   *  can do. Absent until the device answers. */
  deviceStatus: ReadonlyMap<string, DeviceStatus>
  /** Every camera in the call, ours first, as a `<video>` to put in the page. */
  videos: readonly CallVideo[]
}

export class Call {
  private readonly signaling: SignalingLike
  private readonly settings: MediaSettings
  private readonly createSession: (deps: MediaSessionDeps, settings: MediaSettings) => MediaSessionLike
  private session: MediaSessionLike | null = null
  private sessionKey: string | null = null
  private unsubscribeSession: (() => void) | null = null
  private unsubscribeSignaling: (() => void) | null = null
  private listeners = new Set<() => void>()
  private snapshot: CallSnapshot
  /** The servers of the join the session last greeted the room on: start()
   *  greets on the first, and every init after carries fresh ones, so a
   *  different value means a rejoin that has not been reconciled yet. */
  private greetedOn: IceServerConfig[] | null = null
  /** The room as the session last saw it, so only a real change reconciles. */
  private reconciled: { peers: unknown; devices: unknown } | null = null
  private readonly audioOption: HTMLElement | false | undefined
  private playback: AudioPlayback | null = null
  /** The container the call made for itself, removed again at the end. */
  private ownAudioContainer: HTMLElement | null = null
  private deviceStatus: ReadonlyMap<string, DeviceStatus> = new Map()
  /** Our devices seen online, so each is asked for its state once per visit. */
  private devicesAsked = new Set<string>()
  private unsubscribeRtc: (() => void) | null = null
  /** Through the property, so whatever `reportViewSize` is now gets called. */
  private readonly videoElements = new VideoElements((peerId, feedId, width) => this.reportViewSize(peerId, feedId, width))

  constructor(options: CallOptions) {
    this.signaling = options.signaling ?? new SignalingClient(options)
    this.settings = new MediaSettings(options.storage ?? localStorage, options.storagePrefix)
    this.createSession = options.createMediaSession ?? ((deps, settings) => new MediaSession(deps, settings))
    this.snapshot = { connection: this.signaling.getSnapshot(), media: IDLE_MEDIA, deviceStatus: this.deviceStatus, videos: [] }
    this.audioOption = options.audio
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): CallSnapshot => this.snapshot

  start(): void {
    if (this.audioOption !== false) {
      let container = this.audioOption
      if (container === undefined) {
        container = this.ownAudioContainer = document.createElement('div')
        container.hidden = true
        document.body.append(container)
      }
      this.playback = new AudioPlayback(container)
    }
    this.unsubscribeSignaling = this.signaling.subscribe(() => this.sync())
    this.unsubscribeRtc = this.signaling.onRtc((from, data) => this.handleDeviceReport(from, data))
    this.signaling.start()
    this.sync()
  }

  /** Close the connection without saying goodbye: the room holds our place for
   *  the reconnect grace period, as it would for a reload. */
  stop(): void {
    this.unsubscribeSignaling?.()
    this.unsubscribeRtc?.()
    this.signaling.stop()
    this.endSession()
    this.endPlayback()
  }

  /** Leave on purpose: the room is told at once and our devices go with us. */
  leave(): void {
    this.unsubscribeSignaling?.()
    this.unsubscribeRtc?.()
    this.signaling.leave()
    this.endSession()
    this.endPlayback()
  }

  private endPlayback() {
    this.videoElements.stop()
    this.snapshot = { ...this.snapshot, videos: [] }
    this.playback?.stop()
    this.playback = null
    this.ownAudioContainer?.remove()
    this.ownAudioContainer = null
  }

  // --- actions ---

  toggleMute = (): void => this.session?.toggleMute()
  setMic = (deviceId: string): void => void this.session?.setMic(deviceId)
  setOutput = (deviceId: string): void => this.session?.setOutput(deviceId)
  enableCamera = (deviceId: string): void => void this.session?.enableCamera(deviceId)
  /** Switch the camera on to another, in the same feed: Front or Back, a lens. */
  switchCamera = (deviceId: string): void => void this.session?.enableCamera(deviceId, true)
  disableCamera = (deviceId: string): void => this.session?.disableCamera(deviceId)
  /** Frame one of our cameras: send only a region of it, zoomed in (see
   *  `Framing`). `media.localFeeds[].framing` is where it is now. */
  setCameraFraming = (deviceId: string, framing: Framing): void => this.session?.setCameraFraming(deviceId, framing)
  /** Tell a sender how wide its feed renders here, in device pixels, so it can
   *  scale its encoding to what is actually shown. */
  reportViewSize = (peerId: string, feedId: string, width: number): void =>
    this.session?.reportViewSize(peerId, feedId, width)
  measureLag = (peerId: string): void => this.session?.measureLag(peerId)
  testLoopback = (): void => this.session?.testLoopback()
  requestDevicePairing = (): void => this.signaling.requestDevicePairing()
  revokeDevice = (id: string): void => this.signaling.revokeDevice(id)
  clearDeviceToken = (): void => this.signaling.clearDeviceToken()
  /** Change one of our paired devices' settings. The device validates the
   *  patch itself and reports back what it actually applied. */
  controlDevice = (id: string, patch: Partial<DeviceSettings>): void =>
    this.signaling.send({ t: 'rtc', to: id, data: { kind: 'dev-ctl', patch } })

  // --- internals ---

  private publish() {
    const connection = this.signaling.getSnapshot()
    const media = this.session?.getSnapshot() ?? IDLE_MEDIA
    const deviceStatus = this.deviceStatus
    if (
      connection === this.snapshot.connection &&
      media === this.snapshot.media &&
      deviceStatus === this.snapshot.deviceStatus
    ) {
      return
    }
    const videos = this.videoElements.sync(media.localFeeds, media.remoteFeeds, connection.selfId, connection.peers, connection.devices)
    this.snapshot = { connection, media, deviceStatus, videos }
    this.playback?.sync(media.remoteStreams, media.outputId)
    for (const listener of this.listeners) listener()
  }

  private sync() {
    const connection = this.signaling.getSnapshot()
    const key = mediaSessionKey(connection.status, connection.selfId)
    if (key !== this.sessionKey) {
      this.endSession()
      this.sessionKey = key
      if (key !== null && connection.selfId !== null) this.beginSession(connection.selfId, connection)
    }
    this.reconcile()
    this.trackOwnDevices(connection)
    this.publish()
  }

  /** Ask each of our devices that came online for its state — it may have
   *  been running since before we (re)loaded — and forget devices that went. */
  private trackOwnDevices(connection: SignalingSnapshot) {
    const online = new Set(
      connection.devices
        .filter((device) => device.ownerId === connection.selfId && device.online)
        .map((device) => device.id),
    )
    for (const id of online) {
      if (this.devicesAsked.has(id)) continue
      this.devicesAsked.add(id)
      this.signaling.send({ t: 'rtc', to: id, data: { kind: 'dev-status-req' } })
    }
    for (const id of this.devicesAsked) if (!online.has(id)) this.devicesAsked.delete(id)
    const present = new Set(connection.devices.map((device) => device.id))
    if ([...this.deviceStatus.keys()].some((id) => !present.has(id))) {
      this.deviceStatus = new Map([...this.deviceStatus].filter(([id]) => present.has(id)))
    }
  }

  private handleDeviceReport(from: string, data: unknown) {
    const connection = this.signaling.getSnapshot()
    const ours = connection.devices.some((device) => device.id === from && device.ownerId === connection.selfId)
    if (!ours) return
    const status = parseDeviceStatus(data)
    if (!status) return
    this.deviceStatus = new Map(this.deviceStatus).set(from, status)
    this.publish()
  }

  private beginSession(selfId: string, connection: SignalingSnapshot) {
    const session = this.createSession(
      {
        selfId,
        initialPeers: connection.initialPeers,
        iceServers: connection.iceServers,
        send: this.signaling.send,
        onRtc: this.signaling.onRtc,
        isDevice: (id) => this.signaling.getSnapshot().devices.some((device) => device.id === id),
      },
      this.settings,
    )
    this.session = session
    this.greetedOn = connection.iceServers
    this.reconciled = null
    this.unsubscribeSession = session.subscribe(() => {
      this.reconcile()
      this.publish()
    })
    session.start()
  }

  private endSession() {
    this.unsubscribeSession?.()
    this.unsubscribeSession = null
    this.session?.stop()
    this.session = null
    this.sessionKey = null
    this.publish()
  }

  /** Hand the live session what actually changed: after a rejoin, fresh
   *  servers and the room to greet; otherwise only who left. */
  private reconcile() {
    const session = this.session
    if (!session) return
    const connection = this.signaling.getSnapshot()
    if (!shouldReconcile(connection.status, session.getSnapshot().status)) return
    const rejoined = connection.iceServers !== this.greetedOn
    const last = this.reconciled
    if (!rejoined && last && last.peers === connection.peers && last.devices === connection.devices) return
    this.reconciled = { peers: connection.peers, devices: connection.devices }
    // Online devices are members too: their connections live in the same
    // mesh, and leaving them out would cut a phone's camera every time
    // anyone joined or left.
    const inRoom = [
      ...connection.peers.map((peer) => peer.id),
      ...connection.devices.filter((device) => device.online).map((device) => device.id),
    ]
    if (!rejoined) return session.roomChanged(inRoom)
    this.greetedOn = connection.iceServers
    // The current room, not the frozen first roster: a peer who joined while
    // we were disconnected greeted a socket that was closed, and nothing
    // queued it.
    session.rejoin({ iceServers: connection.iceServers, inRoom })
  }
}
