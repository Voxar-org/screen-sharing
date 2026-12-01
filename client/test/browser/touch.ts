/// <reference types="@vitest/browser-playwright" />
import { cdp } from 'vitest/browser'

// Real touches through Chromium's own input pipeline (the DevTools Protocol),
// so `touch-action`, hit-testing and pointer capture are the browser's, not
// ours: a synthesized PointerEvent would pass while a finger does nothing.

type Point = { x: number; y: number }

// Ids from 1, a force and a contact radius: Chromium treats a touch point
// without them as no finger at all.
const points = (ps: Point[]) => ps.map((p, i) => ({ x: Math.round(p.x), y: Math.round(p.y), id: i + 1, force: 1, radiusX: 12, radiusY: 12 }))

/** Two fingers down one after the other, then from `from` to `to` in steps. */
export async function pinch(from: [Point, Point], to: [Point, Point], steps = 6) {
  await cdp().send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points([from[0]]) })
  await cdp().send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(from) })
  for (let i = 1; i <= steps; i++) {
    const at = (a: Point, b: Point) => ({ x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps })
    await cdp().send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points([at(from[0], to[0]), at(from[1], to[1])]) })
  }
  await cdp().send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

/** A trackpad pinch, as browsers report it: a wheel with ctrl held. */
export async function trackpadPinch(at: Point, deltaY: number) {
  await cdp().send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY, modifiers: 2 })
}

/** Where a page point lands in this frame, measured: two mouse moves at known
 *  page points, read back as client coordinates. The runner's frame is offset
 *  and scaled, and where it sits can change between tests, so nothing about
 *  it is assumed. */
async function frameMapping(): Promise<(p: Point) => Point> {
  const seen: Point[] = []
  const record = (e: MouseEvent) => void seen.push({ x: e.clientX, y: e.clientY })
  window.addEventListener('mousemove', record, true)
  try {
    for (const p of [{ x: 10, y: 10 }, { x: 110, y: 110 }]) {
      await cdp().send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y })
    }
  } finally {
    window.removeEventListener('mousemove', record, true)
  }
  if (seen.length < 2) throw new Error('the frame did not see the calibration moves')
  const [a, b] = seen.slice(-2)
  const scaleX = (b.x - a.x) / 100
  const scaleY = (b.y - a.y) / 100
  // client = (page - 10) * scale + a  →  page = (client - a) / scale + 10
  return (p) => ({ x: (p.x - a.x) / scaleX + 10, y: (p.y - a.y) / scaleY + 10 })
}

/** An element's centre in PAGE coordinates, which is what the protocol takes. */
export async function centreOf(el: Element): Promise<Point> {
  const r = el.getBoundingClientRect()
  return (await frameMapping())({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
}

/** A mouse press at an element's centre, moved by (dx, dy) page pixels in
 *  steps, released. */
export async function mouseDrag(el: Element, dx: number, dy: number, steps = 6) {
  const from = await centreOf(el)
  await cdp().send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y })
  await cdp().send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 })
  for (let i = 1; i <= steps; i++) {
    await cdp().send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + (dx * i) / steps, y: from.y + (dy * i) / steps, button: 'left', buttons: 1 })
  }
  await cdp().send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: from.x + dx, y: from.y + dy, button: 'left', buttons: 0, clickCount: 1 })
}

/** One finger from `from` to `to`, in steps. */
export async function swipe(from: Point, to: Point, steps = 6) {
  await cdp().send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points([from]) })
  for (let i = 1; i <= steps; i++) {
    await cdp().send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points([{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }]) })
  }
  await cdp().send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}
