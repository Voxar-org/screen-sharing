import { describe, expect, test } from 'vitest'
import { FULL_FRAME } from '@screen-sharing/lib'
import { IDENTITY, MAX_VIEW_ZOOM, panBy, panFraming, zoomAt, zoomFramingAt } from '../src/pinch.js'

// Zooming into someone's video on your own screen: around the point you
// pinch, never smaller than the tile, and never panned off the picture.

const size = { w: 400, h: 225 }

describe('zooming a view', () => {
  test('around the point pinched: that point stays under the fingers', () => {
    const view = zoomAt(IDENTITY, 2, { x: 100, y: 50 }, size)
    expect(view.scale).toBe(2)
    // The content point under (100, 50) before is still under it after.
    expect(100 * view.scale + view.x).toBeCloseTo(100)
    expect(50 * view.scale + view.y).toBeCloseTo(50)
  })

  test('never below the whole picture, never past the limit', () => {
    expect(zoomAt(IDENTITY, 0.5, { x: 0, y: 0 }, size)).toEqual(IDENTITY)
    expect(zoomAt(IDENTITY, 100, { x: 0, y: 0 }, size).scale).toBe(MAX_VIEW_ZOOM)
  })

  test('zooming back out to the whole picture puts it back in place', () => {
    const zoomed = zoomAt(IDENTITY, 3, { x: 300, y: 200 }, size)
    expect(zoomAt(zoomed, 1 / 3, { x: 10, y: 10 }, size)).toEqual(IDENTITY)
  })
})

describe('panning a zoomed view', () => {
  test('moves the picture with the finger', () => {
    const zoomed = zoomAt(IDENTITY, 2, { x: 200, y: 112.5 }, size)
    const moved = panBy(zoomed, 30, -20, size)
    expect([moved.x - zoomed.x, moved.y - zoomed.y]).toEqual([30, -20])
  })

  test('stops at the edge of the picture', () => {
    const zoomed = zoomAt(IDENTITY, 2, { x: 0, y: 0 }, size)
    expect(panBy(zoomed, 1000, 1000, size)).toMatchObject({ x: 0, y: 0 })
    expect(panBy(zoomed, -1000, -1000, size)).toMatchObject({ x: -400, y: -225 })
  })

  test('a whole picture does not move', () => {
    expect(panBy(IDENTITY, 50, 50, size)).toEqual(IDENTITY)
  })
})

describe('framing your own camera with your fingers', () => {
  // (u, v): where on your own tile the fingers are, as fractions of it.
  test('zooms around the point under the fingers, not the centre', () => {
    const f = zoomFramingAt(FULL_FRAME, 2, 0.25, 0.25)
    expect(f.scale).toBe(2)
    // What was under the fingers (a quarter in, a quarter down) still is.
    expect(f.cx + (0.25 - 0.5) / f.scale).toBeCloseTo(0.25)
    expect(f.cy + (0.25 - 0.5) / f.scale).toBeCloseTo(0.25)
  })

  test('a finger drags the picture along with it', () => {
    const f = zoomFramingAt(FULL_FRAME, 2, 0.5, 0.5)
    // Dragging right by a tenth of the tile shows what was to the left.
    expect(panFraming(f, 0.1, 0).cx).toBeCloseTo(f.cx - 0.1 / 2)
  })

  test('stays inside the picture', () => {
    expect(zoomFramingAt(FULL_FRAME, 2, 0, 0)).toEqual({ scale: 2, cx: 0.25, cy: 0.25 })
    expect(panFraming(FULL_FRAME, 0.3, 0.3)).toEqual(FULL_FRAME)
  })
})

describe('how far a pinch frames', () => {
  test("as far as the camera goes: its own zoom, then a crop on top", () => {
    expect(zoomFramingAt(FULL_FRAME, 100, 0.5, 0.5, 20).scale).toBe(20)
    expect(zoomFramingAt(FULL_FRAME, 100, 0.5, 0.5, 5).scale).toBe(5)
  })
})

describe('pinching out', () => {
  test("goes wider than where the camera started, as far as it goes, and stays centred", () => {
    expect(zoomFramingAt(FULL_FRAME, 0.25, 0.2, 0.8, 20, 0.5)).toEqual({ scale: 0.5, cx: 0.5, cy: 0.5 })
    expect(zoomFramingAt(FULL_FRAME, 0.25, 0.5, 0.5, 20)).toEqual(FULL_FRAME)
  })
})
