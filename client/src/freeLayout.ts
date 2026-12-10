import type { KeyValueStorage } from '@screen-sharing/lib'

/**
 * Feeds placed freely on the stage: moved by their name bar, sized from their
 * corner at their picture's shape, every edge snapping to a neighbour's or to
 * the stage's. Rects are in
 * stage pixels while a hand moves them; they are kept as fractions of the
 * stage, so a layout survives the window changing size.
 */

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export type Size = { w: number; h: number }

/** A new feed's shape, until it is sized: the usual camera's. */
export const TILE_ASPECT = 16 / 9
/** Edges closer than this snap together. */
export const SNAP_PX = 12
/** Smaller than this, a face and a name no longer read. */
export const MIN_TILE_W = 120
export const MIN_TILE_H = 68
/** Edges within this distance across count as neighbours for snapping. */
const NEARBY_PX = 24

/** 1D interval overlap; negative when the intervals have a gap. */
function overlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.min(a1, b1) - Math.max(a0, b0)
}

/**
 * Magnetically adjust a rect being dragged against the other rects: snap
 * facing edges together and align matching edges, independently per axis,
 * choosing the nearest candidate within the threshold. (From dndtable.)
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
      for (const y of [other.y + other.h, other.y - moving.h, other.y, other.y + other.h - moving.h]) {
        const dist = Math.abs(moving.y - y)
        if (dist <= threshold && (bestY === null || dist < bestY.dist)) bestY = { dist, y }
      }
    }
  }
  return { x: bestX?.x ?? moving.x, y: bestY?.y ?? moving.y }
}

/**
 * Snap the right and bottom edges of a rect being resized from its corner,
 * each on its own: onto a neighbour's facing or matching edge (a neighbour
 * alongside, for the right edge; above or below, for the bottom), nearest
 * within the threshold.
 */
export function snapCorner(moving: Rect, others: Rect[], threshold = SNAP_PX): { right: number; bottom: number } {
  let right = { dist: Infinity, at: moving.x + moving.w }
  let bottom = { dist: Infinity, at: moving.y + moving.h }
  for (const other of others) {
    const xNear = overlap(moving.x, moving.x + moving.w, other.x, other.x + other.w) > -NEARBY_PX
    const yNear = overlap(moving.y, moving.y + moving.h, other.y, other.y + other.h) > -NEARBY_PX
    if (yNear) {
      for (const at of [other.x, other.x + other.w]) {
        const dist = Math.abs(moving.x + moving.w - at)
        if (dist <= threshold && dist < right.dist) right = { dist, at }
      }
    }
    if (xNear) {
      for (const at of [other.y, other.y + other.h]) {
        const dist = Math.abs(moving.y + moving.h - at)
        if (dist <= threshold && dist < bottom.dist) bottom = { dist, at }
      }
    }
  }
  return { right: right.at, bottom: bottom.at }
}

/** The stage's own edges, as neighbours to snap to: four thin rects outside it. */
function stageEdges(stage: Size): Rect[] {
  return [
    { x: -1, y: 0, w: 1, h: stage.h },
    { x: stage.w, y: 0, w: 1, h: stage.h },
    { x: 0, y: -1, w: stage.w, h: 1 },
    { x: 0, y: stage.h, w: stage.w, h: 1 },
  ]
}

/** A feed moved by (dx, dy) from `start`: snapped, then kept on the stage. */
export function moveTile(start: Rect, dx: number, dy: number, others: Rect[], stage: Size): Rect {
  const moved = { ...start, x: start.x + dx, y: start.y + dy }
  const snapped = snapRect(moved, [...others, ...stageEdges(stage)])
  return {
    ...moved,
    x: Math.min(Math.max(0, snapped.x), Math.max(0, stage.w - moved.w)),
    y: Math.min(Math.max(0, snapped.y), Math.max(0, stage.h - moved.h)),
  }
}

/** The smallest a feed of this shape is drawn: a face and a name still read. */
function minWidth(aspect: number): number {
  return Math.max(MIN_TILE_W, MIN_TILE_H * aspect)
}

/** The widest a feed at (x, y) of this shape can be and stay on the stage. */
function maxWidth(x: number, y: number, aspect: number, stage: Size): number {
  return Math.min(stage.w - x, (stage.h - y) * aspect)
}

/**
 * A feed sized from its bottom-right corner by (dw, dh), keeping its
 * picture's shape (`aspect`, width over height): it follows whichever way the
 * hand moved more, in or out, snapped by whichever edge is nearer a
 * neighbour's, at least readable, and never past the stage.
 */
export function resizeTile(start: Rect, dw: number, dh: number, others: Rect[], stage: Size, aspect: number): Rect {
  const wanted = Math.abs(dw) >= Math.abs(dh * aspect) ? start.w + dw : (start.h + dh) * aspect
  const drawn = { ...start, w: wanted, h: wanted / aspect }
  const { right, bottom } = snapCorner(drawn, [...others, ...stageEdges(stage)])
  const snaps = [
    ...(right !== drawn.x + drawn.w ? [right - start.x] : []),
    ...(bottom !== drawn.y + drawn.h ? [(bottom - start.y) * aspect] : []),
  ].sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted))
  const w = snaps[0] ?? wanted
  const clamped = Math.min(maxWidth(start.x, start.y, aspect, stage), Math.max(minWidth(aspect), w))
  return { ...start, w: clamped, h: clamped / aspect }
}

/** A placed feed drawn at its picture's shape: its width kept, its height
 *  following, both shrunk where that would leave the stage. */
export function shapeTo(r: Rect, aspect: number, stage: Size): Rect {
  const w = Math.max(0, Math.min(r.w, maxWidth(r.x, r.y, aspect, stage)))
  return { ...r, w, h: w / aspect }
}

function overlaps(a: Rect, b: Rect): boolean {
  return overlap(a.x, a.x + a.w, b.x, b.x + b.w) > 0 && overlap(a.y, a.y + a.h, b.y, b.y + b.h) > 0
}

/** Where a newcomer goes: the first place, top to bottom and left to right,
 *  that nobody is in; on a full stage, cascaded from the top-left. */
export function placeNew(size: Size, occupied: Rect[], stage: Size): Rect {
  const xs = [0, ...occupied.map((r) => r.x + r.w)]
  const ys = [0, ...occupied.map((r) => r.y + r.h)]
  const spots = ys.flatMap((y) => xs.map((x) => ({ x, y, ...size }))).sort((a, b) => a.y - b.y || a.x - b.x)
  const free = spots.find((spot) => spot.x + spot.w <= stage.w && spot.y + spot.h <= stage.h && !occupied.some((r) => overlaps(spot, r)))
  if (free) return free
  const step = 24 * (occupied.length % 8)
  return { x: Math.min(step, Math.max(0, stage.w - size.w)), y: Math.min(step, Math.max(0, stage.h - size.h)), ...size }
}

/** Where a feed sits and its size, as fractions of the stage; `z` orders
 *  overlaps. */
export interface Placement {
  x: number
  y: number
  w: number
  h: number
  z: number
}

/** Bring a feed to the front: the order renumbered 1…n with it last, so the
 *  numbers never grow past the page's own layers (the Arrange button, the
 *  room's note). */
export function raise(placements: ReadonlyMap<string, Placement>, key: string): Map<string, Placement> {
  const order = [...placements].filter(([k]) => k !== key).sort(([, a], [, b]) => a.z - b.z)
  const mine = placements.get(key)
  if (mine) order.push([key, mine])
  return new Map(order.map(([k, p], i) => [k, { ...p, z: i + 1 }]))
}

function isPlacement(value: unknown): value is Placement {
  if (typeof value !== 'object' || value === null) return false
  const p = value as Record<string, unknown>
  return ['x', 'y', 'w', 'h', 'z'].every((k) => typeof p[k] === 'number' && Number.isFinite(p[k]))
}

/** One room's free layout, kept on this device. None stored: the grid. */
export class FreeLayout {
  private readonly key: string

  constructor(
    private readonly storage: KeyValueStorage,
    room: string,
  ) {
    this.key = `screen-sharing:layout:${room}`
  }

  placements(): Map<string, Placement> | null {
    const raw = this.storage.getItem(this.key)
    if (raw === null) return null
    try {
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed !== 'object' || parsed === null) return null
      return new Map(Object.entries(parsed).filter((entry): entry is [string, Placement] => isPlacement(entry[1])))
    } catch {
      return null
    }
  }

  save(placements: ReadonlyMap<string, Placement>): void {
    this.storage.setItem(this.key, JSON.stringify(Object.fromEntries(placements)))
  }

  /** Back to the grid. */
  clear(): void {
    this.storage.removeItem(this.key)
  }
}
