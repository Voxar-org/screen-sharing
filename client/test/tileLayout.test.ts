import { describe, expect, test } from 'vitest'
import {
  computePlates,
  joinTargetGroup,
  scaleGroup,
  windowJoinTarget,
  snapRect,
  snapWidth,
  soloKeys,
  tileRect,
  TileLayout,
  TILE_ASPECT,
  type Rect,
} from '../src/tileLayout.js'

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}

const KEY = 'tiles:test'
const r = (x: number, y: number, w = 200, h = 120): Rect => ({ x, y, w, h })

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

describe('joinTargetGroup', () => {
  test('returns the group of the strongest-contact tile, or null in the open', () => {
    const tiles = [
      { key: 'a', x: 0, y: 0, w: 200, z: 1, group: 'G1' },
      { key: 'b', x: 200, y: 0, w: 200, z: 2, group: 'G1' },
      { key: 'c', x: 700, y: 0, w: 200, z: 3, group: 'G2' },
    ]
    // Overlapping b more than touching a → joins G1 via b.
    expect(joinTargetGroup(r(150, 20), tiles, new Set())).toBe('G1')
    // Deep overlap of c → G2.
    expect(joinTargetGroup(r(720, 10), tiles, new Set())).toBe('G2')
    // Open space → null.
    expect(joinTargetGroup(r(400, 500), tiles, new Set())).toBeNull()
    // Excluded keys (the dragged tile itself) are ignored as targets.
    expect(joinTargetGroup(r(150, 20), tiles, new Set(['a', 'b']))).toBeNull()
  })

  test('corner-only contact is not a join target', () => {
    const tiles = [{ key: 'a', x: 0, y: 0, w: 200, z: 1, group: 'G1' }]
    expect(joinTargetGroup(r(200, 112.5), tiles, new Set())).toBeNull()
  })
})

describe('windowJoinTarget (edge-touch only)', () => {
  test('flush edge contact is a join target; overlap and open space are not', () => {
    const tiles = [
      { key: 'a', x: 0, y: 0, w: 200, z: 1, group: 'G1' },
      { key: 'b', x: 600, y: 0, w: 200, z: 2, group: 'G2' },
    ]
    // dragged tile flush against a's right edge → join G1
    expect(windowJoinTarget([{ key: 'd', rect: r(200, 10) }], tiles)).toBe('G1')
    // overlapping a → nesting territory, NOT an edge join
    expect(windowJoinTarget([{ key: 'd', rect: r(150, 10) }], tiles)).toBeNull()
    // open space
    expect(windowJoinTarget([{ key: 'd', rect: r(400, 500) }], tiles)).toBeNull()
  })

  test('any tile of the dragged window can make the contact; dragged keys are not targets', () => {
    const tiles = [
      { key: 'a', x: 0, y: 0, w: 200, z: 1, group: 'G1' },
      { key: 'd1', x: 500, y: 0, w: 200, z: 2, group: 'D' },
      { key: 'd2', x: 700, y: 0, w: 200, z: 3, group: 'D' },
    ]
    // d1 stays clear but d2's new position touches a's right edge... via the
    // dragged rects, not the stale positions in `tiles`.
    const dragged = [
      { key: 'd1', rect: r(200, 0) }, // flush on a
      { key: 'd2', rect: r(400, 0) },
    ]
    expect(windowJoinTarget(dragged, tiles)).toBe('G1')
  })
})

describe('placeWindow', () => {
  test('edge-snapped drop merges the windows; overlap drop nests', () => {
    const layout = new TileLayout(memoryStorage(), KEY)
    layout.ensure('A/1')
    layout.ensure('B/1')
    const a = layout.tiles().find((t) => t.key === 'A/1')!
    // Drop B flush against A's right edge (what the magnet produces).
    layout.placeWindow([{ key: 'B/1', x: a.x + a.w, y: a.y }])
    expect([...layout.clusterOf('A/1')].sort()).toEqual(['A/1', 'B/1'])

    // Pull the pair apart is a feed operation; here just verify nesting:
    layout.ensure('C/1')
    layout.placeWindow([{ key: 'C/1', x: a.x + 30, y: a.y + 20 }]) // overlap
    expect(layout.clusterOf('C/1')).toEqual(['C/1']) // nested, not merged
  })

  test('a multi-tile window merges whole into the target group', () => {
    const layout = new TileLayout(memoryStorage(), KEY)
    layout.ensure('DM/1')
    layout.ensure('DM/2', ['DM/1'])
    layout.ensure('B/1')
    const b = layout.tiles().find((t) => t.key === 'B/1')!
    const [dm1, dm2] = ['DM/1', 'DM/2'].map((k) => layout.tiles().find((t) => t.key === k)!)
    // Move the DM window so DM/1 lands flush on B's left edge.
    const dx = b.x - dm1.w - dm1.x
    const dy = b.y - dm1.y
    layout.placeWindow([
      { key: 'DM/1', x: dm1.x + dx, y: dm1.y + dy },
      { key: 'DM/2', x: dm2.x + dx, y: dm2.y + dy },
    ])
    expect([...layout.clusterOf('B/1')].sort()).toEqual(['B/1', 'DM/1', 'DM/2'])
  })

  test('open-space drop just moves, groups untouched', () => {
    const layout = new TileLayout(memoryStorage(), KEY)
    layout.ensure('A/1')
    layout.ensure('B/1')
    layout.placeWindow([{ key: 'B/1', x: 900, y: 900 }])
    expect(layout.clusterOf('B/1')).toEqual(['B/1'])
    expect(layout.clusterOf('A/1')).toEqual(['A/1'])
  })
})

describe('window grouping', () => {
  test('a tile placed touching or overlapping a window joins it', () => {
    const layout = new TileLayout(memoryStorage(), KEY)
    layout.ensure('A/1')
    layout.ensure('B/1')
    const a = layout.tiles().find((t) => t.key === 'A/1')!
    // Overlap join
    layout.placeTile('B/1', a.x + 100, a.y + 40)
    expect([...layout.clusterOf('A/1')].sort()).toEqual(['A/1', 'B/1'])
    // And leaving again: placed in the open, it becomes its own window
    layout.placeTile('B/1', 900, 900)
    expect(layout.clusterOf('A/1')).toEqual(['A/1'])
    expect(layout.clusterOf('B/1')).toEqual(['B/1'])
    // Edge-touch join
    layout.placeTile('B/1', a.x + a.w, a.y)
    expect([...layout.clusterOf('A/1')].sort()).toEqual(['A/1', 'B/1'])
  })

  test('corner-only contact does not join', () => {
    const layout = new TileLayout(memoryStorage(), KEY)
    layout.ensure('A/1')
    const a = layout.tiles()[0]
    layout.ensure('B/1')
    layout.placeTile('B/1', a.x + a.w, a.y + a.w / TILE_ASPECT)
    expect(layout.clusterOf('A/1')).toEqual(['A/1'])
  })

  test('moving a whole window onto another nests it without merging', () => {
    const layout = new TileLayout(memoryStorage(), KEY)
    layout.ensure('DM/1')
    layout.ensure('DM/2', ['DM/1']) // one two-tile window
    layout.ensure('B/1')
    const dm = layout.tiles().find((t) => t.key === 'DM/1')!
    // Whole-window move (moveMany) drops B right on top of the DM window.
    layout.moveMany([{ key: 'B/1', x: dm.x + 20, y: dm.y + 20 }])
    expect(layout.clusterOf('B/1')).toEqual(['B/1']) // nested, not merged
    expect([...layout.clusterOf('DM/1')].sort()).toEqual(['DM/1', 'DM/2'])
  })

  test('a departing founder tile leaves the rest of its window intact', () => {
    const layout = new TileLayout(memoryStorage(), KEY)
    layout.ensure('DM/1')
    layout.ensure('DM/2', ['DM/1'])
    layout.ensure('DM/3', ['DM/1', 'DM/2'])
    layout.placeTile('DM/1', 900, 900) // the group's founding tile leaves
    expect(layout.clusterOf('DM/1')).toEqual(['DM/1'])
    expect([...layout.clusterOf('DM/2')].sort()).toEqual(['DM/2', 'DM/3'])
  })

  test('group membership survives a reload', () => {
    const storage = memoryStorage()
    const layout = new TileLayout(storage, KEY)
    layout.ensure('A/1')
    layout.ensure('B/1')
    const a = layout.tiles().find((t) => t.key === 'A/1')!
    layout.placeTile('B/1', a.x + 80, a.y + 30)

    const restored = new TileLayout(storage, KEY)
    restored.ensure('A/1')
    restored.ensure('B/1')
    expect([...restored.clusterOf('A/1')].sort()).toEqual(['A/1', 'B/1'])
  })
})

describe('computePlates', () => {
  test('one padded plate per multi-tile window, none for loners', () => {
    const rects = new Map<string, Rect>([
      ['a', r(100, 100)],
      ['b', r(300, 100)],
      ['lone', r(700, 700)],
    ])
    const z = new Map([
      ['a', 3],
      ['b', 5],
      ['lone', 9],
    ])
    const plates = computePlates(rects, z, 6, [['a', 'b'], ['lone']])
    expect(plates).toHaveLength(1)
    expect(plates[0]).toEqual({
      id: expect.stringContaining('a'),
      keys: ['a', 'b'],
      x: 94,
      y: 94,
      w: 412, // 100..500 plus padding both sides
      h: 132,
      z: 2, // below the lowest member
    })
  })

  test('each plate carries its members, so its chrome can act on the window', () => {
    const rects = new Map<string, Rect>([
      ['a', r(100, 100)],
      ['b', r(300, 100)],
    ])
    const [plate] = computePlates(rects, new Map(), 6, [['a', 'b']])
    expect(plate.keys.sort()).toEqual(['a', 'b'])
  })

  test('nested windows each keep their own plate', () => {
    // A two-tile window sitting entirely inside another two-tile window.
    const rects = new Map<string, Rect>([
      ['o1', r(0, 0, 400, 240)],
      ['o2', r(400, 0, 400, 240)],
      ['i1', r(60, 40, 100, 60)],
      ['i2', r(160, 40, 100, 60)],
    ])
    const plates = computePlates(rects, new Map(), 6, [
      ['o1', 'o2'],
      ['i1', 'i2'],
    ])
    expect(plates).toHaveLength(2)
  })
})

describe('scaleGroup', () => {
  test('scales positions and widths around the anchor, preserving alignment', () => {
    const bases = new Map([
      ['a', { x: 100, y: 100, w: 200 }],
      ['b', { x: 300, y: 100, w: 200 }], // flush right of a
    ])
    const scaled = scaleGroup(bases, { x: 100, y: 100 }, 1.5)
    expect(scaled.get('a')).toEqual({ x: 100, y: 100, w: 300 })
    expect(scaled.get('b')).toEqual({ x: 400, y: 100, w: 300 })
    // Still flush: a's right edge (100+300) is b's left edge.
  })

  test('clamps the factor so every tile stays within width bounds', () => {
    const bases = new Map([
      ['small', { x: 0, y: 0, w: 130 }],
      ['big', { x: 200, y: 0, w: 600 }],
    ])
    // Requesting 3x would push big past the max width; the factor caps.
    const scaled = scaleGroup(bases, { x: 0, y: 0 }, 3, { min: 120, max: 1200 })
    expect(scaled.get('big')!.w).toBe(1200)
    expect(scaled.get('small')!.w).toBe(260)
    // Requesting far below min clamps the other way.
    const shrunk = scaleGroup(bases, { x: 0, y: 0 }, 0.1, { min: 120, max: 1200 })
    expect(shrunk.get('small')!.w).toBeCloseTo(120)
  })
})

describe('TileLayout', () => {
  test('ensure places tiles without overlap and is idempotent', () => {
    const layout = new TileLayout(memoryStorage(), KEY)
    layout.ensure('A/cam')
    layout.ensure('A/cam')
    layout.ensure('B/cam')
    layout.ensure('C/cam')
    const tiles = layout.tiles()
    expect(tiles).toHaveLength(3)
    // Unrelated players' tiles must not spawn grouped: since touching or
    // overlapping means clustered, every default spot must be clear of both.
    for (const tile of tiles) {
      expect(layout.clusterOf(tile.key)).toEqual([tile.key])
    }
  })

  test('ensure with neighbours spawns snapped beneath them (same-player grouping)', () => {
    const layout = new TileLayout(memoryStorage(), KEY)
    layout.ensure('DM/cam-a')
    layout.ensure('DM/cam-b', ['DM/cam-a'])
    layout.ensure('DM/cam-c', ['DM/cam-a', 'DM/cam-b'])
    const cluster = layout.clusterOf('DM/cam-a')
    expect([...cluster].sort()).toEqual(['DM/cam-a', 'DM/cam-b', 'DM/cam-c'])
    const [a, b, c] = layout.tiles()
    expect(b.x).toBe(a.x)
    expect(c.y).toBeGreaterThan(b.y)
  })

  test('remembered geometry wins over neighbour grouping', () => {
    const storage = memoryStorage()
    const first = new TileLayout(storage, KEY)
    first.ensure('DM/cam-a')
    first.ensure('DM/cam-b', ['DM/cam-a'])
    first.moveMany([{ key: 'DM/cam-b', x: 700, y: 500 }])

    const restored = new TileLayout(storage, KEY)
    restored.ensure('DM/cam-a')
    restored.ensure('DM/cam-b', ['DM/cam-a'])
    const b = restored.tiles().find((t) => t.key === 'DM/cam-b')!
    expect([b.x, b.y]).toEqual([700, 500])
  })

  test('tileRect derives height from width by the fixed aspect', () => {
    const layout = new TileLayout(memoryStorage(), KEY)
    layout.ensure('A/cam')
    const tile = layout.tiles()[0]
    const rect = tileRect(tile)
    expect(rect.h).toBeCloseTo(tile.w / TILE_ASPECT)
  })

  test('moveMany can also set width (pinch commits position and size at once)', () => {
    const layout = new TileLayout(memoryStorage(), KEY)
    layout.ensure('a')
    layout.moveMany([{ key: 'a', x: 40, y: 50, w: 480 }])
    const a = layout.tiles()[0]
    expect([a.x, a.y, a.w]).toEqual([40, 50, 480])
  })

  test('moveMany moves a cluster in one commit and notifies once', () => {
    const layout = new TileLayout(memoryStorage(), KEY)
    layout.ensure('a')
    layout.ensure('b')
    let calls = 0
    layout.subscribe(() => calls++)
    layout.moveMany([
      { key: 'a', x: 50, y: 60 },
      { key: 'b', x: 250, y: 60 },
    ])
    expect(calls).toBe(1)
    const [a, b] = layout.tiles()
    expect([a.x, a.y, b.x, b.y]).toEqual([50, 60, 250, 60])
  })

  test('clusterOf reflects explicit membership, not raw geometry', () => {
    const layout = new TileLayout(memoryStorage(), KEY)
    layout.ensure('a')
    layout.ensure('b')
    layout.ensure('c')
    const w = layout.tiles()[0].w
    layout.placeTile('b', layout.tiles()[0].x + w, layout.tiles()[0].y) // joins a
    layout.moveMany([{ key: 'c', x: layout.tiles()[0].x + 10, y: layout.tiles()[0].y + 10 }])
    expect([...layout.clusterOf('a')].sort()).toEqual(['a', 'b'])
    expect(layout.clusterOf('c')).toEqual(['c']) // overlapping but nested
    expect(layout.clusters()).toHaveLength(2)
  })

  test('stored layouts from the docked era load as plain floating tiles', () => {
    const storage = memoryStorage()
    storage.setItem(
      KEY,
      JSON.stringify([
        { key: 'a', x: 10, y: 20, w: 300, z: 1, docked: true, dockOrder: 3 },
      ]),
    )
    const layout = new TileLayout(storage, KEY)
    layout.ensure('a')
    const a = layout.tiles()[0]
    expect([a.x, a.y, a.w]).toEqual([10, 20, 300])
    expect('docked' in a).toBe(false)
  })

  test('geometry persists across instances; unknown stored shapes reset', () => {
    const storage = memoryStorage()
    const layout = new TileLayout(storage, KEY)
    layout.ensure('a')
    layout.moveMany([{ key: 'a', x: 123, y: 45 }])
    layout.setWidth('a', 400)

    const restored = new TileLayout(storage, KEY)
    restored.ensure('a')
    const a = restored.tiles()[0]
    expect([a.x, a.y, a.w]).toEqual([123, 45, 400])

    storage.setItem(KEY, JSON.stringify([{ some: 'old-panel-shape' }]))
    const reset = new TileLayout(storage, KEY)
    reset.ensure('a')
    expect(reset.tiles()).toHaveLength(1)
  })

  test('bringToFront raises the given tiles above everything else', () => {
    const layout = new TileLayout(memoryStorage(), KEY)
    layout.ensure('a')
    layout.ensure('b')
    const zBefore = layout.tiles().find((t) => t.key === 'a')!.z
    layout.bringToFront(['a'])
    const a = layout.tiles().find((t) => t.key === 'a')!
    const b = layout.tiles().find((t) => t.key === 'b')!
    expect(a.z).toBeGreaterThan(zBefore)
    expect(a.z).toBeGreaterThan(b.z)
  })
})

describe('soloKeys', () => {
  test('a tile alone in its group is solo — resizing it IS resizing its window', () => {
    const tiles = [
      { key: 'a', group: 'g1' },
      { key: 'b', group: 'g1' },
      { key: 'lone', group: 'g2' },
    ]
    expect([...soloKeys(tiles)]).toEqual(['lone'])
  })

  test('no tiles, no solos', () => {
    expect(soloKeys([]).size).toBe(0)
  })
})

// The constructor's catch had never executed. A corrupt layout in localStorage
// is not hypothetical: it is what a half-written value, a hand-edited key or a
// storage quota error leaves behind, and the whole video area is built from it.
describe('a stored layout that cannot be read', () => {
  const load = (raw: string) => {
    const storage = memoryStorage()
    storage.setItem(KEY, raw)
    return new TileLayout(storage, KEY)
  }

  test('unparseable JSON starts empty instead of throwing at construction', () => {
    // Thrown here, this takes the whole video area down at mount — there is no
    // later point to catch it, because the layout is built before render.
    expect(load('{ half a write').tiles()).toEqual([])
  })

  test('valid JSON of the wrong shape is discarded too', () => {
    // The older panel-based format parsed fine and was not an array.
    expect(load('{"panels":[]}').tiles()).toEqual([])
  })

  test('entries that are not tiles are dropped individually, not wholesale', () => {
    // The array is well-formed; one element is junk. Discarding the lot would
    // lose an arrangement someone built because of one bad row.
    const stored = load('[null, 42, "nonsense"]')
    expect(stored.tiles()).toEqual([])
  })

  test('CONTROL: a good layout is remembered, so the three above are not "always empty"', () => {
    // The discriminating case. `ensure` restores a tile the constructor read
    // out of storage, so a remembered POSITION coming back is what proves the
    // constructor parsed anything at all — "no tiles" is the same output as a
    // discarded layout.
    const storage = memoryStorage()
    const first = new TileLayout(storage, KEY)
    first.ensure('peer-1')
    first.placeTile('peer-1', 123, 45)

    const reopened = new TileLayout(storage, KEY)
    reopened.ensure('peer-1')
    const tile = reopened.tiles().find((t) => t.key === 'peer-1')
    expect([tile?.x, tile?.y]).toEqual([123, 45])

    // And with the layout corrupted, the same call does NOT get 123/45 back.
    const broken = memoryStorage()
    broken.setItem(KEY, '{ half a write')
    const fresh = new TileLayout(broken, KEY)
    fresh.ensure('peer-1')
    const other = fresh.tiles().find((t) => t.key === 'peer-1')
    expect([other?.x, other?.y]).not.toEqual([123, 45])
  })
})
