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
