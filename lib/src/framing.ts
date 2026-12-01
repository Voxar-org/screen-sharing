/**
 * Which part of a camera is sent: `scale` (1 = the whole picture) and the
 * centre of the region shown, as fractions of the picture. Resolution-free,
 * so the same framing holds whatever size the camera delivers.
 */
export interface Framing {
  scale: number
  cx: number
  cy: number
}

export const FULL_FRAME: Framing = { scale: 1, cx: 0.5, cy: 0.5 }

/** How far a crop goes: past this, a 1280-wide camera has under 260 pixels
 *  of real picture left. A camera with optical zoom goes further: its own
 *  zoom first, then this much crop on top (`LocalFeed.maxFraming`). */
export const MAX_FRAMING_SCALE = 5

/** Inside the picture, between `min` and `max`. Below 1 is wider than the
 *  picture the camera started with — its own zoom, out — and is always
 *  centred: there is nothing wider to move around in. */
export function clampFraming(f: Framing, max = MAX_FRAMING_SCALE, min = 1): Framing {
  const scale = Math.min(max, Math.max(min, f.scale))
  if (scale === 1) return FULL_FRAME
  if (scale < 1) return { scale, cx: 0.5, cy: 0.5 }
  const half = 1 / (2 * scale)
  return {
    scale,
    cx: Math.min(1 - half, Math.max(half, f.cx)),
    cy: Math.min(1 - half, Math.max(half, f.cy)),
  }
}

/** The region of a `width`×`height` picture to draw, for `drawImage`. */
export function cropRect(f: Framing, width: number, height: number): { sx: number; sy: number; sw: number; sh: number } {
  const { scale, cx, cy } = clampFraming(f)
  const sw = width / scale
  const sh = height / scale
  return { sx: cx * width - sw / 2, sy: cy * height - sh / 2, sw, sh }
}

/**
 * How far the camera's own (optical) zoom should go for this framing: as far
 * as asked, as far as the camera goes, and only as far as the region still
 * fits in its view — the camera zooms into its centre, so a region off the
 * middle limits it. `maxOptical` is the camera's own range, as a factor.
 */
export function opticalFactor(f: Framing, maxOptical: number, minOptical = 1): number {
  // Wider than the start: the camera's own zoom, out, as far as it goes.
  if (f.scale < 1) return Math.max(minOptical, f.scale)
  const offCentre = Math.max(Math.abs(f.cx - 0.5), Math.abs(f.cy - 0.5))
  const fits = 1 / (2 * offCentre + 1 / f.scale)
  return Math.max(1, Math.min(f.scale, maxOptical, fits))
}

/** What is left to crop once the camera has zoomed in `optical`×: the same
 *  region, in the zoomed picture's own fractions. */
export function residualFraming(f: Framing, optical: number): Framing {
  return clampFraming({
    scale: f.scale / optical,
    cx: 0.5 + (f.cx - 0.5) * optical,
    cy: 0.5 + (f.cy - 0.5) * optical,
  })
}
