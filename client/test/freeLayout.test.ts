import { describe, expect, test } from 'vitest'
import {
  FreeLayout,
  moveTile,
  MIN_TILE_W,
  placeNew,
  raise,
  MIN_TILE_H,
  resizeTile,
  snapRect,
  TILE_ASPECT,
  type Rect,
} from '../src/freeLayout.js'

// Feeds placed freely on the stage: moved by their name bar, sized from their
// corner, snapping to each other and to the stage's edges. The snapping is
// dndtable's, as it was tested there; the rest is this app's.

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}

const r = (x: number, y: number, w = 200, h = 120): Rect => ({ x, y, w, h })
const stage = { w: 1000, h: 600 }
const tile = (x: number, y: number, w = 320): Rect => ({ x, y, w, h: w / TILE_ASPECT })

describe('snapRect', () => {
  test('snaps a left edge onto a neighbouring right edge within threshold', () => {
    const snapped = snapRect(r(310, 20), [r(100, 10)], 12)
    expect(snapped.x).toBe(300) // 100 + 200
    expect(snapped.y).toBe(10) // top edges align too
  })

  test('snaps top edge below a tile (vertical stacking)', () => {
    const snapped = snapRect(r(105, 138), [r(100, 10)], 12)
    expect(snapped.y).toBe(130) // 10 + 120
    expect(snapped.x).toBe(100)
  })

  test('does not snap beyond the threshold', () => {
    const snapped = snapRect(r(320, 60), [r(100, 10)], 12)
    expect(snapped).toEqual({ x: 320, y: 60 })
  })

  test('does not snap to tiles that are far away in the other axis', () => {
    // Aligned x edges, but 500px below — no magnetism.
    const snapped = snapRect(r(305, 700), [r(100, 10)], 12)
    expect(snapped.x).toBe(305)
  })

  test('picks the nearest candidate when several are in range', () => {
    // Right edge of the first tile is 6px away; left-align with the second
    // tile would be 7px — the closer one wins.
    const snapped = snapRect(r(306, 20), [r(100, 10), r(313, 150, 200, 120)], 12)
    expect(snapped.x).toBe(300)
  })
})

describe('moving a feed', () => {
  test('follows the finger, then snaps to a neighbour within reach', () => {
    expect(moveTile(tile(100, 100), 50, 20, [], stage)).toEqual({ ...tile(150, 120) })
    const neighbour = tile(500, 100)
    // Dropped 8 px short of the neighbour's left edge: it snaps flush.
    expect(moveTile(tile(100, 100), 72, 0, [neighbour], stage).x).toBe(500 - 320)
  })

  test("stays on the stage, and snaps to the stage's edges", () => {
    expect(moveTile(tile(100, 100), -500, -500, [], stage)).toMatchObject({ x: 0, y: 0 })
    expect(moveTile(tile(100, 100), 5000, 5000, [], stage)).toMatchObject({ x: 1000 - 320, y: 600 - 180 })
    expect(moveTile(tile(100, 100), -92, 0, [], stage).x).toBe(0)
  })
})

describe('sizing a feed', () => {
  test('smaller by one edge alone, the other following', () => {
    const wide = { x: 100, y: 100, w: 480, h: 270 }
    expect(resizeTile(wide, -160, 0, [], stage, TILE_ASPECT)).toEqual({ x: 100, y: 100, w: 320, h: 180 })
    expect(resizeTile(wide, 5, -90, [], stage, TILE_ASPECT)).toEqual({ x: 100, y: 100, w: 320, h: 180 })
  })

  test("from its corner, keeping its picture's shape, as far as the farther edge was dragged", () => {
    expect(resizeTile(tile(100, 100), 160, 0, [], stage, TILE_ASPECT)).toEqual({ x: 100, y: 100, w: 480, h: 270 })
    expect(resizeTile(tile(100, 100), 0, 90, [], stage, TILE_ASPECT)).toEqual({ x: 100, y: 100, w: 480, h: 270 })
    // A phone held upright stays upright.
    const tall = { x: 100, y: 100, w: 180, h: 320 }
    expect(resizeTile(tall, 90, 0, [], stage, 9 / 16)).toEqual({ x: 100, y: 100, w: 270, h: 480 })
  })

  test("snaps by whichever edge comes near a neighbour's, or the stage's", () => {
    // Right edge dragged to 592: snaps onto the neighbour's left edge at 600.
    const sized = resizeTile(tile(100, 100), 172, 0, [{ x: 600, y: 100, w: 200, h: 200 }], stage, TILE_ASPECT)
    expect(sized.x + sized.w).toBe(600)
    // Bottom edge dragged to 292, above a feed whose top is at 300: snaps onto it.
    const below = resizeTile(tile(100, 100), 0, 12, [{ x: 150, y: 300, w: 200, h: 100 }], stage, TILE_ASPECT)
    expect(below.y + below.h).toBeCloseTo(300)
    expect(below.w / below.h).toBeCloseTo(TILE_ASPECT)
  })

  test('never smaller than a readable minimum, never past the stage', () => {
    const small = resizeTile(tile(100, 100), -1000, -1000, [], stage, TILE_ASPECT)
    expect(small.w).toBeGreaterThanOrEqual(MIN_TILE_W)
    expect(small.h).toBeCloseTo(MIN_TILE_H)
    // Past the bottom first, on this 1000×600 stage: as tall as it can be.
    const big = resizeTile(tile(100, 100), 5000, 5000, [], stage, TILE_ASPECT)
    expect(big.h).toBeCloseTo(500)
    expect(big.w / big.h).toBeCloseTo(TILE_ASPECT)
  })
})

describe('a newcomer', () => {
  test('goes into the first place nobody is in', () => {
    const size = { w: 320, h: 180 }
    expect(placeNew(size, [], stage)).toEqual({ x: 0, y: 0, ...size })
    expect(placeNew(size, [tile(0, 0)], stage)).toEqual({ x: 320, y: 0, ...size })
  })

  test('on a full stage, somewhere rather than nowhere', () => {
    const full = [tile(0, 0, 1000)]
    const placed = placeNew({ w: 320, h: 180 }, full, { w: 1000, h: 563 })
    expect(placed.x + placed.w).toBeLessThanOrEqual(1000)
    expect(placed.y + placed.h).toBeLessThanOrEqual(563)
  })
})

describe('the layout of a room', () => {
  test('is the grid until a feed is moved, and kept per room as fractions of the stage', () => {
    const storage = memoryStorage()
    const layout = new FreeLayout(storage, 'r1')
    expect(layout.placements()).toBeNull()
    layout.save(new Map([['ann/cam', { x: 0.1, y: 0.2, w: 0.3, h: 0.25, z: 2 }]]))
    expect(new FreeLayout(storage, 'r1').placements()).toEqual(new Map([['ann/cam', { x: 0.1, y: 0.2, w: 0.3, h: 0.25, z: 2 }]]))
    expect(new FreeLayout(storage, 'r2').placements()).toBeNull()
  })

  test('Arrange puts it back to the grid', () => {
    const storage = memoryStorage()
    const layout = new FreeLayout(storage, 'r1')
    layout.save(new Map([['ann/cam', { x: 0.1, y: 0.2, w: 0.3, h: 0.25, z: 1 }]]))
    layout.clear()
    expect(new FreeLayout(storage, 'r1').placements()).toBeNull()
  })

  test('a stored layout that cannot be read is the grid, not a crash; entries that are not placements are dropped', () => {
    const storage = memoryStorage()
    storage.setItem('screen-sharing:layout:r1', '{nope')
    expect(new FreeLayout(storage, 'r1').placements()).toBeNull()
    storage.setItem('screen-sharing:layout:r1', JSON.stringify({ a: { x: 0.1, y: 0.1, w: 0.2, h: 0.2, z: 1 }, b: { x: 'no' } }))
    expect([...new FreeLayout(storage, 'r1').placements()!.keys()]).toEqual(['a'])
  })
})

describe('bringing a feed to the front', () => {
  test('renumbers the order instead of counting up forever', () => {
    const p = (z: number) => ({ x: 0, y: 0, w: 0.1, h: 0.1, z })
    let layout = new Map([['a', p(1)], ['b', p(2)], ['c', p(3)]])
    for (let i = 0; i < 100; i++) layout = raise(layout, i % 2 ? 'a' : 'b')
    expect([...layout.values()].map((x) => x.z).sort()).toEqual([1, 2, 3])
    expect(layout.get('a')!.z).toBe(3)
  })
})
