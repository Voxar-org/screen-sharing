import { describe, expect, test } from 'vitest'
import { clampFraming, cropRect, FULL_FRAME, MAX_FRAMING_SCALE, opticalFactor, residualFraming } from '../src/framing.js'

// What part of the camera is sent: a zoom and the centre of the region shown,
// as fractions of the picture, so it does not care about resolution.

describe('framing', () => {
  test('the whole picture is no crop at all', () => {
    expect(cropRect(FULL_FRAME, 1280, 720)).toEqual({ sx: 0, sy: 0, sw: 1280, sh: 720 })
  })

  test('zoomed in, a smaller region around the chosen centre', () => {
    expect(cropRect({ scale: 2, cx: 0.25, cy: 0.25 }, 1280, 720)).toEqual({ sx: 0, sy: 0, sw: 640, sh: 360 })
    expect(cropRect({ scale: 4, cx: 0.5, cy: 0.5 }, 1280, 720)).toEqual({ sx: 480, sy: 270, sw: 320, sh: 180 })
  })

  test('never outside the picture, never smaller than it, never past the limit', () => {
    expect(clampFraming({ scale: 2, cx: 0, cy: 1 })).toEqual({ scale: 2, cx: 0.25, cy: 0.75 })
    expect(clampFraming({ scale: 0.5, cx: 0.9, cy: 0.1 })).toEqual(FULL_FRAME)
    expect(clampFraming({ scale: 100, cx: 0.5, cy: 0.5 }).scale).toBe(MAX_FRAMING_SCALE)
  })
})

describe('optical zoom first, crop for the rest', () => {
  test('a region in the middle is all optical, as far as the camera goes', () => {
    expect(opticalFactor({ scale: 3, cx: 0.5, cy: 0.5 }, 4)).toBe(3)
    expect(opticalFactor({ scale: 6, cx: 0.5, cy: 0.5 }, 4)).toBe(4)
  })

  test('off the middle, only as far as the region still fits in the lens', () => {
    // A region a quarter wide (scale 4) centred 0.25 off the middle: its edge
    // is 0.375 from the middle, so the lens can narrow to 0.75 wide — 4/3×.
    expect(opticalFactor({ scale: 4, cx: 0.75, cy: 0.5 }, 10)).toBeCloseTo(4 / 3)
    // A region touching the edge of the picture: no optical zoom at all.
    expect(opticalFactor({ scale: 2, cx: 0.25, cy: 0.25 }, 10)).toBe(1)
  })

  test('a camera that cannot zoom: no optical zoom', () => {
    expect(opticalFactor({ scale: 3, cx: 0.5, cy: 0.5 }, 1)).toBe(1)
  })

  test('the crop is what is left, in the zoomed picture', () => {
    expect(residualFraming({ scale: 3, cx: 0.5, cy: 0.5 }, 3)).toEqual(FULL_FRAME)
    expect(residualFraming({ scale: 6, cx: 0.5, cy: 0.5 }, 4)).toEqual({ scale: 1.5, cx: 0.5, cy: 0.5 })
    // 4× at 0.75 across, after 4/3× optical: 3× more, centred 1/3 off the middle.
    const rest = residualFraming({ scale: 4, cx: 0.75, cy: 0.5 }, 4 / 3)
    expect(rest.scale).toBeCloseTo(3)
    expect(rest.cx).toBeCloseTo(0.5 + 1 / 3)
    expect(cropRect(rest, 1, 1).sx + cropRect(rest, 1, 1).sw).toBeCloseTo(1)
  })
})
