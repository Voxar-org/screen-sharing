/// <reference types="@vitest/browser-playwright" />
// The provider package is what teaches `vitest/browser` that a CDP session
// has `send` — the base type is an empty interface, deliberately, because
// CDP only exists under playwright + chromium.

import { cdp } from 'vitest/browser'

// Real input, not synthesized events.
//
// These helpers drive Chromium's own input pipeline over the DevTools Protocol,
// so the browser produces the pointer events itself: hit-testing, `touch-action`,
// implicit pointer capture, primary/secondary pointer rules and coalescing are
// the browser's, not ours. Dispatching `new PointerEvent(...)` at an element
// skips every one of those and would let a component pass while being unusable
// with a real pen.
//
// What this cannot do — stated so no one reads more into a green suite than is
// there: it proves Chromium. It does not prove WebKit/Safari, an Apple Pencil or
// an S Pen. Those are measured on the hardware with dndtable's probe page
// (client/public/input-probe.html, dndtable#25), and its readings are what these tests
// should encode once they exist.

/**
 * Element-relative coordinates, converted into the top-level page coordinates
 * CDP dispatches in.
 *
 * The two are NOT the same number. Tests run inside an iframe whose internal
 * viewport (414×896 here) is laid out at a different size in the page (333×720),
 * so everything inside is scaled by ~0.8. Sending a raw `getBoundingClientRect`
 * value puts the pointer ~24% too far right and down: harmless on a 240px video
 * tile, which is why this went unnoticed, and fatal on a 30px grip — the press
 * lands on whatever is behind it and the test proves nothing. Measured, not
 * assumed: `frameElement`'s rect against this frame's own viewport.
 */
export function at(element: Element, dx: number, dy: number): { x: number; y: number } {
  const r = element.getBoundingClientRect()
  return toPagePoint(r.left + dx, r.top + dy)
}

/** Client coordinates in this frame → page coordinates for CDP. */
export function toPagePoint(clientX: number, clientY: number): { x: number; y: number } {
  const frame = window.frameElement as HTMLElement | null
  if (!frame) return { x: Math.round(clientX), y: Math.round(clientY) }
  const rect = frame.getBoundingClientRect()
  const scaleX = rect.width / window.innerWidth
  const scaleY = rect.height / window.innerHeight
  return {
    x: Math.round(rect.left + clientX * scaleX),
    y: Math.round(rect.top + clientY * scaleY),
  }
}

/** The page point at an element's centre — what a grip-sized target needs. */
export function centreOf(element: Element): { x: number; y: number } {
  const r = element.getBoundingClientRect()
  return toPagePoint(r.left + r.width / 2, r.top + r.height / 2)
}

export interface PenPoint {
  x: number
  y: number
  /** 0..1. Chromium maps this to PointerEvent.pressure. */
  pressure?: number
  /** Degrees, -90..90. */
  tiltX?: number
  tiltY?: number
  /** Degrees, 0..359 — barrel rotation, which the S Pen reports and a mouse cannot. */
  twist?: number
}

export interface TouchPoint {
  /** Stable per finger for the life of the gesture; becomes pointerId. */
  id: number
  x: number
  y: number
  /** 0..1, PointerEvent.pressure for touch. */
  force?: number
  radiusX?: number
  radiusY?: number
}

async function mouse(type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', p: PenPoint) {
  await cdp().send('Input.dispatchMouseEvent', {
    type,
    x: p.x,
    y: p.y,
    button: 'left',
    // `buttons` is a bitmask of what is held; a pen tip down is the primary button.
    buttons: type === 'mouseReleased' ? 0 : 1,
    clickCount: type === 'mouseMoved' ? 0 : 1,
    pointerType: 'pen',
    force: p.pressure ?? 0.5,
    tiltX: p.tiltX ?? 0,
    tiltY: p.tiltY ?? 0,
    twist: p.twist ?? 0,
  })
}

export const pen = {
  down: (p: PenPoint) => mouse('mousePressed', p),
  move: (p: PenPoint) => mouse('mouseMoved', p),
  up: (p: PenPoint) => mouse('mouseReleased', { ...p, pressure: 0 }),

  /** Tip down at the first point, through the rest, then up at the last. */
  async stroke(points: PenPoint[]) {
    if (points.length === 0) throw new Error('pen.stroke needs at least one point')
    await pen.down(points[0])
    for (const p of points.slice(1)) await pen.move(p)
    await pen.up(points[points.length - 1])
  },

  /** Hovering — a pen reports position before it touches the surface. */
  hover: (p: PenPoint) =>
    cdp().send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: p.x,
      y: p.y,
      buttons: 0,
      pointerType: 'pen',
      force: 0,
      tiltX: p.tiltX ?? 0,
      tiltY: p.tiltY ?? 0,
    }),
}

/**
 * Held modifier keys, through Chromium's own input pipeline.
 *
 * A modifier is not decoration: it changes what the next pointer gesture means
 * (Alt = "this one video, not its window"). Components read `altKey` off events
 * they never dispatched, and a hand-made `KeyboardEvent` sets that flag without
 * the browser believing the key is down — so a component that also asks the
 * browser (or that clears state on blur) would pass a test and fail a user.
 */
const MODIFIER = { Alt: { code: 'AltLeft', keyCode: 18, bit: 1 }, Shift: { code: 'ShiftLeft', keyCode: 16, bit: 8 } } as const

export const keys = {
  down: (key: keyof typeof MODIFIER) => (
    // Pointer input is aimed by coordinate; key input follows focus, and the
    // test frame does not have it until asked. Without this the key event goes
    // to the host page and the component under test never hears it.
    window.focus(),
    cdp().send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code: MODIFIER[key].code,
      windowsVirtualKeyCode: MODIFIER[key].keyCode,
      nativeVirtualKeyCode: MODIFIER[key].keyCode,
      // The bitmask says which modifiers are held *during* this event; for the
      // modifier's own keydown that includes itself, which is what makes
      // `event.altKey` true on the very first event a listener sees.
      modifiers: MODIFIER[key].bit,
    })
  ),
  up: (key: keyof typeof MODIFIER) =>
    cdp().send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code: MODIFIER[key].code,
      windowsVirtualKeyCode: MODIFIER[key].keyCode,
      nativeVirtualKeyCode: MODIFIER[key].keyCode,
      modifiers: 0,
    }),

  /** Hold a modifier for the duration of `body`, released even if it throws. */
  async holding(key: keyof typeof MODIFIER, body: () => Promise<void>) {
    await keys.down(key)
    try {
      await body()
    } finally {
      await keys.up(key)
    }
  },
}

function points(ps: TouchPoint[]) {
  return ps.map((p) => ({
    x: p.x,
    y: p.y,
    id: p.id,
    force: p.force ?? 1,
    radiusX: p.radiusX ?? 12,
    radiusY: p.radiusY ?? 12,
  }))
}

export const touch = {
  /** Every finger currently down, including the ones already down. */
  start: (ps: TouchPoint[]) =>
    cdp().send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(ps) }),
  move: (ps: TouchPoint[]) =>
    cdp().send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(ps) }),
  /**
   * Lift every finger. Chromium ends the whole sequence on an empty point list,
   * which is all this app's gestures need; a partial lift would be a separate
   * helper rather than an optional argument nobody could see was ignored.
   */
  end: () => cdp().send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }),
  /** The interruption path the map spec cares about: a gesture taken away mid-stroke. */
  cancel: () => cdp().send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }),

  /** One finger down, along the path, up. */
  async drag(path: TouchPoint[]) {
    if (path.length === 0) throw new Error('touch.drag needs at least one point')
    await touch.start([path[0]])
    for (const p of path.slice(1)) await touch.move([p])
    await touch.end()
  },

  /**
   * Two fingers moving together — the pan/zoom gesture. `steps` intermediate
   * moves, so a component that only reacts to movement sees movement.
   */
  async pinch(from: [TouchPoint, TouchPoint], to: [TouchPoint, TouchPoint], steps = 4) {
    await touch.start([from[0]])
    await touch.start([from[0], from[1]])
    for (let i = 1; i <= steps; i++) {
      const t = i / steps
      await touch.move([lerp(from[0], to[0], t), lerp(from[1], to[1], t)])
    }
    await touch.end()
  },
}

function lerp(a: TouchPoint, b: TouchPoint, t: number): TouchPoint {
  return { ...a, x: Math.round(a.x + (b.x - a.x) * t), y: Math.round(a.y + (b.y - a.y) * t) }
}
