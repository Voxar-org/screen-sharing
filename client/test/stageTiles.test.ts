import { describe, expect, test } from 'vitest'
import type { CallVideo } from '@screen-sharing/lib'
import type { Peer, RemoteDevice } from '@screen-sharing/protocol'
import { fitGrid, gridRects, spotRects, stageTiles, TILE_ASPECT } from '../src/stageTiles.js'

// What the call screen shows, before any DOM: one tile per person — their
// cameras, or themselves when they have none — and a grid that gives those
// tiles as much of the screen as it has.

/** A camera as the call hands it over; the element itself is never touched here. */
const video = (peerId: string | null, feedId: string): CallVideo => ({
  key: `${peerId ?? 'self'}/${feedId}`,
  peerId,
  feedId,
  name: '',
  label: '',
  mirrored: false,
  crop: () => ({ scale: 1, cx: 0.5, cy: 0.5 }),
  video: {} as HTMLVideoElement,
})
const peers: Peer[] = [{ id: 'ann', name: 'Ann' }, { id: 'bob', name: 'Bob' }, { id: 'cy' }]
const phone: RemoteDevice = { id: 'device:1', ownerId: 'bob', label: 'iPhone', online: true }


describe('the tiles on stage', () => {
  test('everyone has one, cameras or not: you first, then the room in order', () => {
    const tiles = stageTiles('ann', peers, [], [])
    expect(tiles.map((t) => [t.key, t.title, t.video])).toEqual([
      ['ann/person', 'Ann', null],
      ['bob/person', 'Bob', null],
      ['cy/person', 'cy', null],
    ])
    expect(tiles[0].self).toBe(true)
    expect(tiles[1].self).toBe(false)
  })

  test("a person's cameras replace their own tile, and their phone sits beside them", () => {
    const tiles = stageTiles(
      'ann',
      peers,
      [phone],
      [video(null, 'f1'), video('device:1', 'p1'), video('bob', 'b1')],
    )
    expect(tiles.map((t) => [t.key, t.title, t.peerId, t.speakingId])).toEqual([
      ['ann/person', 'Ann', null, 'ann'],
      ['bob/person', 'Bob', 'bob', 'bob'],
      ['device:1/p1', 'Bob · iPhone', 'device:1', 'device:1'],
      ['cy/person', 'cy', 'cy', 'cy'],
    ])
  })

  test('a phone alone stands in for nobody: its owner without a camera keeps their own tile', () => {
    const tiles = stageTiles(
      'ann',
      peers,
      [phone],
      [video('device:1', 'p1')],
    )
    expect(tiles.map((t) => t.key)).toEqual(['ann/person', 'bob/person', 'device:1/p1', 'cy/person'])
  })

  test("a feed from someone who already left is not drawn; a phone whose owner left still is", () => {
    const orphan: RemoteDevice = { id: 'device:2', ownerId: 'gone', label: 'Tab', online: true }
    const tiles = stageTiles(
      'ann',
      [peers[0]],
      [orphan],
      [video('zed', 'z'), video('device:2', 't')],
    )
    expect(tiles.map((t) => t.key)).toEqual(['ann/person', 'device:2/t'])
  })
})

describe('the grid', () => {
  test('one tile takes the whole width it can at 16:9', () => {
    expect(fitGrid(1, 1600, 900, 8)).toEqual({ cols: 1, width: 1600, height: 900 })
  })

  test('picks the column count that makes tiles biggest', () => {
    expect(fitGrid(2, 1600, 900, 8).cols).toBe(2)
    const four = fitGrid(4, 1600, 900, 8)
    expect(four.cols).toBe(2)
    expect(four.height).toBeCloseTo((900 - 8) / 2, 5)
    // A phone held upright stacks them.
    expect(fitGrid(3, 390, 700, 8).cols).toBe(1)
  })

  test('nothing to fit, or nowhere to fit it, is zero rather than a division by zero', () => {
    expect(fitGrid(0, 800, 600, 8)).toEqual({ cols: 0, width: 0, height: 0 })
    expect(fitGrid(3, 0, 0, 8)).toEqual({ cols: 1, width: 0, height: 0 })
  })
})

describe("a person's tile", () => {
  test('keeps one identity, camera on or off: its window does not move', () => {
    const off = stageTiles('ann', peers, [], [])
    const on = stageTiles('ann', peers, [], [video(null, 'f1')])
    expect(on[0].key).toBe(off[0].key)
  })

  test('a second camera of the same person is a tile of its own', () => {
    const tiles = stageTiles('ann', peers, [], [video(null, 'f1'), video(null, 'f2')])
    expect(tiles.slice(0, 2).map((t) => t.key)).toEqual(['ann/person', 'ann/f2'])
  })
})

describe('where tiles sit', () => {
  test('in the grid: rows of the fitted size, each row centred, the block centred', () => {
    // Three 16:9 tiles in 800×600: two columns of 396, a second row of one.
    const r = gridRects([TILE_ASPECT, TILE_ASPECT, TILE_ASPECT], 800, 600, 8)
    expect(r.map((x) => Math.round(x.w))).toEqual([396, 396, 396])
    expect(Math.round(r[0].x)).toBe(0)
    expect(Math.round(r[1].x)).toBe(404)
    // The lone tile of the last row is centred.
    expect(Math.round(r[2].x)).toBe(202)
    expect(r[2].y).toBeGreaterThan(r[0].y)
  })

  test('phones held upright and laptops together still fill the stage', () => {
    const rects = gridRects([9 / 16, 9 / 16, 9 / 16, TILE_ASPECT, TILE_ASPECT], 1600, 900, 8)
    const shown = rects.reduce((sum, r) => sum + r.w * r.h, 0)
    expect(shown / (1600 * 900)).toBeGreaterThan(0.5)
    for (const r of rects) expect(r.x >= 0 && r.y >= 0 && r.x + r.w <= 1600.01 && r.y + r.h <= 900.01).toBe(true)
  })

  test("each tile at its own picture's shape, side by side in its row", () => {
    // A phone held upright and a laptop: one row, each picture whole, no gap
    // but the grid's own.
    const [phone, laptop] = gridRects([9 / 16, TILE_ASPECT], 1600, 600, 8)
    expect(phone.w / phone.h).toBeCloseTo(9 / 16)
    expect(laptop.w / laptop.h).toBeCloseTo(TILE_ASPECT)
    expect(laptop.x - (phone.x + phone.w)).toBeCloseTo(8)
    expect(phone.x + laptop.x + laptop.w).toBeCloseTo(1600)
  })

  test('spotlit: one large tile, the rest in a strip beneath it', () => {
    const { main, strip } = spotRects(TILE_ASPECT, [TILE_ASPECT, TILE_ASPECT], 800, 600, 8)
    expect(main.w).toBeGreaterThan(600)
    expect(strip).toHaveLength(2)
    for (const s of strip) {
      expect(s.y).toBeGreaterThanOrEqual(main.y + main.h)
      expect(s.w).toBeLessThan(main.w / 3)
    }
  })
})
