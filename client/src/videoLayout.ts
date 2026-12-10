import { FULL_FRAME, type Framing } from '@screen-sharing/lib'

/**
 * Where a video element sits in its tile, as plain layout: a size and a
 * position, the tile clipping what overflows. Never a CSS transform on the
 * video — iOS Safari draws transformed video wrongly (part of the tile left
 * dark). A view, like a framing, is a scale and the centre of what shows, as
 * fractions of the picture.
 */

type Size = { w: number; h: number }
export type Box = { left: number; top: number; width: number; height: number }

/** How far someone else's video can be zoomed into on this screen. */
export const MAX_VIEW_ZOOM = 5

/** The picture's size filling the tile at 1×: as large as it must be to leave
 *  no gap, overflowing the other way. */
function coverBase(tile: Size, aspect: number): Size {
  return tile.w / tile.h > aspect ? { w: tile.w, h: tile.w / aspect } : { w: tile.h * aspect, h: tile.h }
}

/** A view kept on the picture: never smaller than the tile, never panned past
 *  an edge. */
function clampView(view: Framing, tile: Size, aspect: number): Framing {
  const base = coverBase(tile, aspect)
  const scale = Math.min(MAX_VIEW_ZOOM, Math.max(1, view.scale))
  const fw = tile.w / (base.w * scale)
  const fh = tile.h / (base.h * scale)
  const cx = fw >= 1 ? 0.5 : Math.min(1 - fw / 2, Math.max(fw / 2, view.cx))
  const cy = fh >= 1 ? 0.5 : Math.min(1 - fh / 2, Math.max(fh / 2, view.cy))
  return scale === 1 && cx === 0.5 && cy === 0.5 ? FULL_FRAME : { scale, cx, cy }
}

/** Someone else's video filling its tile, zoomed and panned by `view`. */
export function coverLayout(tile: Size, aspect: number, view: Framing): Box {
  const base = coverBase(tile, aspect)
  const v = clampView(view, tile, aspect)
  const width = base.w * v.scale
  const height = base.h * v.scale
  return { left: tile.w / 2 - v.cx * width, top: tile.h / 2 - v.cy * height, width, height }
}

/** Drag the picture by (du, dv), fractions of the tile: it follows the finger
 *  wherever the picture is larger than the tile, zoomed in or not yet in a
 *  tile of its new shape. */
export function panView(view: Framing, du: number, dv: number, tile: Size, aspect: number): Framing {
  const base = coverBase(tile, aspect)
  const v = clampView(view, tile, aspect)
  const fw = tile.w / (base.w * v.scale)
  const fh = tile.h / (base.h * v.scale)
  return clampView({ ...v, cx: v.cx - du * fw, cy: v.cy - dv * fh }, tile, aspect)
}

/** Zoom by `factor` around (u, v), fractions of the tile: what was under the
 *  fingers stays under them. */
export function zoomViewAt(view: Framing, factor: number, u: number, v: number, tile: Size, aspect: number): Framing {
  const base = coverBase(tile, aspect)
  const was = clampView(view, tile, aspect)
  const fw = tile.w / (base.w * was.scale)
  const fh = tile.h / (base.h * was.scale)
  const px = was.cx + (u - 0.5) * fw
  const py = was.cy + (v - 0.5) * fh
  const scale = Math.min(MAX_VIEW_ZOOM, Math.max(1, was.scale * factor))
  const fw2 = tile.w / (base.w * scale)
  const fh2 = tile.h / (base.h * scale)
  return clampView({ scale, cx: px - (u - 0.5) * fw2, cy: py - (v - 0.5) * fh2 }, tile, aspect)
}

/**
 * Our own video, showing what is sent and all of it: a box at the picture's
 * own shape fitted inside the tile (bars, never cut off), and in it the camera
 * laid out so the framed region fills the box.
 */
export function fitLayout(tile: Size, aspect: number, framing: Framing): { box: Box; video: Box } {
  const bw = tile.w / tile.h > aspect ? tile.h * aspect : tile.w
  const bh = tile.w / tile.h > aspect ? tile.h : tile.w / aspect
  const width = bw * framing.scale
  const height = bh * framing.scale
  return {
    box: { left: (tile.w - bw) / 2, top: (tile.h - bh) / 2, width: bw, height: bh },
    video: { left: bw / 2 - framing.cx * width, top: bh / 2 - framing.cy * height, width, height },
  }
}
