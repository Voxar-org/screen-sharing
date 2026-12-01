import { clampFraming, type Framing } from '@screen-sharing/lib'

/**
 * Zooming into a video on your own screen only: a scale and an offset, applied
 * as `translate(x, y) scale(scale)` from the top-left corner. The picture
 * always covers its tile — never smaller, never panned off it.
 */
export interface View {
  scale: number
  x: number
  y: number
}

export const IDENTITY: View = { scale: 1, x: 0, y: 0 }
export const MAX_VIEW_ZOOM = 5

type Size = { w: number; h: number }

/** Keep the picture covering the tile. */
function bound(view: View, size: Size): View {
  if (view.scale <= 1) return IDENTITY
  return {
    scale: view.scale,
    x: Math.min(0, Math.max(size.w * (1 - view.scale), view.x)),
    y: Math.min(0, Math.max(size.h * (1 - view.scale), view.y)),
  }
}

/** Zoom by `factor` around `focus` (tile coordinates): the point under the
 *  fingers stays under them. */
export function zoomAt(view: View, factor: number, focus: { x: number; y: number }, size: Size): View {
  const scale = Math.min(MAX_VIEW_ZOOM, Math.max(1, view.scale * factor))
  const applied = scale / view.scale
  return bound({ scale, x: focus.x - (focus.x - view.x) * applied, y: focus.y - (focus.y - view.y) * applied }, size)
}

/** Move a zoomed picture with the finger. */
export function panBy(view: View, dx: number, dy: number, size: Size): View {
  return bound({ ...view, x: view.x + dx, y: view.y + dy }, size)
}

export function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

export function midpoint(a: { x: number; y: number }, b: { x: number; y: number }): { x: number; y: number } {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

/** Zoom what our camera sends by `factor`, around (u, v): where the fingers
 *  are on our own tile, as fractions of it. What was under them stays. */
export function zoomFramingAt(f: Framing, factor: number, u: number, v: number, max?: number, min?: number): Framing {
  // The camera point under the fingers, which must stay under them.
  const px = f.cx + (u - 0.5) / f.scale
  const py = f.cy + (v - 0.5) / f.scale
  const scale = f.scale * factor
  return clampFraming({ scale, cx: px - (u - 0.5) / scale, cy: py - (v - 0.5) / scale }, max, min)
}

/** Drag what our camera sends by (du, dv), fractions of our own tile: the
 *  picture follows the finger. */
export function panFraming(f: Framing, du: number, dv: number, max?: number, min?: number): Framing {
  return clampFraming({ ...f, cx: f.cx - du / f.scale, cy: f.cy - dv / f.scale }, max, min)
}
