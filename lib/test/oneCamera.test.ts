import { afterEach, describe, expect, test, vi } from 'vitest'
import { startedSession } from './fakeSession.js'

// iOS captures from one camera at a time: starting a second one blacks out the
// first. Every browser there is WebKit, so the session knows it up front; on
// any other device with the same limit it watches for it.

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const onCameras = (session: ReturnType<typeof startedSession>['session']) =>
  session.getSnapshot().localFeeds.map((feed) => feed.deviceId)

describe('a device that runs one camera at a time', () => {
  test('a camera muted as another starts is turned off, not left black', async () => {
    vi.useFakeTimers()
    const { session, cameras } = startedSession()
    await session.enableCamera('cam-1')
    await session.enableCamera('cam-2')
    cameras.get('cam-1')!.mute()
    expect(onCameras(session)).toEqual(['cam-2'])
    expect(cameras.get('cam-1')!.stopped).toBe(true)
    expect(session.getSnapshot().oneCameraAtATime).toBe(true)
    session.stop()
  })

  test('from then on, picking a camera switches to it', async () => {
    vi.useFakeTimers()
    const { session, cameras } = startedSession()
    await session.enableCamera('cam-1')
    await session.enableCamera('cam-2')
    cameras.get('cam-1')!.mute()
    await session.enableCamera('cam-1')
    expect(onCameras(session)).toEqual(['cam-1'])
    expect(cameras.get('cam-2')!.stopped).toBe(true)
    session.stop()
  })

  test('CONTROL: a camera muted long after the last one started is left alone — a locked phone mutes them all', async () => {
    vi.useFakeTimers()
    const { session, cameras } = startedSession()
    await session.enableCamera('cam-1')
    await session.enableCamera('cam-2')
    await vi.advanceTimersByTimeAsync(10_000)
    cameras.get('cam-1')!.mute()
    expect(onCameras(session)).toEqual(['cam-1', 'cam-2'])
    expect(session.getSnapshot().oneCameraAtATime).toBe(false)
    session.stop()
  })
})

const IPHONE = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1', maxTouchPoints: 5 }
// iPadOS asks for desktop sites and says it is a Mac; only the touch screen gives it away.
const IPAD = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15', maxTouchPoints: 5 }

describe('iOS and iPadOS', () => {
  test('run one camera at a time from the start: a second camera switches, never blacks out the first', async () => {
    for (const device of [IPHONE, IPAD]) {
      const { session, cameras } = startedSession(device)
      expect(session.getSnapshot().oneCameraAtATime, device.userAgent).toBe(true)
      await session.enableCamera('cam-1')
      await session.enableCamera('cam-2')
      expect(onCameras(session)).toEqual(['cam-2'])
      // Let go before the second opened, so the device was free for it.
      expect(cameras.get('cam-1')!.stopped).toBe(true)
      session.stop()
    }
  })

  test('a choice of camera switches even before that is known: Front or Back, a lens', async () => {
    const { session, cameras } = startedSession()
    await session.enableCamera('cam-1')
    await session.enableCamera('cam-2', true)
    expect(onCameras(session)).toEqual(['cam-2'])
    expect(cameras.get('cam-1')!.stopped).toBe(true)
    session.stop()
  })

  test('CONTROL: a desktop browser runs several', async () => {
    const { session } = startedSession()
    expect(session.getSnapshot().oneCameraAtATime).toBe(false)
    await session.enableCamera('cam-1')
    await session.enableCamera('cam-2')
    expect(onCameras(session)).toEqual(['cam-1', 'cam-2'])
    session.stop()
  })
})

describe('a camera the browser ends', () => {
  test('is gone from the call, not left as a black tile', async () => {
    const { session, cameras } = startedSession()
    await session.enableCamera('cam-1')
    await session.enableCamera('cam-2')
    cameras.get('cam-1')!.end()
    expect(onCameras(session)).toEqual(['cam-2'])
    session.stop()
  })
})

describe('switching camera', () => {
  test('is the same feed showing another lens: it keeps its place, on every screen', async () => {
    // A feed is placed by its id, here and on everyone else's screen; a new
    // id for every switch threw the window somewhere else each time.
    const { session } = startedSession(IPHONE)
    await session.enableCamera('cam-1')
    const feed = session.getSnapshot().localFeeds[0].feedId
    await session.enableCamera('cam-2')
    expect(session.getSnapshot().localFeeds.map((f) => [f.deviceId, f.feedId])).toEqual([['cam-2', feed]])
    session.stop()
  })

  test('CONTROL: a camera added beside another is a feed of its own', async () => {
    const { session } = startedSession()
    await session.enableCamera('cam-1')
    await session.enableCamera('cam-2')
    const [a, b] = session.getSnapshot().localFeeds
    expect(a.feedId).not.toBe(b.feedId)
    session.stop()
  })
})

describe('switching camera, underneath', () => {
  test("swaps the camera inside the same feed: what is sent changes in place, nobody renegotiates", async () => {
    // Off and on again, the feed vanished for a moment: our own tile was
    // rebuilt, and every other screen renegotiated and rebuilt its window.
    const { session, cameras, pcs } = startedSession(IPHONE)
    await session.enableCamera('cam-1')
    const pc = pcs[0]
    const senders = pc.senders.length
    const seen: number[] = []
    session.subscribe(() => seen.push(session.getSnapshot().localFeeds.length))
    await session.enableCamera('cam-2')
    expect(seen.every((n) => n === 1)).toBe(true)
    expect(pc.senders.length).toBe(senders)
    expect(pc.senders.map((s) => s.track)).toContain(cameras.get('cam-2'))
    expect(pc.senders.map((s) => s.track)).not.toContain(cameras.get('cam-1'))
    expect(cameras.get('cam-1')!.stopped).toBe(true)
    session.stop()
  })

  test('starts the new camera unframed: it sees another picture', async () => {
    const { session, framed } = startedSession(IPHONE)
    await session.enableCamera('cam-1')
    session.setCameraFraming('cam-1', { scale: 2, cx: 0.3, cy: 0.3 })
    await session.enableCamera('cam-2')
    expect(session.getSnapshot().localFeeds[0].framing).toEqual({ scale: 1, cx: 0.5, cy: 0.5 })
    expect(framed[0].stopped).toBe(true)
    session.stop()
  })
})

describe("a phone's one feed", () => {
  test('keeps one identity for the whole call: off and on again, on another camera, it is the same window', async () => {
    const { session } = startedSession(IPHONE)
    await session.enableCamera('cam-1')
    const feed = session.getSnapshot().localFeeds[0].feedId
    session.disableCamera('cam-1')
    await session.enableCamera('cam-2')
    expect(session.getSnapshot().localFeeds[0].feedId).toBe(feed)
    session.stop()
  })

  test('a camera that will not open on a switch is tried again before the feed is given up', async () => {
    // The camera just let go may still be busy when the next one is asked for.
    const { session, refuseNext } = startedSession(IPHONE)
    await session.enableCamera('cam-1')
    const feed = session.getSnapshot().localFeeds[0].feedId
    refuseNext(1)
    await session.enableCamera('cam-2')
    expect(session.getSnapshot().localFeeds.map((f) => [f.deviceId, f.feedId])).toEqual([['cam-2', feed]])
    session.stop()
  })
})

describe('switching, tap after tap', () => {
  test('the last camera asked for is the one that stays on', async () => {
    const { session, cameras } = startedSession(IPHONE)
    await session.enableCamera('cam-1')
    const second = session.enableCamera('cam-2')
    const third = session.enableCamera('cam-3')
    await Promise.all([second, third])
    expect(session.getSnapshot().localFeeds.map((f) => f.deviceId)).toEqual(['cam-3'])
    expect(cameras.get('cam-2')?.stopped ?? true).toBe(true)
    session.stop()
  })

  test('the camera just switched to is never taken for one taken over, if it mutes', async () => {
    vi.useFakeTimers()
    const { session, cameras } = startedSession()
    await session.enableCamera('cam-1')
    await session.enableCamera('cam-2')
    cameras.get('cam-2')!.mute()
    expect(session.getSnapshot().localFeeds.map((f) => f.deviceId)).toEqual(['cam-1', 'cam-2'])
    session.stop()
  })
})

describe('what our own feed says to show', () => {
  test('one crop per camera, the same until the camera changes', async () => {
    const { session } = startedSession(IPHONE)
    await session.enableCamera('cam-1')
    const first = session.getSnapshot().localFeeds[0].crop
    session.setCameraFraming('cam-1', { scale: 2, cx: 0.5, cy: 0.5 })
    expect(session.getSnapshot().localFeeds[0].crop).toBe(first)
    await session.enableCamera('cam-2')
    const after = session.getSnapshot().localFeeds[0].crop
    expect(after).not.toBe(first)
    expect(after()).toEqual({ scale: 1, cx: 0.5, cy: 0.5 })
    session.stop()
  })
})
