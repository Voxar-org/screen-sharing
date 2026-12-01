import { describe, expect, test } from 'vitest'
import { FULL_FRAME } from '@screen-sharing/lib'
import { coverLayout, fitLayout, panView, zoomViewAt } from '../src/videoLayout.js'

// Where a video element sits in its tile, as plain layout — size and position,
// the tile clipping it — never a CSS transform on the video: iOS Safari draws
// transformed video wrongly. Someone else's video fills its tile and can be
// zoomed and panned on this screen; our own shows what is sent, all of it.

const tile = { w: 400, h: 400 }
const wide = 16 / 9

describe("someone else's video, filling its tile", () => {
  test('a wide picture in a square tile overflows sideways, centred', () => {
    const l = coverLayout(tile, wide, FULL_FRAME)
    expect(l.height).toBe(400)
    expect(l.width).toBeCloseTo(711.1, 1)
    expect(l.left).toBeCloseTo(-155.6, 1)
    expect(l.top).toBe(0)
  })

  test('panned to its left edge at 1×: the part the tile cut off', () => {
    const view = panView(FULL_FRAME, 1, 0, tile, wide)
    expect(coverLayout(tile, wide, view).left).toBeCloseTo(0, 5)
  })

  test('a picture of the tile’s own shape does not pan at 1×', () => {
    expect(panView(FULL_FRAME, 0.3, 0.3, { w: 160, h: 90 }, wide)).toEqual(FULL_FRAME)
  })

  test('zoomed around the fingers: what was under them stays', () => {
    const at = { u: 0.25, v: 0.5 }
    const before = coverLayout(tile, wide, FULL_FRAME)
    const view = zoomViewAt(FULL_FRAME, 2, at.u, at.v, tile, wide)
    const after = coverLayout(tile, wide, view)
    // The content point under (100, 200), in fractions of the picture.
    const p = (l: typeof before) => [(at.u * tile.w - l.left) / l.width, (at.v * tile.h - l.top) / l.height]
    expect(p(after)[0]).toBeCloseTo(p(before)[0], 5)
    expect(p(after)[1]).toBeCloseTo(p(before)[1], 5)
  })

  test('never smaller than its tile', () => {
    const l = coverLayout(tile, wide, zoomViewAt(FULL_FRAME, 0.2, 0.5, 0.5, tile, wide))
    expect(l.height).toBe(400)
  })
})

describe('our own video: what is sent, all of it', () => {
  test("fitted inside the tile at the picture's own shape: bars, never cut off", () => {
    const l = fitLayout(tile, wide, FULL_FRAME)
    expect(l.box).toEqual({ left: 0, top: 87.5, width: 400, height: 225 })
    expect(l.video).toEqual({ left: 0, top: 0, width: 400, height: 225 })
  })

  test('framed: the region fills the box, the rest of the camera outside it', () => {
    const l = fitLayout(tile, wide, { scale: 2, cx: 0.25, cy: 0.25 })
    expect(l.video).toEqual({ left: 0, top: 0, width: 800, height: 450 })
    const r = fitLayout(tile, wide, { scale: 2, cx: 0.75, cy: 0.75 })
    expect(r.video).toEqual({ left: -400, top: -225, width: 800, height: 450 })
  })
})
