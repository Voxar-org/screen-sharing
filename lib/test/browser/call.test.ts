import { afterEach, describe, expect, test } from 'vitest'
import { Call } from '../../src/call.js'

// Two calls in one real Chromium, through the real signaling server, with the
// fake camera and microphone the browser project launches with. Everything
// else in the suite fakes one side; this is the check that the pieces, put
// together the way a host page puts them, actually carry media.
//
// What it cannot cover: two machines, real NATs, TURN, or WebKit.

const calls: Call[] = []
afterEach(() => {
  for (const call of calls.splice(0)) call.stop()
})

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}

function join(sub: string, room: string): Call {
  const call = new Call({
    url: `ws://${location.host}/ws`,
    room,
    token: async () => {
      const res = await fetch(`/dev-token?sub=${sub}&name=${sub}`)
      return ((await res.json()) as { token: string }).token
    },
    storage: memoryStorage(),
  })
  calls.push(call)
  call.start()
  return call
}

const room = () => `e2e-${Math.random().toString(36).slice(2, 10)}`
const live = (stream: MediaStream | undefined, kind: 'audio' | 'video') =>
  stream?.getTracks().some((t) => t.kind === kind && t.readyState === 'live') ?? false

describe('two people in a room', () => {
  test('hear each other', async () => {
    const r = room()
    const ann = join('ann', r)
    const bob = join('bob', r)
    await expect.poll(() => live(ann.getSnapshot().media.remoteStreams.get('bob'), 'audio'), { timeout: 15_000 }).toBe(true)
    await expect.poll(() => live(bob.getSnapshot().media.remoteStreams.get('ann'), 'audio'), { timeout: 15_000 }).toBe(true)
    // And it is actually playing: the call put the voice in an <audio> element.
    const playing = [...document.querySelectorAll<HTMLAudioElement>('audio')].map((el) => el.srcObject)
    expect(playing).toContain(ann.getSnapshot().media.remoteStreams.get('bob'))
  }, 40_000)

  test('see a camera once it is turned on', async () => {
    const r = room()
    const ann = join('ann', r)
    const bob = join('bob', r)
    await expect.poll(() => ann.getSnapshot().media.status, { timeout: 10_000 }).toBe('on')
    await expect.poll(() => ann.getSnapshot().media.cameras.length, { timeout: 10_000 }).toBeGreaterThan(0)
    ann.enableCamera(ann.getSnapshot().media.cameras[0].deviceId)
    await expect
      .poll(() => bob.getSnapshot().media.remoteFeeds.filter((f) => f.peerId === 'ann' && live(f.stream, 'video')).length, {
        timeout: 15_000,
      })
      .toBe(1)
    // The feed arrives with the name the sender announced for it.
    expect(bob.getSnapshot().media.remoteFeeds[0].label).toBe(ann.getSnapshot().media.localFeeds[0].label)
  }, 40_000)

  test('a deliberate leave is seen at once, and its media goes', async () => {
    const r = room()
    const ann = join('ann', r)
    const bob = join('bob', r)
    await expect.poll(() => live(ann.getSnapshot().media.remoteStreams.get('bob'), 'audio'), { timeout: 15_000 }).toBe(true)
    bob.leave()
    await expect.poll(() => ann.getSnapshot().connection.peers.map((p) => p.id), { timeout: 5_000 }).toEqual(['ann'])
    await expect.poll(() => ann.getSnapshot().media.remoteStreams.has('bob'), { timeout: 5_000 }).toBe(false)
  }, 40_000)
})

describe('the video to put in your page', () => {
  test('each camera comes as a ready <video>: yours and theirs, sized for the sender, gone when it goes', async () => {
    const r = room()
    const ann = join('ann', r)
    const bob = join('bob', r)
    // What Bob's page draws is reported to the sender; watched from the start.
    const reports: Array<[string, string, number]> = []
    bob.reportViewSize = (peerId, feedId, width) => void reports.push([peerId, feedId, width])
    await expect.poll(() => ann.getSnapshot().media.status, { timeout: 10_000 }).toBe('on')
    await expect.poll(() => ann.getSnapshot().media.cameras.length, { timeout: 10_000 }).toBeGreaterThan(0)
    ann.enableCamera(ann.getSnapshot().media.cameras[0].deviceId)

    // Ann's own camera, for her page: no person to report to.
    await expect.poll(() => ann.getSnapshot().videos.filter((v) => v.peerId === null).length, { timeout: 10_000 }).toBe(1)
    expect(ann.getSnapshot().videos[0].video.srcObject).toBe(ann.getSnapshot().media.localFeeds[0].stream)
    // A webcam facing her is to be shown to her as a mirror; to nobody else.
    // The element itself is left unstyled: iOS draws transformed video wrongly.
    expect(ann.getSnapshot().videos[0].mirrored).toBe(true)
    expect(ann.getSnapshot().videos[0].video.style.transform).toBe('')

    // Ann's camera on Bob's page: an element ready to append.
    await expect.poll(() => bob.getSnapshot().videos.filter((v) => v.peerId === 'ann').length, { timeout: 15_000 }).toBe(1)
    const theirs = bob.getSnapshot().videos.find((v) => v.peerId === 'ann')!
    expect(theirs.name).toBe('ann')
    expect(theirs.video.srcObject).toBe(bob.getSnapshot().media.remoteFeeds[0].stream)
    expect([theirs.video.muted, theirs.video.autoplay, theirs.video.playsInline]).toEqual([true, true, true])
    expect(theirs.mirrored).toBe(false)

    theirs.video.style.width = '320px'
    theirs.video.style.aspectRatio = '16 / 9'
    const zoom = document.createElement('div')
    zoom.append(theirs.video)
    document.body.append(zoom)
    const reportedNow = () => reports.filter(([peer, feed]) => peer === 'ann' && feed === theirs.feedId).at(-1)?.[2]
    await expect.poll(reportedNow, { timeout: 5_000 }).toBe(Math.round(320 * devicePixelRatio))
    // Zoomed into on this page (a pinch, as a CSS transform): the sender is
    // asked for the picture as large as it is now drawn.
    zoom.style.transformOrigin = '0 0'
    zoom.style.transform = 'scale(2)'
    await expect.poll(reportedNow, { timeout: 5_000 }).toBe(Math.round(640 * devicePixelRatio))

    ann.disableCamera(ann.getSnapshot().media.localFeeds[0].deviceId)
    await expect.poll(() => bob.getSnapshot().videos.length, { timeout: 15_000 }).toBe(0)
    // Taken out of the page too, so nothing is left showing a frozen frame.
    expect(theirs.video.isConnected).toBe(false)
  }, 60_000)
})

describe('framing what you send', () => {
  test('a cropped region of your camera goes to everyone, and the whole picture again after', async () => {
    const r = room()
    const ann = join('ann', r)
    const bob = join('bob', r)
    await expect.poll(() => ann.getSnapshot().media.cameras.length, { timeout: 10_000 }).toBeGreaterThan(0)
    ann.enableCamera(ann.getSnapshot().media.cameras[0].deviceId)
    await expect.poll(() => ann.getSnapshot().media.localFeeds.length, { timeout: 10_000 }).toBe(1)
    const camera = ann.getSnapshot().media.localFeeds[0]
    // Sent straight from the camera, or drawn from it.
    const cameraTrack = camera.stream.getVideoTracks()[0]
    const fromCamera = () => ann.getSnapshot().media.localFeeds[0].stream.getVideoTracks()[0] === cameraTrack

    // Chromium's fake camera draws a bright square in each corner of its
    // picture. Framed on the top-left quarter, Bob's top-right corner is no
    // longer a corner of the camera's picture, so no longer bright.
    const topRightGreen = (video: HTMLVideoElement) => {
      const canvas = document.createElement('canvas')
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(video, 0, 0)
      return ctx.getImageData(canvas.width - 4, 4, 1, 1).data[1]
    }
    await expect.poll(() => bob.getSnapshot().videos.some((v) => v.peerId === 'ann'), { timeout: 15_000 }).toBe(true)
    const bobsView = bob.getSnapshot().videos.find((v) => v.peerId === 'ann')!.video
    document.body.append(bobsView)
    await expect.poll(() => bobsView.videoWidth, { timeout: 10_000 }).toBeGreaterThan(0)
    await expect.poll(() => topRightGreen(bobsView), { timeout: 10_000 }).toBeGreaterThan(200)

    ann.setCameraFraming(camera.deviceId, { scale: 2, cx: 0.25, cy: 0.25 })
    await expect.poll(() => ann.getSnapshot().media.localFeeds[0].framing).toEqual({ scale: 2, cx: 0.25, cy: 0.25 })
    await expect.poll(fromCamera).toBe(false)
    // Ann's own tile plays the camera itself, laid out to show the same
    // region: nothing drawn in between, so nothing there to blank it.
    const mine = ann.getSnapshot().videos.find((v) => v.peerId === null)!
    expect(mine.video.srcObject).toBe(camera.stream)
    expect(mine.crop()).toEqual({ scale: 2, cx: 0.25, cy: 0.25 })
    // Bob receives the framed picture, on the same feed.
    await expect.poll(() => topRightGreen(bobsView), { timeout: 10_000 }).toBeLessThan(180)

    ann.setCameraFraming(camera.deviceId, { scale: 1, cx: 0.5, cy: 0.5 })
    await expect.poll(fromCamera).toBe(true)
    await expect.poll(() => topRightGreen(bobsView), { timeout: 10_000 }).toBeGreaterThan(200)
  }, 60_000)
})
