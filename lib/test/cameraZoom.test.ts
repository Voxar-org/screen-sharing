import { afterEach, describe, expect, test, vi } from 'vitest'
import { startedSession } from './fakeSession.js'

// Zooming your own camera changes what everyone receives: it is the camera's
// own zoom, where the browser exposes one, never a crop of the picture.

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('zooming your own camera', () => {
  test('a camera that can zoom says how far, and where it is now', async () => {
    const { session } = startedSession()
    await session.enableCamera('zoom-back')
    expect(session.getSnapshot().localFeeds[0].zoom).toEqual({ min: 1, max: 4, step: 0.1, value: 1 })
    session.stop()
  })

  test('zooming applies it to the camera, kept within what it can do', async () => {
    const { session, cameras } = startedSession()
    await session.enableCamera('zoom-back')
    await session.setCameraZoom('zoom-back', 2.5)
    expect(cameras.get('zoom-back')!.zoom).toBe(2.5)
    expect(session.getSnapshot().localFeeds[0].zoom?.value).toBe(2.5)
    await session.setCameraZoom('zoom-back', 99)
    expect(session.getSnapshot().localFeeds[0].zoom?.value).toBe(4)
    session.stop()
  })

  test('a camera that cannot zoom has no zoom, and asking changes nothing', async () => {
    const { session, cameras } = startedSession()
    await session.enableCamera('cam-1')
    expect(session.getSnapshot().localFeeds[0].zoom).toBeNull()
    await session.setCameraZoom('cam-1', 2)
    expect(cameras.get('cam-1')!.applied).toEqual([])
    session.stop()
  })
})
