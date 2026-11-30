import { afterAll, beforeAll } from 'vitest'
import { cdp } from 'vitest/browser'
import '../../src/styles.css'

// The app's real stylesheet, loaded into every client browser test on purpose:
// half of what these tests catch lives in CSS — `touch-action` decides whether
// a gesture reaches a handler at all.

/** What is focused and where the pointer sits belong to the browser context,
 *  not to a file: a file that leaves the mouse parked on a tile changes what
 *  the next file's hover chrome shows (dndtable#216). Reset both. */
export async function clearInteraction() {
  const active = document.activeElement
  if (active instanceof HTMLElement) active.blur()
  // Far outside any viewport, so the move lands on nothing.
  await cdp().send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10_000, y: 10_000 })
}

beforeAll(clearInteraction)
afterAll(clearInteraction)
