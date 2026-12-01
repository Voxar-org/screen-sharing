import { cropRect, type Framing } from './framing.js'

/**
 * A camera, cropped: the region chosen, drawn to a canvas at the camera's own
 * size, and sent as that canvas's stream.
 *
 * The part of framing the camera's own zoom cannot do: zooming further than
 * its optics, or anywhere but its centre. Works with every camera and browser.
 * The trade, stated: the picture is drawn once more per frame on this device,
 * and zoomed in it carries fewer real pixels (a 2× crop of a 1280-wide camera
 * is 640 pixels of detail, scaled up).
 *
 * Drawn on a timer rather than per animation frame: a call keeps sending while
 * its tab is in the background, where animation frames stop altogether.
 */
/** What the session needs of a framed camera. */
export interface FramedLike {
  readonly stream: MediaStream
  readonly track: MediaStreamTrack
  stop(): void
}

export class FramedCamera implements FramedLike {
  readonly stream: MediaStream
  readonly track: MediaStreamTrack
  private readonly source = document.createElement('video')
  private readonly timer: ReturnType<typeof setInterval>

  /** `crop`: the region to draw, asked every frame — it follows the camera's
   *  own zoom as that catches up. */
  constructor(camera: MediaStream, crop: () => Framing, fps = 30) {
    const settings = camera.getVideoTracks()[0]?.getSettings() ?? {}
    const canvas = document.createElement('canvas')
    canvas.width = settings.width ?? 1280
    canvas.height = settings.height ?? 720
    const ctx = canvas.getContext('2d')!

    this.source.muted = true
    this.source.playsInline = true
    this.source.srcObject = camera
    void this.source.play().catch(() => {
      // Autoplay of a muted video is allowed everywhere; nothing to recover.
    })

    this.timer = setInterval(() => {
      const { videoWidth: w, videoHeight: h } = this.source
      if (w === 0 || h === 0) return
      // The camera's own size, followed as it changes (a phone turning): a
      // canvas of the old shape would draw the crop stretched.
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }
      const { sx, sy, sw, sh } = cropRect(crop(), w, h)
      ctx.drawImage(this.source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height)
    }, 1000 / fps)

    this.stream = canvas.captureStream(fps)
    this.track = this.stream.getVideoTracks()[0]
    this.track.contentHint = 'motion'
  }

  stop(): void {
    clearInterval(this.timer)
    this.source.srcObject = null
    this.track.stop()
  }
}
