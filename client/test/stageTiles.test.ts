import { describe, expect, test } from 'vitest'
import type { CallVideo } from '@screen-sharing/lib'
import type { Peer, RemoteDevice } from '@screen-sharing/protocol'
import { fitGrid, stageTiles } from '../src/stageTiles.js'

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
      ['ann/f1', 'Ann', null, 'ann'],
      ['bob/b1', 'Bob', 'bob', 'bob'],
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
