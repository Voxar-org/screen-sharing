import { describe, expect, test } from 'vitest'
import {
  FreeLayout,
  moveTile,
  MIN_TILE_W,
  placeNew,
  resizeTile,
  snapRect,
  snapWidth,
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

describe('snapWidth', () => {
  test("snaps to a nearby tile's exact width", () => {
    // Same row, widths 307 vs 300: within threshold, adopt the neighbour's.
    const moving = { x: 0, y: 0, w: 307, h: 307 / TILE_ASPECT }
    const other = { x: 400, y: 0, w: 300, h: 300 / TILE_ASPECT }
    expect(snapWidth(moving, [other], 12)).toBe(300)
  })

  test("snaps the right edge onto a neighbour's left edge", () => {
    const moving = { x: 0, y: 0, w: 394, h: 394 / TILE_ASPECT }
    const other = { x: 400, y: 10, w: 200, h: 200 / TILE_ASPECT }
    expect(snapWidth(moving, [other], 12)).toBe(400)
  })

  test("snaps the bottom edge (height follows width) onto a neighbour's bottom", () => {
    // Neighbour below-right spans y 90..180; our bottom lands there at w=320.
    const moving = { x: 0, y: 0, w: 315, h: 315 / TILE_ASPECT }
    const other = { x: 100, y: 90, w: 160, h: 90 }
    expect(snapWidth(moving, [other], 12)).toBe(320)
  })

  test('leaves the width alone beyond the threshold or with far-away tiles', () => {
    const moving = { x: 0, y: 0, w: 350, h: 350 / TILE_ASPECT }
    expect(snapWidth(moving, [{ x: 400, y: 0, w: 300, h: 169 }], 12)).toBe(350)
    // Same width-ish but 800px below: not a neighbour, no snap.
    expect(snapWidth(moving, [{ x: 0, y: 900, w: 345, h: 194 }], 12)).toBe(350)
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
  test('from its corner, keeping 16:9', () => {
    const grown = resizeTile(tile(100, 100), 80, [], stage)
    expect(grown.w).toBe(400)
    expect(grown.h).toBeCloseTo(225)
  })

  test('never smaller than a readable minimum, never past the stage', () => {
    expect(resizeTile(tile(100, 100), -1000, [], stage).w).toBe(MIN_TILE_W)
    // 600 tall, from y=100: at most 500 tall, so 888.9 wide; and 900 from x=100.
    expect(resizeTile(tile(100, 100), 5000, [], stage).w).toBeCloseTo(500 * TILE_ASPECT)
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
    layout.save(new Map([['ann/cam', { x: 0.1, y: 0.2, w: 0.3, z: 2 }]]))
    expect(new FreeLayout(storage, 'r1').placements()).toEqual(new Map([['ann/cam', { x: 0.1, y: 0.2, w: 0.3, z: 2 }]]))
    expect(new FreeLayout(storage, 'r2').placements()).toBeNull()
  })

  test('Arrange puts it back to the grid', () => {
    const storage = memoryStorage()
    const layout = new FreeLayout(storage, 'r1')
    layout.save(new Map([['ann/cam', { x: 0.1, y: 0.2, w: 0.3, z: 1 }]]))
    layout.clear()
    expect(new FreeLayout(storage, 'r1').placements()).toBeNull()
  })

  test('a stored layout that cannot be read is the grid, not a crash; entries that are not placements are dropped', () => {
    const storage = memoryStorage()
    storage.setItem('screen-sharing:layout:r1', '{nope')
    expect(new FreeLayout(storage, 'r1').placements()).toBeNull()
    storage.setItem('screen-sharing:layout:r1', JSON.stringify({ a: { x: 0.1, y: 0.1, w: 0.2, z: 1 }, b: { x: 'no' } }))
    expect([...new FreeLayout(storage, 'r1').placements()!.keys()]).toEqual(['a'])
  })
})
