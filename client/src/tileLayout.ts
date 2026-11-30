import type { KeyValueStorage } from '@screen-sharing/lib'

/**
 * Free-form video tile layout with magnet snapping. Every feed is one tile
 * the viewer places anywhere. Window membership is explicit (the `group`
 * field): moving a whole window never changes it — windows can nest — while
 * placing a single tile joins whatever window it lands on (geometry decides
 * the target, membership is remembered). Layout persists locally per viewer.
 */

export interface Tile {
  key: string
  x: number
  y: number
  w: number
  z: number
  /** Window membership. Tiles sharing a group are one window. */
  group: string
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** Tiles render at a fixed aspect so snapped grids stay tidy. */
export const TILE_ASPECT = 16 / 9
/** Edges closer than this magnetically snap together. */
export const SNAP_PX = 12
/** Edges within this distance count as touching for cluster membership. */
const ADJACENT_EPS = 2
/** Perpendicular overlap (or gap) allowed when considering a snap candidate. */
const NEARBY_PX = 24

const DEFAULT_WIDTH = 240
const CASCADE_STEP = 32
const CASCADE_BASE = 16

export function tileRect(tile: Tile): Rect {
  return { x: tile.x, y: tile.y, w: tile.w, h: tile.w / TILE_ASPECT }
}

/** 1D interval overlap; negative when the intervals have a gap. */
function overlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.min(a1, b1) - Math.max(a0, b0)
}

/**
 * Magnetically adjust a rect being dragged against the other rects: snap
 * facing edges together and align matching edges, independently per axis,
 * choosing the nearest candidate within SNAP_PX.
 */
export function snapRect(moving: Rect, others: Rect[], threshold = SNAP_PX): { x: number; y: number } {
  let bestX: { dist: number; x: number } | null = null
  let bestY: { dist: number; y: number } | null = null
  for (const other of others) {
    const xNear = overlap(moving.x, moving.x + moving.w, other.x, other.x + other.w) > -NEARBY_PX
    const yNear = overlap(moving.y, moving.y + moving.h, other.y, other.y + other.h) > -NEARBY_PX
    if (yNear) {
      for (const x of [
        other.x + other.w, // my left edge on its right edge
        other.x - moving.w, // my right edge on its left edge
        other.x, // left edges aligned
        other.x + other.w - moving.w, // right edges aligned
      ]) {
        const dist = Math.abs(moving.x - x)
        if (dist <= threshold && (bestX === null || dist < bestX.dist)) bestX = { dist, x }
      }
    }
    if (xNear) {
      for (const y of [
        other.y + other.h,
        other.y - moving.h,
        other.y,
        other.y + other.h - moving.h,
      ]) {
        const dist = Math.abs(moving.y - y)
        if (dist <= threshold && (bestY === null || dist < bestY.dist)) bestY = { dist, y }
      }
    }
  }
  return { x: bestX?.x ?? moving.x, y: bestY?.y ?? moving.y }
}

function adjacent(a: Rect, b: Rect): boolean {
  const xOv = overlap(a.x, a.x + a.w, b.x, b.x + b.w)
  const yOv = overlap(a.y, a.y + a.h, b.y, b.y + b.h)
  // Contact when overlapping (stacked/PiP) or touching along an edge with
  // real overlap on the other axis; a corner-only touch does not connect.
  return (xOv >= -ADJACENT_EPS && yOv > ADJACENT_EPS) || (yOv >= -ADJACENT_EPS && xOv > ADJACENT_EPS)
}

/** How strongly two rects touch: overlap area, or contact-edge length. */
function contactScore(a: Rect, b: Rect): number {
  const xOv = overlap(a.x, a.x + a.w, b.x, b.x + b.w)
  const yOv = overlap(a.y, a.y + a.h, b.y, b.y + b.h)
  if (xOv > 0 && yOv > 0) return xOv * yOv
  return Math.max(xOv, yOv, 0)
}

/**
 * The window a tile at `rect` would join: the group of the strongest-contact
 * tile it touches or overlaps, or null in the open. Used by placeTile on
 * drop and by the drag preview, so what you see is what you get.
 */
export function joinTargetGroup(
  rect: Rect,
  tiles: Tile[],
  excludeKeys: Set<string>,
): string | null {
  let best: { score: number; group: string } | null = null
  for (const tile of tiles) {
    if (excludeKeys.has(tile.key)) continue
    const other = tileRect(tile)
    if (!adjacent(rect, other)) continue
    const score = contactScore(rect, other)
    if (best === null || score > best.score) best = { score, group: tile.group }
  }
  return best === null ? null : (best as { score: number; group: string }).group
}

/** Edge contact only: adjacent without area overlap (flush, magnet-snapped). */
function edgeTouch(a: Rect, b: Rect): boolean {
  const xOv = overlap(a.x, a.x + a.w, b.x, b.x + b.w)
  const yOv = overlap(a.y, a.y + a.h, b.y, b.y + b.h)
  return adjacent(a, b) && !(xOv > ADJACENT_EPS && yOv > ADJACENT_EPS)
}

/**
 * The window a dragged window would merge into on drop: the group of a tile
 * its (moved) tiles land flush against. Edge contact only — an overlapping
 * drop nests instead of merging. Longest contact wins.
 */
export function windowJoinTarget(
  dragged: Array<{ key: string; rect: Rect }>,
  tiles: Tile[],
): string | null {
  const draggedKeys = new Set(dragged.map((d) => d.key))
  let best: { score: number; group: string } | null = null
  for (const { rect } of dragged) {
    for (const tile of tiles) {
      if (draggedKeys.has(tile.key)) continue
      const other = tileRect(tile)
      if (!edgeTouch(rect, other)) continue
      const score = contactScore(rect, other)
      if (best === null || score > best.score) best = { score, group: tile.group }
    }
  }
  return best === null ? null : (best as { score: number; group: string }).group
}

/**
 * Uniformly scale a set of tiles around an anchor point, preserving their
 * relative layout (aligned edges stay aligned). The factor is clamped so
 * every width stays inside the given bounds.
 */
export function scaleGroup(
  bases: Map<string, { x: number; y: number; w: number }>,
  anchor: { x: number; y: number },
  factor: number,
  bounds?: { min: number; max: number },
): Map<string, { x: number; y: number; w: number }> {
  let f = factor
  if (bounds) {
    for (const { w } of bases.values()) {
      f = Math.min(f, bounds.max / w)
      f = Math.max(f, bounds.min / w)
    }
  }
  const out = new Map<string, { x: number; y: number; w: number }>()
  for (const [key, base] of bases) {
    out.set(key, {
      x: anchor.x + (base.x - anchor.x) * f,
      y: anchor.y + (base.y - anchor.y) * f,
      w: base.w * f,
    })
  }
  return out
}

/**
 * Magnetically adjust a proposed width against nearby tiles: adopt a
 * neighbour's exact width, land the right edge on a neighbour's left or right
 * edge, or (height follows width) land the bottom edge on a neighbour's top
 * or bottom. Nearest candidate within the threshold wins.
 */
export function snapWidth(moving: Rect, others: Rect[], threshold = SNAP_PX): number {
  let best: { dist: number; w: number } | null = null
  const consider = (w: number, dist: number) => {
    if (w > 0 && dist <= threshold && (best === null || dist < best.dist)) best = { dist, w }
  }
  for (const other of others) {
    const xNear = overlap(moving.x, moving.x + moving.w, other.x, other.x + other.w) > -NEARBY_PX
    const yNear = overlap(moving.y, moving.y + moving.h, other.y, other.y + other.h) > -NEARBY_PX
    if (yNear) {
      for (const w of [
        other.w, // same width
        other.x - moving.x, // my right edge on its left edge
        other.x + other.w - moving.x, // right edges aligned
      ]) {
        consider(w, Math.abs(moving.w - w))
      }
    }
    if (xNear) {
      for (const w of [
        (other.y - moving.y) * TILE_ASPECT, // my bottom on its top
        (other.y + other.h - moving.y) * TILE_ASPECT, // bottoms aligned
      ]) {
        consider(w, Math.abs(moving.w - w) / TILE_ASPECT)
      }
    }
  }
  return best === null ? moving.w : (best as { dist: number; w: number }).w
}

export interface Plate {
  id: string
  /** The window's members — the plate's chrome resizes exactly these. */
  keys: string[]
  x: number
  y: number
  w: number
  h: number
  z: number
}

/** Tiles that are the only member of their window. They have no plate, so
    their own corner handle is their window's handle. */
export function soloKeys(tiles: readonly { key: string; group: string }[]): Set<string> {
  const sizes = new Map<string, number>()
  for (const tile of tiles) sizes.set(tile.group, (sizes.get(tile.group) ?? 0) + 1)
  return new Set(tiles.filter((t) => sizes.get(t.group) === 1).map((t) => t.key))
}

/** One padded backdrop rect per multi-tile window — the visible chrome. */
export function computePlates(
  rects: Map<string, Rect>,
  zOf: Map<string, number>,
  pad: number,
  clusters: string[][],
): Plate[] {
  return clusters
    .map((cluster) => cluster.filter((key) => rects.has(key)))
    .filter((cluster) => cluster.length > 1)
    .map((cluster) => {
      const rs = cluster.map((key) => rects.get(key)!)
      const minX = Math.min(...rs.map((r) => r.x))
      const minY = Math.min(...rs.map((r) => r.y))
      const maxX = Math.max(...rs.map((r) => r.x + r.w))
      const maxY = Math.max(...rs.map((r) => r.y + r.h))
      return {
        id: [...cluster].sort().join('|'),
        keys: cluster,
        x: minX - pad,
        y: minY - pad,
        w: maxX - minX + 2 * pad,
        h: maxY - minY + 2 * pad,
        z: Math.max(0, Math.min(...cluster.map((key) => zOf.get(key) ?? 1)) - 1),
      }
    })
}

/** Accepts current tiles and older stored shapes, normalized. */
function parseTile(value: unknown): Tile | null {
  const t = value as Record<string, unknown>
  if (
    typeof t !== 'object' ||
    t === null ||
    typeof t.key !== 'string' ||
    typeof t.x !== 'number' ||
    typeof t.y !== 'number' ||
    typeof t.w !== 'number' ||
    typeof t.z !== 'number'
  ) {
    return null
  }
  return {
    key: t.key,
    x: t.x,
    y: t.y,
    w: t.w,
    z: t.z,
    group: typeof t.group === 'string' ? t.group : t.key,
  }
}

export class TileLayout {
  private live: Tile[] = []
  /** Snapshot from a previous visit, used to restore geometry per feed key. */
  private stored: Tile[] = []
  private listeners = new Set<() => void>()
  private zCounter = 0
  private groupCounter = 0
  private created = 0

  constructor(
    private storage: KeyValueStorage,
    private storageKey: string,
  ) {
    try {
      const parsed: unknown = JSON.parse(storage.getItem(storageKey) ?? '[]')
      // Discard unknown shapes (e.g. the older panel-based layout format).
      this.stored = Array.isArray(parsed)
        ? parsed.map(parseTile).filter((t): t is Tile => t !== null)
        : []
    } catch {
      this.stored = []
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  tiles(): Tile[] {
    return this.live
  }

  clusterOf(key: string): string[] {
    const tile = this.live.find((t) => t.key === key)
    if (!tile) return [key]
    return this.live.filter((t) => t.group === tile.group).map((t) => t.key)
  }

  /** Every window as a list of member keys (single-tile windows included). */
  clusters(): string[][] {
    const byGroup = new Map<string, string[]>()
    for (const tile of this.live) {
      let members = byGroup.get(tile.group)
      if (!members) byGroup.set(tile.group, (members = []))
      members.push(tile.key)
    }
    return [...byGroup.values()]
  }

  /**
   * Move ONE tile deliberately: it joins the window it lands touching or
   * overlapping (strongest contact wins), or becomes its own window in the
   * open. Whole-window moves go through moveMany and never regroup.
   */
  placeTile(key: string, x: number, y: number): void {
    const tile = this.live.find((t) => t.key === key)
    if (!tile) return
    tile.x = x
    tile.y = y
    const target = joinTargetGroup(tileRect(tile), this.live, new Set([key]))
    if (target !== null) {
      tile.group = target
    } else if (this.live.some((t) => t.key !== key && t.group === tile.group)) {
      // Leaving a window it shared: the rest keep their group id.
      tile.group = `${key}#${++this.groupCounter}`
    }
    this.commit()
  }

  /**
   * Add a tile if missing. Remembered geometry wins; otherwise the tile
   * spawns snapped beneath the lowest of its `neighborKeys` (grouping a
   * player's feeds by default), or on the cascade when it has none.
   */
  ensure(key: string, neighborKeys: string[] = []): void {
    if (this.live.some((t) => t.key === key)) return
    const remembered = this.stored.find((t) => t.key === key)
    let tile: Tile
    if (remembered) {
      tile = { ...remembered, z: ++this.zCounter }
    } else {
      const neighbors = this.live.filter((t) => neighborKeys.includes(t.key))
      const anchor = neighbors.sort((a, b) => b.y - a.y)[0]
      if (anchor) {
        // A player's own feeds stack snapped beneath each other, one window.
        tile = {
          key,
          x: anchor.x,
          y: anchor.y + tileRect(anchor).h,
          w: anchor.w,
          z: ++this.zCounter,
          group: anchor.group,
        }
      } else {
        // Unrelated tiles must spawn clear of everything: touching or
        // overlapping would group them. Stack down the left with a gap.
        const y =
          this.live.length === 0
            ? CASCADE_BASE
            : Math.max(...this.live.map((t) => t.y + tileRect(t).h)) + CASCADE_STEP
        tile = {
          key,
          x: CASCADE_BASE,
          y,
          w: DEFAULT_WIDTH,
          z: ++this.zCounter,
          group: key,
        }
      }
    }
    this.live.push(tile)
    this.created++
    this.commit()
  }

  remove(key: string): void {
    if (!this.live.some((t) => t.key === key)) return
    this.live = this.live.filter((t) => t.key !== key)
    this.commit()
  }

  /**
   * Drop a whole window at new positions. Landing flush (magnet edge-snap)
   * against another window merges into it; an overlapping drop nests — the
   * accidental-merge case stays impossible.
   */
  placeWindow(entries: Array<{ key: string; x: number; y: number }>): void {
    const moved: Array<{ key: string; rect: Rect }> = []
    for (const { key, x, y } of entries) {
      const tile = this.live.find((t) => t.key === key)
      if (!tile) continue
      tile.x = x
      tile.y = y
      moved.push({ key, rect: tileRect(tile) })
    }
    if (moved.length === 0) return
    const target = windowJoinTarget(moved, this.live)
    if (target !== null) {
      for (const { key } of moved) {
        const tile = this.live.find((t) => t.key === key)
        if (tile) tile.group = target
      }
    }
    this.commit()
  }

  moveMany(entries: Array<{ key: string; x: number; y: number; w?: number }>): void {
    let changed = false
    for (const { key, x, y, w } of entries) {
      const tile = this.live.find((t) => t.key === key)
      if (!tile) continue
      tile.x = x
      tile.y = y
      if (w !== undefined) tile.w = Math.max(120, w)
      changed = true
    }
    if (changed) this.commit()
  }

  setWidth(key: string, w: number): void {
    const tile = this.live.find((t) => t.key === key)
    if (!tile) return
    tile.w = Math.max(120, w)
    this.commit()
  }

  bringToFront(keys: string[]): void {
    const tiles = this.live.filter((t) => keys.includes(t.key))
    if (tiles.length === 0) return
    // Keep relative order within the raised cluster.
    for (const tile of tiles.sort((a, b) => a.z - b.z)) tile.z = ++this.zCounter
    this.commit()
  }

  private commit(): void {
    this.live = [...this.live]
    this.storage.setItem(this.storageKey, JSON.stringify(this.live))
    for (const listener of this.listeners) listener()
  }
}
