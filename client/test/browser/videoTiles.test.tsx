import { render } from 'vitest-browser-react'
import { beforeEach, describe, expect, test } from 'vitest'
import { VideoTiles } from '../../src/VideoTiles.js'
import { at, centreOf, keys, pen, toPagePoint, touch } from './input.js'
import { makeMedia } from './fixtures.js'

// The floating video windows, under fingers and under a pen.
//
// `client/test/tileLayout.test.ts` covers the geometry — snapping, nesting,
// z-order — as pure functions. This file covers the half that lives in the DOM:
// which gesture a pointer starts, whether a long press means something
// different from a drag, and whether hover chrome appears for a pen but not for
// a finger. All of it is pointer-type-dependent, so none of it can be tested
// without a real pointer.

/** A fresh layout key per test: TileLayout persists to localStorage. */
let token = 'tiles-0'
beforeEach(() => {
  token = `tiles-${Math.floor(performance.now() * 1000)}`
  localStorage.clear()
})

async function mounted() {
  const media = makeMedia(2)
  const screen = await render(
    <div style={{ width: 800, height: 600, position: 'relative' }}>
      <VideoTiles
        layoutKey={token}
        selfId="p1"
        peers={[{ id: 'p1', name: 'Tester' }]}
        devices={[]}
        media={media}
        reportViewSize={() => {}}
        plateOpacity={0.6}
      />
    </div>,
  )
  // One tile per local feed. The label on a tile is its owner's name, not the
  // camera's, so the tiles themselves are what to wait for.
  await expect.poll(() => screen.container.querySelectorAll('.tile').length).toBe(2)
  const tiles = screen.container.querySelectorAll<HTMLElement>('.tile')
  return { screen, first: tiles[0], second: tiles[1] }
}

/** Full geometry, where `box` deliberately keeps only what a move test needs. */
const rect = (el: HTMLElement) => {
  const r = el.getBoundingClientRect()
  return {
    x: Math.round(r.left),
    y: Math.round(r.top),
    w: Math.round(r.width),
    h: Math.round(r.height),
  }
}

const box = (el: HTMLElement) => {
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width) }
}

describe('moving a video window', () => {
  test('a finger drags it, and it stays where it is dropped', async () => {
    const { first } = await mounted()
    const before = box(first)

    await touch.drag([
      { id: 1, ...at(first, 40, 30) },
      { id: 1, ...at(first, 90, 70) },
      { id: 1, ...at(first, 140, 110) },
    ])

    const after = box(first)
    expect(after.x).not.toBe(before.x)
    expect(after.y).not.toBe(before.y)
    // Released, not still following: a second reading is identical.
    expect(box(first)).toEqual(after)
  })

  test('a pen drags it too — the same gesture, a different pointer', async () => {
    const { first } = await mounted()
    const before = box(first)

    await pen.stroke([
      { ...at(first, 40, 30), pressure: 0.7 },
      { ...at(first, 100, 80), pressure: 0.7 },
      { ...at(first, 160, 120), pressure: 0.7 },
    ])

    expect(box(first).x).not.toBe(before.x)
  })
})

describe('touch gestures that a mouse does not have', () => {
  test('a long press turns a window drag into editing one video', async () => {
    const { first } = await mounted()

    await touch.start([{ id: 1, ...at(first, 40, 30) }])
    // LONG_PRESS_MS is 550 in VideoTiles.tsx; wait past it without moving,
    // because movement is exactly what cancels this gesture.
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(first.className).toContain('feed-editing')
    await touch.end()
  })

  test('a press that moves is a drag, not a long press', async () => {
    const { first } = await mounted()

    await touch.start([{ id: 1, ...at(first, 40, 30) }])
    await touch.move([{ id: 1, ...at(first, 120, 90) }])
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(first.className).not.toContain('feed-editing')
    await touch.end()
  })

  test('two fingers resize instead of moving', async () => {
    const { first } = await mounted()
    const before = box(first)

    const a = { id: 1, ...at(first, 30, 30) }
    const b = { id: 2, ...at(first, 90, 60) }
    await touch.start([a])
    await touch.start([a, b])
    // Spread them apart: the window grows around the midpoint.
    await touch.move([
      { ...a, ...at(first, 10, 10) },
      { ...b, ...at(first, 150, 110) },
    ])
    await touch.move([
      { ...a, ...at(first, -20, -20) },
      { ...b, ...at(first, 200, 150) },
    ])
    await touch.end()

    expect(box(first).w).toBeGreaterThan(before.w)
  })
})

describe('chrome follows a precise pointer only', () => {
  test('a pen hovering a window marks the layer precise', async () => {
    const { screen, first } = await mounted()
    const layer = screen.container.querySelector('.video-layer')
    expect(layer?.className).not.toContain('precise-active')

    await pen.hover(at(first, 50, 40))

    expect(layer?.className).toContain('precise-active')
  })

  test('a finger does not: touch has no hover, and gets its chrome from gestures', async () => {
    const { screen, first } = await mounted()
    const layer = screen.container.querySelector('.video-layer')

    await touch.start([{ id: 1, ...at(first, 50, 40) }])
    await touch.end()

    expect(layer?.className).not.toContain('precise-active')
  })
})

describe('the tiles own their gestures', () => {
  test('a tile suppresses browser panning and zooming', async () => {
    const { first } = await mounted()
    expect(getComputedStyle(first).touchAction).toBe('none')
  })
})

// Chrome belongs to whatever the pointer is on, and to nothing else. Every
// assertion below exists because the owner rejected the opposite behaviour on
// 2026-08-20: a resize handle parked on every window forever ("ugly and always
// visible"), grips appearing on every tile at once while a modifier was held
// ("VISIBLE WHEREVER THE FUCKING MOUSE IS"), and two modifiers doing one job
// ("FUCKING PICK ONE"). See the memory `owner-ux-bar`.

/** Opacity as rendered, after any transition has settled. */
const shown = (el: Element | null | undefined) =>
  el ? Number(getComputedStyle(el).opacity) > 0.05 : false

const countShown = (root: ParentNode, selector: string) =>
  [...root.querySelectorAll(selector)].filter(shown).length

/** A point well clear of the videos, so nothing is pointed at. */
const nowhere = () => toPagePoint(10, 560)

describe('chrome appears only on what the pointer is on', () => {
  test('at rest a video carries no grips and no name badge', async () => {
    const { screen } = await mounted()
    const root = screen.container
    // The pointer is wherever the previous test left it, and CDP has no
    // concept of "no pointer" — so a tile that mounts under it is being
    // pointed at, and correctly shows its chrome. Move away first: this test
    // is about at rest, which has to be arranged rather than assumed.
    await pen.hover(nowhere())

    // Polled, not sampled: chrome cross-fades rather than mounting and
    // unmounting (the badge holds ~900ms before releasing, so a raw threshold
    // cannot flicker), and a previous test's fade can still be running when
    // this one mounts. Under a loaded machine that showed up as a name badge
    // caught mid-release — "at rest" is the settled state, not the first frame.
    await expect.poll(() => countShown(root, '.tile-resize, .tile-grip')).toBe(0)
    await expect.poll(() => countShown(root, '.plate-resize')).toBe(0)
    await expect.poll(() => countShown(root, '.tile-name')).toBe(0)
  })

  test('pointing at one video names it and leaves the other bare', async () => {
    const { screen, first, second } = await mounted()

    await pen.hover(at(first, 40, 30))

    await expect.poll(() => shown(first.querySelector('.tile-name'))).toBe(true)
    expect(shown(second.querySelector('.tile-name'))).toBe(false)
  })

  test('a window shows its grip when pointed at, and hides it again', async () => {
    // The fixture's two feeds arrive as one window already (a person's cameras
    // group together), which is what gives the plate its grip to carry.
    const { screen, first } = await mounted()
    const root = screen.container
    await expect.poll(() => root.querySelectorAll('.cluster-plate').length).toBe(1)

    // Away from the window: its grip is drawn but invisible.
    await pen.hover(nowhere())
    await expect.poll(() => countShown(root, '.plate-resize')).toBe(0)

    await pen.hover(at(first, 40, 30))
    await expect.poll(() => countShown(root, '.plate-resize')).toBe(1)
    // The window's grip, not the videos' own.
    expect(countShown(root, '.tile-resize, .tile-grip')).toBe(0)

    await pen.hover(nowhere())
    await expect.poll(() => countShown(root, '.plate-resize')).toBe(0)
  })

  test('the window grip is the top hit at its own centre, not covered by the videos', async () => {
    const { screen, first } = await mounted()
    const root = screen.container
    await pen.hover(at(first, 40, 30))
    await expect.poll(() => countShown(root, '.plate-resize')).toBe(1)

    const grip = root.querySelector<HTMLElement>('.plate-resize')!
    const r = grip.getBoundingClientRect()
    // elementFromPoint speaks this frame's client coordinates, not the page's.
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)

    // Drawn on the plate itself this fails: the plate sits behind the videos,
    // so the grab lands on a tile and moves the window instead of scaling it.
    expect(hit === grip || grip.contains(hit)).toBe(true)
  })

  test('dragging that grip scales the whole window, keeping the videos flush', async () => {
    const { screen, first, second } = await mounted()
    const root = screen.container
    await pen.hover(at(first, 40, 30))
    await expect.poll(() => countShown(root, '.plate-resize')).toBe(1)

    // The fixture stacks the two videos flush vertically, so "still flush"
    // is measured down the y axis.
    const before = [rect(first), rect(second)]
    const gapBefore = before[1].y - (before[0].y + before[0].h)
    const grip = root.querySelector<HTMLElement>('.plate-resize')!
    const from = centreOf(grip)
    await pen.stroke([
      { ...from, pressure: 0.6 },
      { x: from.x + 40, y: from.y + 20, pressure: 0.6 },
      { x: from.x + 90, y: from.y + 50, pressure: 0.6 },
    ])

    const after = [rect(first), rect(second)]
    expect(after[0].w).toBeGreaterThan(before[0].w)
    expect(after[1].w).toBeGreaterThan(before[1].w)
    // Relative layout preserved: they do not drift apart or overlap.
    expect(after[1].y - (after[0].y + after[0].h)).toBeCloseTo(gapBefore, 0)
  })
})

describe('Alt is the only modifier, and it acts on the video under the pointer', () => {
  test('holding Alt reveals grips on the pointed-at video alone', async () => {
    const { screen, first, second } = await mounted()
    const root = screen.container
    await pen.hover(at(first, 40, 30))
    await expect.poll(() => countShown(root, '.plate-resize')).toBe(1)

    await keys.holding('Alt', async () => {
      await expect.poll(() => shown(first.querySelector('.tile-resize'))).toBe(true)
      expect(shown(first.querySelector('.tile-grip'))).toBe(true)
      // The other video in the same window sprouts nothing.
      expect(shown(second.querySelector('.tile-resize'))).toBe(false)
      expect(shown(second.querySelector('.tile-grip'))).toBe(false)
      // And the window's own grip steps back while the video has the pointer.
      // Polled, not instant: the two grips cross-fade over the same 120ms, so
      // an immediate read can catch both mid-transition.
      await expect.poll(() => countShown(root, '.plate-resize')).toBe(0)
    })

    await expect.poll(() => shown(first.querySelector('.tile-resize'))).toBe(false)
  })

  test('Shift is not a second Alt', async () => {
    const { screen, first } = await mounted()
    const root = screen.container
    await pen.hover(at(first, 40, 30))

    await keys.holding('Shift', async () => {
      await new Promise((resolve) => setTimeout(resolve, 150))
      expect(countShown(root, '.tile-grip')).toBe(0)
    })
  })
})

describe('the name badge does not blink', () => {
  test('it is always mounted and faded, never mounted and unmounted', async () => {
    const { screen, first } = await mounted()

    // Present in the DOM while idle — mounting on the speaking flag is what
    // made it pop in and out with every pause in a sentence.
    const badge = first.querySelector('.tile-name')
    expect(badge).not.toBeNull()
    expect(shown(badge)).toBe(false)
    expect(getComputedStyle(badge!).transitionProperty).toContain('opacity')

    await pen.hover(at(first, 40, 30))
    await expect.poll(() => shown(first.querySelector('.tile-name'))).toBe(true)
  })
})
