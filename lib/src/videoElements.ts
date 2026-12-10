import type { Peer, RemoteDevice } from '@screen-sharing/protocol'
import { FULL_FRAME, type Framing } from './framing.js'

const whole = () => FULL_FRAME
import type { LocalFeed } from './mediaSession.js'
import type { RemoteFeed } from './videoFeeds.js'

/** One camera, as an element to put in the page. */
export interface CallVideo {
  /** Stable while the camera is on: `<peer>/<feed>`, or `self/<feed>`. */
  key: string
  /** Whose camera: a peer, a paired device's id, or null for our own. */
  peerId: string | null
  feedId: string
  /** Who it is, for a caption: the person, or "Ann · iPhone" for a device. */
  name: string
  /** The camera's own label ("FaceTime HD Camera"). */
  label: string
  /** To be shown as a mirror: our own camera when it faces us. The element
   *  is left unstyled — a CSS transform on a video is drawn wrongly by iOS
   *  Safari — so the page mirrors its container. */
  mirrored: boolean
  /** The region of the element's picture that is sent, as the camera's own
   *  zoom catches up: our own camera when framed, otherwise the whole. The
   *  page shows that region by laying the element out, not by transforming
   *  it. */
  crop: () => Framing
  /** Ready to append: playing, muted (voices play elsewhere, never here),
   *  inline on phones. Removed from the page when the camera goes. */
  video: HTMLVideoElement
}

export type Facing = 'user' | 'environment' | null

/** Which way a camera faces: as the browser says, or else as its name says
 *  ("Back Camera"); null when neither tells. */
export function facingOf(facingMode: string | undefined, label: string): Facing {
  if (facingMode === 'user' || facingMode === 'environment') return facingMode
  if (/\b(back|rear)\b/i.test(label)) return 'environment'
  if (/\bfront\b/i.test(label)) return 'user'
  return null
}

/** Shown as a mirror: our own camera, unless it faces away from us — a webcam
 *  that does not say is facing us. Never anyone else's. */
export function isMirrored(peerId: string | null, facing: Facing): boolean {
  return peerId === null && facing !== 'environment'
}

/**
 * How wide a video's picture is drawn, in CSS pixels: what its sender should
 * send. Not the box: `cover` scales the picture until it fills the box, so it
 * may overflow it; `contain` until it fits, so it may sit narrower inside.
 * `box` is the element as laid out on screen, zoom and all.
 */
export function drawnWidth(box: { width: number; height: number }, videoWidth: number, videoHeight: number, fit: string): number {
  // Stretched to the box: as wide as it.
  if (fit === 'fill' || videoWidth <= 0 || videoHeight <= 0) return box.width
  const scale = fit === 'contain' ? Math.min(box.width / videoWidth, box.height / videoHeight) : Math.max(box.width / videoWidth, box.height / videoHeight)
  return videoWidth * scale
}

/** Who a media peer is, in words: a person, or a person's paired device. */
export function nameOf(peerId: string, peers: readonly Peer[], devices: readonly RemoteDevice[]): string {
  const peer = peers.find((p) => p.id === peerId)
  if (peer) return peer.name || peer.id
  const device = devices.find((d) => d.id === peerId)
  if (!device) return peerId
  const owner = peers.find((p) => p.id === device.ownerId)
  return owner ? `${owner.name || owner.id} · ${device.label}` : device.label
}

/**
 * The `<video>` elements for a call's cameras, kept across snapshots: a new
 * element for the same stream would restart its playback.
 *
 * Each element of someone else's camera reports how wide it is drawn, in
 * device pixels, so the sender encodes no larger than what is shown.
 */
export class VideoElements {
  private entries = new Map<string, { video: HTMLVideoElement; stop: () => void }>()
  private last: CallVideo[] = []

  constructor(private readonly reportViewSize: (peerId: string, feedId: string, width: number) => void) {}

  /** The videos for these feeds; the same array while nothing changed. */
  sync(
    local: readonly LocalFeed[],
    remote: readonly RemoteFeed<MediaStream>[],
    selfId: string | null,
    peers: readonly Peer[],
    devices: readonly RemoteDevice[],
  ): CallVideo[] {
    const wanted = [
      // Our own camera plays the camera itself; the page shows the region
      // `crop` says is sent, by laying the element out.
      ...local.map((feed) => ({
        key: `self/${feed.feedId}`,
        peerId: null,
        feedId: feed.feedId,
        name: selfId ? nameOf(selfId, peers, devices) : '',
        label: feed.label,
        mirrored: isMirrored(null, feed.facing),
        stream: feed.camera,
        crop: feed.crop,
      })),
      ...remote.map((feed) => ({
        key: `${feed.peerId}/${feed.feedId}`,
        peerId: feed.peerId,
        feedId: feed.feedId,
        name: nameOf(feed.peerId, peers, devices),
        label: feed.label,
        mirrored: false,
        stream: feed.stream,
        crop: whole,
      })),
    ]
    const keys = new Set(wanted.map((w) => w.key))
    for (const [key, entry] of this.entries) {
      if (keys.has(key)) continue
      entry.stop()
      this.entries.delete(key)
    }
    const videos = wanted.map(({ stream, ...rest }) => ({ ...rest, video: this.element(rest.key, rest.peerId, rest.feedId, stream) }))
    const same =
      videos.length === this.last.length &&
      videos.every((v, i) => {
        const was = this.last[i]
        return (
          was.key === v.key &&
          was.video === v.video &&
          was.name === v.name &&
          was.label === v.label &&
          was.mirrored === v.mirrored &&
          // Another camera in the same feed: its own crop.
          was.crop === v.crop
        )
      })
    if (!same) this.last = videos
    return this.last
  }

  stop(): void {
    for (const entry of this.entries.values()) entry.stop()
    this.entries.clear()
    this.last = []
  }

  private element(key: string, peerId: string | null, feedId: string, stream: MediaStream): HTMLVideoElement {
    const existing = this.entries.get(key)
    if (existing) {
      if (existing.video.srcObject !== stream) existing.video.srcObject = stream
      return existing.video
    }
    const video = document.createElement('video')
    video.autoplay = true
    video.playsInline = true
    video.muted = true
    video.srcObject = stream
    // Paused, an element stays paused: autoplay starts it once. A browser
    // pauses one that leaves the page, even for the moment a feed moves to
    // another tile, and iOS pauses them in the background: the picture froze
    // for good. A call's video is never meant to be paused, so it is resumed
    // whenever it is on a visible page — at once, and checked every second
    // for a pause that came while it was off the page. A browser that refuses
    // to play without a tap (iOS in Low Power Mode) is asked again at the
    // next tap or key, not every second.
    let refused = false
    const resume = () => {
      if (refused || !video.paused || !video.isConnected || document.visibilityState !== 'visible') return
      video.play().catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'NotAllowedError') refused = true
        // Otherwise interrupted (a new picture, a pause): the next check tries again.
      })
    }
    const tapped = () => {
      refused = false
      resume()
    }
    video.addEventListener('pause', resume)
    document.addEventListener('visibilitychange', resume)
    document.addEventListener('pointerdown', tapped)
    document.addEventListener('keydown', tapped)
    const resuming = setInterval(resume, 1000)
    let observer: ResizeObserver | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    let every: ReturnType<typeof setInterval> | null = null
    if (peerId !== null) {
      // Measured as drawn on screen, the clipped part included: a page that
      // zooms in draws it larger. A size inherited from an ancestor can
      // change with nothing firing here, so it is also measured once a
      // second; repeats within 10% are never sent.
      const report = () => {
        const box = video.getBoundingClientRect()
        if (box.width === 0) return
        const fit = getComputedStyle(video).objectFit
        const width = Math.round(drawnWidth(box, video.videoWidth, video.videoHeight, fit) * (window.devicePixelRatio || 1))
        if (width > 0) this.reportViewSize(peerId, feedId, width)
      }
      observer = new ResizeObserver(() => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(report, 300) // settle before renegotiating bitrate
      })
      observer.observe(video)
      video.addEventListener('resize', report)
      every = setInterval(report, 1000)
    }
    this.entries.set(key, {
      video,
      stop: () => {
        video.removeEventListener('pause', resume)
        document.removeEventListener('visibilitychange', resume)
        document.removeEventListener('pointerdown', tapped)
        document.removeEventListener('keydown', tapped)
        clearInterval(resuming)
        observer?.disconnect()
        if (timer) clearTimeout(timer)
        if (every) clearInterval(every)
        video.srcObject = null
        video.remove()
      },
    })
    return video
  }
}
