import { FULL_FRAME, type CallVideo, type Framing } from '@screen-sharing/lib'
import type { Peer, RemoteDevice } from '@screen-sharing/protocol'
import { colorFor, displayName, feedOwner } from './feedViews.js'

/** One tile on the call stage: a camera feed, or a person who has none. */
const whole = () => FULL_FRAME

export interface StageTile {
  /** Stable across renders and reloads: `<peer>/<feed>`, or `<peer>/person`. */
  key: string
  title: string
  color: string
  /** Who speaks for this tile: the person, or the device under its own id. */
  speakingId: string
  /** Whose media this is, for view-size reports and health; null for us. */
  peerId: string | null
  /** The sender's feed id; null for a person tile. */
  feedId: string | null
  /** The call's element for this camera, or null for a person tile (drawn as
   *  their initial). */
  video: HTMLVideoElement | null
  /** Shown as a mirror (our own camera facing us), so a finger's left is the
   *  camera's right. */
  mirrored: boolean
  /** The region of the picture to show: what is sent, for our own camera. */
  crop: () => Framing
  self: boolean
}

/**
 * Everyone on stage, in a stable order: us first, then the room as the server
 * lists it, each person followed by their paired devices. A person's cameras
 * stand in for them; a person without one still gets a tile, because a call
 * where you cannot see who is there is not one. Feeds from someone who already
 * left are skipped — they are on their way out.
 */
export function stageTiles(
  selfId: string | null,
  peers: readonly Peer[],
  devices: readonly RemoteDevice[],
  videos: readonly CallVideo[],
): StageTile[] {
  const ordered = [
    ...peers.filter((peer) => peer.id === selfId),
    ...peers.filter((peer) => peer.id !== selfId),
  ]
  const tiles: StageTile[] = []
  const placedDevices = new Set<string>()
  const remoteOf = (peerId: string) => videos.filter((v) => v.peerId === peerId)
  const deviceTiles = (ownerId: string | null) => {
    for (const device of devices) {
      if (ownerId !== null ? device.ownerId !== ownerId : placedDevices.has(device.id)) continue
      placedDevices.add(device.id)
      const owner = feedOwner(device.id, peers, devices)
      if (!owner) continue
      for (const feed of remoteOf(device.id)) {
        tiles.push({
          key: `${device.id}/${feed.feedId}`,
          title: owner.title,
          color: owner.color,
          speakingId: device.id,
          peerId: device.id,
          feedId: feed.feedId,
          video: feed.video,
          mirrored: false,
          crop: feed.crop,
          self: false,
        })
      }
    }
  }

  for (const peer of ordered) {
    const self = peer.id === selfId
    const title = displayName(peer)
    const color = colorFor(peer.id)
    const feeds = self ? videos.filter((v) => v.peerId === null) : remoteOf(peer.id)
    if (feeds.length === 0) {
      tiles.push({
        key: `${peer.id}/person`,
        title,
        color,
        speakingId: peer.id,
        peerId: self ? null : peer.id,
        feedId: null,
        video: null,
        mirrored: false,
        crop: whole,
        self,
      })
    }
    feeds.forEach((feed, i) => {
      tiles.push({
        // A person's first tile is theirs, camera or not: turning a camera on
        // or off, or switching it, never moves their window. A second camera
        // is a tile of its own.
        key: i === 0 ? `${peer.id}/person` : `${peer.id}/${feed.feedId}`,
        title,
        color,
        speakingId: peer.id,
        peerId: self ? null : peer.id,
        feedId: feed.feedId,
        video: feed.video,
        mirrored: feed.mirrored,
        crop: feed.crop,
        self,
      })
    })
    deviceTiles(peer.id)
  }
  // Devices whose owner is no longer here.
  deviceTiles(null)
  return tiles
}

export const TILE_ASPECT = 16 / 9

/**
 * The column count that makes `count` equal tiles of shape `aspect` biggest
 * inside `width` × `height`, with `gap` between them, and the tile size it gives.
 */
export function fitGrid(
  count: number,
  width: number,
  height: number,
  gap: number,
  aspect = TILE_ASPECT,
): { cols: number; width: number; height: number } {
  if (count === 0) return { cols: 0, width: 0, height: 0 }
  let best = { cols: 1, width: 0, height: 0 }
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols)
    const maxW = (width - gap * (cols - 1)) / cols
    const maxH = (height - gap * (rows - 1)) / rows
    const tileW = Math.max(0, Math.min(maxW, maxH * aspect))
    if (tileW > best.width) best = { cols, width: tileW, height: tileW / aspect }
  }
  return best
}

export interface TileRect {
  x: number
  y: number
  w: number
  h: number
}

/** The tallest rows of these widest heights (`fits`) may be, all the same,
 *  to fill `room` between them: rows that fit lower stay lower. */
function rowCap(fits: readonly number[], room: number): number {
  const sorted = [...fits].sort((a, b) => a - b)
  let used = 0
  for (let i = 0; i < sorted.length; i++) {
    const cap = (room - used) / (sorted.length - i)
    if (sorted[i] >= cap) return cap
    used += sorted[i]
  }
  return Infinity
}

/** The grid's tiles, each at its own picture's shape (`aspects`, width over
 *  height): in the column count whose rows show the most picture, each row as
 *  tall as its width and the stage allow; each row centred, the block centred
 *  on the stage. */
export function gridRects(aspects: readonly number[], width: number, height: number, gap: number): TileRect[] {
  let best: { rows: (readonly number[])[]; heights: number[]; area: number } | null = null
  for (let cols = 1; cols <= aspects.length; cols++) {
    const rows: (readonly number[])[] = []
    for (let i = 0; i < aspects.length; i += cols) rows.push(aspects.slice(i, i + cols))
    const fits = rows.map((row) => (width - gap * (row.length - 1)) / row.reduce((sum, a) => sum + a, 0))
    // A short last row is no taller than the full ones: the odd one out
    // shouldn't be the biggest.
    if (rows.length > 1 && rows[rows.length - 1].length < cols) fits[fits.length - 1] = Math.min(fits[fits.length - 1], Math.max(...fits.slice(0, -1)))
    const cap = rowCap(fits, height - gap * (rows.length - 1))
    const heights = fits.map((fit) => Math.min(fit, cap))
    if (heights.some((h) => h <= 0)) continue
    const area = rows.reduce((sum, row, r) => sum + heights[r] ** 2 * row.reduce((s, a) => s + a, 0), 0)
    if (!best || area > best.area) best = { rows, heights, area }
  }
  if (!best) return []
  const blockH = best.heights.reduce((sum, h) => sum + h, 0) + gap * (best.rows.length - 1)
  let y = (height - blockH) / 2
  const rects: TileRect[] = []
  best.rows.forEach((row, r) => {
    const h = best.heights[r]
    const rowW = row.reduce((sum, aspect) => sum + h * aspect, 0) + gap * (row.length - 1)
    let x = (width - rowW) / 2
    for (const aspect of row) {
      rects.push({ x, y, w: h * aspect, h })
      x += h * aspect + gap
    }
    y += h + gap
  })
  return rects
}

/** Spotlit: one tile as large as fits above a strip, the rest in the strip
 *  (a fifth of the height, within reason), the two centred together; each at
 *  its own picture's shape. */
export function spotRects(mainAspect: number, rest: readonly number[], width: number, height: number, gap: number): { main: TileRect; strip: TileRect[] } {
  const stripH = rest.length > 0 ? Math.min(140, Math.max(72, height * 0.2)) : 0
  const below = stripH > 0 ? gap + stripH : 0
  const fit = fitGrid(1, width, height - below, gap, mainAspect)
  const top = (height - (fit.height + below)) / 2
  const main = { x: (width - fit.width) / 2, y: top, w: fit.width, h: fit.height }
  const strip = gridRects(rest, width, stripH, gap).map((r) => ({ ...r, y: r.y + top + fit.height + gap }))
  return { main, strip }
}
