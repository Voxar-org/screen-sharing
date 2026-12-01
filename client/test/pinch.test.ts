import { describe, expect, test } from 'vitest'
import { FULL_FRAME } from '@screen-sharing/lib'
import { panFraming, zoomFramingAt } from '../src/pinch.js'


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
