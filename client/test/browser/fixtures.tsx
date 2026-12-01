import { FULL_FRAME, IDLE_MEDIA, type LocalFeed, type MediaSnapshot } from '@screen-sharing/lib'

// Fixtures for the client's browser tests. A `MediaSnapshot` is plain data, so
// a component can be mounted without a server, a socket or a mock of our own
// code; what is faked is the edge — the streams — and those are real.

/**
 * A media snapshot with real `MediaStream`s. A browser can make one without a
 * camera or a permission prompt — `canvas.captureStream()` — so the video
 * elements get something genuinely playable rather than a mock that would
 * hide, say, a component reading `stream.getTracks()`.
 */
export function makeMedia(feedCount = 2): MediaSnapshot {
  const localFeeds: LocalFeed[] = []
  for (let i = 0; i < feedCount; i++) {
    const canvas = document.createElement('canvas')
    canvas.width = 160
    canvas.height = 90
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.fillStyle = i % 2 === 0 ? '#3a5a7a' : '#7a3a5a'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    const stream = canvas.captureStream(1)
    localFeeds.push({
      feedId: `cam${i}`,
      deviceId: `device-cam${i}`,
      framing: FULL_FRAME,
      maxFraming: 5,
      minFraming: 1,
      facing: null,
      label: `Camera ${i + 1}`,
      stream,
      camera: stream,
      crop: () => FULL_FRAME,
    })
  }
  return { ...IDLE_MEDIA, status: 'on', speaking: new Set(), localFeeds }
}
