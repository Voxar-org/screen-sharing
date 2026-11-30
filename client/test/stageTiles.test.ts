import { describe, expect, test } from 'vitest'
import { IDLE_MEDIA, type MediaSnapshot } from '@screen-sharing/lib'
import type { Peer, RemoteDevice } from '@screen-sharing/protocol'
import { fitGrid, stageTiles } from '../src/stageTiles.js'

// What the call screen shows, before any DOM: one tile per person — their
// cameras, or themselves when they have none — and a grid that gives those
// tiles as much of the screen as it has.

const stream = {} as MediaStream
const peers: Peer[] = [{ id: 'ann', name: 'Ann' }, { id: 'bob', name: 'Bob' }, { id: 'cy' }]
const phone: RemoteDevice = { id: 'device:1', ownerId: 'bob', label: 'iPhone', online: true }

function media(patch: Partial<MediaSnapshot>): MediaSnapshot {
  return { ...IDLE_MEDIA, ...patch }
}

describe('the tiles on stage', () => {
  test('everyone has one, cameras or not: you first, then the room in order', () => {
    const tiles = stageTiles('ann', peers, [], media({}))
    expect(tiles.map((t) => [t.key, t.title, t.stream])).toEqual([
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
      media({
        localFeeds: [{ feedId: 'f1', deviceId: 'd1', label: 'FaceTime', stream }],
        remoteFeeds: [
          { peerId: 'device:1', mid: '0', feedId: 'p1', label: 'Back', stream },
          { peerId: 'bob', mid: '1', feedId: 'b1', label: 'Webcam', stream },
        ],
      }),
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
      media({ remoteFeeds: [{ peerId: 'device:1', mid: '0', feedId: 'p1', label: 'Back', stream }] }),
    )
    expect(tiles.map((t) => t.key)).toEqual(['ann/person', 'bob/person', 'device:1/p1', 'cy/person'])
  })

  test("a feed from someone who already left is not drawn; a phone whose owner left still is", () => {
    const orphan: RemoteDevice = { id: 'device:2', ownerId: 'gone', label: 'Tab', online: true }
    const tiles = stageTiles(
      'ann',
      [peers[0]],
      [orphan],
      media({
        remoteFeeds: [
          { peerId: 'zed', mid: '0', feedId: 'z', label: 'x', stream },
          { peerId: 'device:2', mid: '1', feedId: 't', label: 'x', stream },
        ],
      }),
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
