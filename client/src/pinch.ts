import { clampFraming, type Framing } from '@screen-sharing/lib'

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
