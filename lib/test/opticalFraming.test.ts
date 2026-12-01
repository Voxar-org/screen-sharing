import { afterEach, describe, expect, test, vi } from 'vitest'
import { startedSession } from './fakeSession.js'

// Framing what you send uses the camera's own zoom first — real optical
// detail; on an iPhone's multi-lens camera, the telephoto lens — and crops
// only what the optics cannot reach. Fake cameras named `zoom-…` zoom 1×–4×.

afterEach(() => vi.unstubAllGlobals())

const sending = (session: ReturnType<typeof startedSession>['session']) => session.getSnapshot().localFeeds[0]

describe('optical zoom first', () => {
  test('a region in the middle is all optical: the camera zooms, and nothing is cropped', async () => {
    const { session, cameras, framed } = startedSession()
    await session.enableCamera('zoom-back')
    session.setCameraFraming('zoom-back', { scale: 2, cx: 0.5, cy: 0.5 })
    await vi.waitFor(() => expect(cameras.get('zoom-back')!.zoom).toBe(2))
    // Drawn whole while framed, so a pinch never swaps tracks (see below).
    expect(framed[0].crop()).toEqual({ scale: 1, cx: 0.5, cy: 0.5 })
    expect(sending(session).framing).toEqual({ scale: 2, cx: 0.5, cy: 0.5 })
    session.stop()
  })

  test('past what the lens reaches, the rest is cropped', async () => {
    const { session, cameras, framed } = startedSession()
    await session.enableCamera('zoom-back')
    session.setCameraFraming('zoom-back', { scale: 6, cx: 0.5, cy: 0.5 })
    await vi.waitFor(() => expect(cameras.get('zoom-back')!.zoom).toBe(4))
    expect(framed).toHaveLength(1)
    // The crop is worked out from the zoom the camera has actually reached.
    expect(framed[0].crop()).toEqual({ scale: 1.5, cx: 0.5, cy: 0.5 })
    session.stop()
  })

  test('a region off the middle zooms only as far as it still fits, and crops the rest', async () => {
    const { session, cameras, framed } = startedSession()
    await session.enableCamera('zoom-back')
    session.setCameraFraming('zoom-back', { scale: 2, cx: 0.25, cy: 0.25 })
    expect(cameras.get('zoom-back')!.zoom).toBe(1)
    expect(framed[0].crop()).toEqual({ scale: 2, cx: 0.25, cy: 0.25 })
    session.stop()
  })

  test('the whole picture again: the camera back to its own zoom, the camera sent as it is', async () => {
    const { session, cameras, framed } = startedSession()
    await session.enableCamera('zoom-back')
    session.setCameraFraming('zoom-back', { scale: 6, cx: 0.5, cy: 0.5 })
    session.setCameraFraming('zoom-back', { scale: 1, cx: 0.5, cy: 0.5 })
    await vi.waitFor(() => expect(cameras.get('zoom-back')!.zoom).toBe(1))
    expect(framed[0].stopped).toBe(true)
    expect(sending(session).stream.getVideoTracks()[0]).toBe(cameras.get('zoom-back'))
    session.stop()
  })

  test('how far a camera frames: its own zoom times a crop on top; a camera that cannot zoom, the crop alone', async () => {
    const { session } = startedSession()
    await session.enableCamera('zoom-back')
    await session.enableCamera('cam-1')
    expect(session.getSnapshot().localFeeds.map((f) => f.maxFraming)).toEqual([20, 5])
    session.stop()
  })
})

describe('zooming without flicker', () => {
  test('once framing starts, what is sent stays one track until the whole picture is back', async () => {
    // Swapping between the camera and the drawn crop mid-pinch blanks the
    // picture, for everyone and on our own tile, every time it swaps.
    const { session, framed } = startedSession()
    await session.enableCamera('zoom-back')
    session.setCameraFraming('zoom-back', { scale: 1.2, cx: 0.5, cy: 0.5 })
    const sent = sending(session).stream
    for (const f of [{ scale: 1.5, cx: 0.52, cy: 0.5 }, { scale: 2, cx: 0.5, cy: 0.5 }, { scale: 3, cx: 0.4, cy: 0.6 }, { scale: 1.1, cx: 0.5, cy: 0.5 }]) {
      session.setCameraFraming('zoom-back', f)
      expect(sending(session).stream, JSON.stringify(f)).toBe(sent)
    }
    expect(framed).toHaveLength(1)
    session.setCameraFraming('zoom-back', { scale: 1, cx: 0.5, cy: 0.5 })
    expect(framed[0].stopped).toBe(true)
    session.stop()
  })
})

describe('zooming out', () => {
  test("down to the camera's widest: an iPhone's ultra-wide, below the lens it starts on", async () => {
    const { session, cameras, framed } = startedSession()
    await session.enableCamera('triple-back')
    expect(sending(session).minFraming).toBe(0.5)
    session.setCameraFraming('triple-back', { scale: 0.5, cx: 0.3, cy: 0.8 })
    await vi.waitFor(() => expect(cameras.get('triple-back')!.zoom).toBe(1))
    // Wider than the picture there is nothing to crop, and nothing off-centre.
    expect(sending(session).framing).toEqual({ scale: 0.5, cx: 0.5, cy: 0.5 })
    expect(framed[0]?.crop() ?? { scale: 1, cx: 0.5, cy: 0.5 }).toEqual({ scale: 1, cx: 0.5, cy: 0.5 })
    session.stop()
  })

  test('a camera that cannot zoom does not go wider than it is', async () => {
    const { session } = startedSession()
    await session.enableCamera('cam-1')
    expect(sending(session).minFraming).toBe(1)
    session.setCameraFraming('cam-1', { scale: 0.5, cx: 0.5, cy: 0.5 })
    expect(sending(session).framing).toEqual({ scale: 1, cx: 0.5, cy: 0.5 })
    session.stop()
  })
})
