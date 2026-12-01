import { describe, expect, test } from 'vitest'
import { IDENTITY, MAX_VIEW_ZOOM, panBy, zoomAt } from '../src/pinch.js'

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
