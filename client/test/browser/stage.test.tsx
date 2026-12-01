import { cleanup, render } from 'vitest-browser-react'
import { afterEach, describe, expect, test } from 'vitest'
import { FULL_FRAME, type CallVideo, type Framing, type MediaSnapshot, type VideoHealth } from '@screen-sharing/lib'
import type { Peer } from '@screen-sharing/protocol'
import { Stage } from '../../src/Stage.js'
import { makeMedia } from './fixtures.js'
import { centreOf, mouseDrag, pinch, swipe, trackpadPinch } from './touch.js'

// The call stage in a real browser: whether a person can see who is here,
// whether the video gets the screen, and whether trouble is visible on the
// tile it is about. The pure halves — which tiles, which grid — are in
// `client/test/stage.test.ts`; the health classification in
// `lib/test/videoHealth.test.ts`.

// One stage at a time: a stage left from an earlier test sits under the next
// one and takes its touches.
afterEach(() => cleanup())

const peers: Peer[] = [{ id: 'p1', name: 'Tester' }, { id: 'ana', name: 'Ana' }, { id: 'bo', name: 'Bo' }]

/** A stream of the kind a peer would send. */
const remoteStream = () => makeMedia(1).localFeeds[0].stream

/** The call's video elements for these feeds, as `Call` hands them over. */
function videosOf(media: MediaSnapshot): CallVideo[] {
  const element = (stream: MediaStream) => Object.assign(document.createElement('video'), { srcObject: stream, muted: true, autoplay: true })
  return [
    ...media.localFeeds.map((f) => ({ key: `self/${f.feedId}`, peerId: null, feedId: f.feedId, name: '', label: f.label, mirrored: true, crop: f.crop, video: element(f.stream) })),
    ...media.remoteFeeds.map((f) => ({ key: `${f.peerId}/${f.feedId}`, peerId: f.peerId, feedId: f.feedId, name: '', label: f.label, mirrored: false, crop: () => FULL_FRAME, video: element(f.stream) })),
  ]
}

async function mount(media: MediaSnapshot, framings: Array<[string, Framing]> = [], size = { width: 800, height: 600 }, settleMs = 0, layoutKey = `room-${Math.random()}`, switches: string[] = []) {
  const screen = await render(
    <div style={{ ...size, display: 'flex' }}>
      <Stage
        selfId="p1"
        peers={peers}
        devices={[]}
        media={media}
        videos={videosOf(media)}
        layoutKey={layoutKey}
        onCameraFraming={(deviceId, framing) => framings.push([deviceId, framing])}
        onSwitchCamera={(deviceId) => switches.push(deviceId)}
        settleMs={settleMs}
      />
    </div>,
  )
  return screen
}

const tiles = (screen: Awaited<ReturnType<typeof mount>>) => [...screen.container.querySelectorAll<HTMLElement>('.stage-tile')]
const widthOf = (el: HTMLElement) => el.getBoundingClientRect().width

describe('who is here', () => {
  test('everyone has a tile; someone without a camera is shown by name and initial', async () => {
    const media = makeMedia(0)
    media.remoteFeeds = [{ peerId: 'ana', mid: '0', feedId: 'ana-cam', label: 'Camera', stream: remoteStream() }]
    const screen = await mount(media)
    await expect.poll(() => tiles(screen).length).toBe(3)
    await expect.element(screen.getByText('Tester (you)')).toBeVisible()
    const bo = tiles(screen).find((tile) => tile.textContent?.includes('Bo'))!
    expect(bo.querySelector('video')).toBeNull()
    expect(bo.querySelector('.avatar')?.textContent).toBe('B')
    const ana = tiles(screen).find((tile) => tile.textContent?.includes('Ana'))!
    expect(ana.querySelector('video')).not.toBeNull()
  })

  test('the one speaking is marked on their tile', async () => {
    const media = makeMedia(0)
    media.speaking = new Set(['ana'])
    const screen = await mount(media)
    await expect.poll(() => tiles(screen).filter((tile) => tile.classList.contains('speaking')).map((t) => t.textContent)).toEqual(['AAna'])
  })
})

describe('the screen goes to the video', () => {
  test('tiles fill the stage rather than sitting in a corner', async () => {
    const media = makeMedia(1)
    media.remoteFeeds = [{ peerId: 'ana', mid: '0', feedId: 'ana-cam', label: 'Camera', stream: remoteStream() }]
    const screen = await mount(media)
    // Three tiles in 800×600: the biggest 16:9 fit is two columns, ~396 px each.
    await expect.poll(() => tiles(screen).map((tile) => Math.round(widthOf(tile)))).toEqual([396, 396, 396])
  })

  test('clicking a tile spotlights it; clicking it again puts it back', async () => {
    const media = makeMedia(1)
    const screen = await mount(media)
    await expect.poll(() => tiles(screen).length).toBe(3)
    const ana = () => tiles(screen).find((tile) => tile.textContent?.includes('Ana'))!
    ana().click()
    await expect.poll(() => widthOf(ana())).toBeGreaterThan(600)
    for (const other of tiles(screen).filter((tile) => tile !== ana())) expect(widthOf(other)).toBeLessThan(widthOf(ana()) / 3)
    ana().click()
    await expect.poll(() => Math.round(widthOf(ana()))).toBe(396)
  })

  test('spotlighting moves a feed, never rebuilds it: the same tile, the same picture', async () => {
    const media = makeMedia(1)
    media.remoteFeeds = [{ peerId: 'ana', mid: '0', feedId: 'ana-cam', label: 'Camera', stream: remoteStream() }]
    const screen = await mount(media)
    await expect.poll(() => tiles(screen).length).toBe(3)
    const before = tiles(screen).map((tile) => [tile, tile.querySelector('video')])
    const ana = before.find(([tile]) => tile!.textContent?.includes('Ana'))![0] as HTMLElement
    ana.click()
    await expect.poll(() => widthOf(ana)).toBeGreaterThan(600)
    expect(tiles(screen).map((tile) => [tile, tile.querySelector('video')])).toEqual(before)
  })
})

const healthy: VideoHealth = {
  down: { fps: 25, width: 640, height: 360, lossPct: 0, freezeMs: 0, audioLossPct: 0 },
  up: { lossPct: 0, rttMs: 30 },
  limitation: 'none',
}
const breakingUp: VideoHealth = { ...healthy, down: { ...healthy.down, fps: 3, lossPct: 9 } }

/** Ana and Bo each sending one feed, with whatever health the test wants. */
function withHealth(video: Map<string, VideoHealth>, unreachable: string[] = []): MediaSnapshot {
  const media = makeMedia(1)
  media.video = video
  media.unreachable = new Set(unreachable)
  media.remoteFeeds = ['ana', 'bo'].map((peerId) => ({
    peerId,
    mid: `${peerId}-0`,
    feedId: `${peerId}-cam`,
    label: 'Camera',
    stream: remoteStream(),
  }))
  return media
}

// dndtable#83, #93 and #298, carried over from the windowed tiles.
describe('what a person sees when video goes bad', () => {
  test('a healthy call says nothing at all', async () => {
    const screen = await mount(withHealth(new Map([['ana', healthy], ['bo', healthy]])))
    await expect.poll(() => tiles(screen).length).toBe(3)
    expect(screen.container.querySelectorAll('[role="status"]').length).toBe(0)
  })

  test('a peer that never connected is badged, says the room is fine, and only they are', async () => {
    // Such a peer produces no stats at all, so only the unreachable report can
    // explain its blank tile.
    const screen = await mount(withHealth(new Map([['ana', healthy]]), ['bo']))
    const badge = screen.getByLabelText(/Could not connect to this person/)
    await expect.element(badge).toHaveAccessibleName(/rest of the room is unaffected/)
    expect(screen.container.querySelectorAll('.tile-health').length).toBe(1)
  })

  test('one bad peer is badged on its own tile, small, and clear of the name', async () => {
    const screen = await mount(withHealth(new Map([['ana', breakingUp], ['bo', healthy]])))
    const badge = screen.getByLabelText(/coming through badly|breaking up/i)
    await expect.element(badge).toBeVisible()
    await expect.element(screen.getByText(/not yours/i)).not.toBeInTheDocument()
    const el = badge.element() as HTMLElement
    const tile = el.closest('.stage-tile') as HTMLElement
    await expect.poll(() => widthOf(tile)).toBeGreaterThan(0)
    expect(el.getBoundingClientRect().width / widthOf(tile)).toBeLessThan(0.25)
    const b = el.getBoundingClientRect()
    const n = tile.querySelector('.tile-name')!.getBoundingClientRect()
    expect(b.left < n.right && b.right > n.left && b.top < n.bottom && b.bottom > n.top).toBe(false)
  })

  test('everyone bad at once says it is your connection, in one line', async () => {
    const screen = await mount(withHealth(new Map([['ana', breakingUp], ['bo', breakingUp]])))
    await expect.element(screen.getByText(/your connection, not theirs/i)).toBeVisible()
  })

  test('a room-wide note is one short line over the video, the whole story in its name', async () => {
    const screen = await mount(withHealth(new Map([['ana', { ...healthy, limitation: 'bandwidth' }], ['bo', healthy]])), [], { width: 380, height: 700 })
    const note = screen.getByRole('status')
    await expect.element(note).toHaveAccessibleName(/cut back to fit your upload/i)
    const el = note.element() as HTMLElement
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight)
    expect(el.getBoundingClientRect().height).toBeLessThan(lineHeight * 1.8)
  })

  test('and says nothing about trouble that has not lasted: every call starts with its upload ramping up', async () => {
    const screen = await mount(withHealth(new Map([['ana', { ...healthy, limitation: 'bandwidth' }], ['bo', healthy]])), [], undefined, 60_000)
    await expect.poll(() => tiles(screen).length).toBe(3)
    expect(screen.container.querySelector('.stage-verdict')).toBeNull()
  })

  test('your own upload being cut back is said plainly, whoever else looks fine', async () => {
    const screen = await mount(withHealth(new Map([['ana', { ...healthy, limitation: 'bandwidth' }], ['bo', healthy]])))
    await expect.element(screen.getByText(/others see you at reduced quality/i)).toBeVisible()
  })
})

describe('pinching a video', () => {
  /** How far a video is zoomed on screen: its drawn width over its tile's (the
   *  pictures and tiles here are both 16:9). */
  const scaleOf = (tile: HTMLElement) => tile.querySelector('video')!.getBoundingClientRect().width / tile.getBoundingClientRect().width

  /** Ana sending a camera, and our own. */
  async function withCameras() {
    const media = makeMedia(1)
    media.remoteFeeds = [{ peerId: 'ana', mid: '0', feedId: 'ana-cam', label: 'Camera', stream: remoteStream() }]
    const framings: Array<[string, Framing]> = []
    // Inside the runner's frame (414 px wide): a finger outside the viewport
    // lands on nothing.
    const screen = await mount(media, framings, { width: 380, height: 700 })
    // Laid out, not just rendered: the stage sizes its tiles once it knows its
    // own size, and a finger aimed before that lands where a tile used to be.
    await expect.poll(() => tiles(screen).map((t) => Math.round(t.getBoundingClientRect().width))).toEqual([380, 380, 380])
    const tile = (name: string) => tiles(screen).find((t) => t.textContent?.includes(name))!
    return { screen, framings, tile }
  }

  test("someone else's video zooms on your screen, and the page does not", async () => {
    const { tile } = await withCameras()
    const { x, y } = await centreOf(tile('Ana'))
    await pinch([{ x: x - 20, y }, { x: x + 20, y }], [{ x: x - 80, y }, { x: x + 80, y }])
    await expect.poll(() => scaleOf(tile('Ana'))).toBeGreaterThan(2)
    expect(visualViewport!.scale).toBe(1)
  })

  test('a trackpad pinch zooms it too, and a double tap puts it back', async () => {
    const { tile } = await withCameras()
    await trackpadPinch(await centreOf(tile('Ana')), -100)
    await expect.poll(() => scaleOf(tile('Ana'))).toBeGreaterThan(1)
    tile('Ana').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await expect.poll(() => scaleOf(tile('Ana'))).toBe(1)
  })

  test('your own camera frames what everyone receives, around your fingers', async () => {
    const { tile, framings } = await withCameras()
    const { x, y } = await centreOf(tile('Tester'))
    // On the right of the tile, which shows our front camera as a mirror: the
    // LEFT of what the camera sees.
    const right = x + 60
    await pinch([{ x: right - 15, y }, { x: right + 15, y }], [{ x: right - 45, y }, { x: right + 45, y }])
    await expect.poll(() => framings.at(-1)?.[1].scale ?? 0).toBeGreaterThan(2)
    const [deviceId, framing] = framings.at(-1)!
    expect(deviceId).toBe('device-cam0')
    expect(framing.cx).toBeLessThan(0.5)
    // Shown as a region of the camera itself, laid out, never transformed.
    expect(getComputedStyle(tile('Tester').querySelector('video')!).transform).toBe('none')
  })

  test('a finger whose lifting never arrived does not break every pinch after it', async () => {
    // iOS can take a touch over without telling the page it ended. Left in
    // the gesture's list, that finger made every later pinch count three.
    const { tile } = await withCameras()
    for (const pointerId of [41, 42]) {
      tile('Ana').dispatchEvent(new PointerEvent('pointerdown', { pointerId, pointerType: 'touch', isPrimary: pointerId === 41, bubbles: true, clientX: 50, clientY: 50 }))
    }
    const { x, y } = await centreOf(tile('Ana'))
    await pinch([{ x: x - 20, y }, { x: x + 20, y }], [{ x: x - 80, y }, { x: x + 80, y }])
    await expect.poll(() => scaleOf(tile('Ana'))).toBeGreaterThan(2)
  })

  test('one finger on your zoomed-in camera pans what is sent', async () => {
    // The Stage is given framings; the call would hand the newest back as
    // the camera's own. Here the newest is fed back by hand.
    const media = makeMedia(1)
    media.remoteFeeds = [{ peerId: 'ana', mid: '0', feedId: 'ana-cam', label: 'Camera', stream: remoteStream() }]
    const framings: Array<[string, Framing]> = []
    const screen = await mount(media, framings, { width: 380, height: 700 })
    await expect.poll(() => tiles(screen).map((t) => Math.round(t.getBoundingClientRect().width))).toEqual([380, 380, 380])
    const mine = () => tiles(screen).find((t) => t.textContent?.includes('Tester'))!
    const { x, y } = await centreOf(mine())
    await pinch([{ x: x - 15, y }, { x: x + 15, y }], [{ x: x - 60, y }, { x: x + 60, y }])
    await expect.poll(() => framings.at(-1)?.[1].scale ?? 0).toBeGreaterThan(2)
    const zoomed = framings.at(-1)![1]
    media.localFeeds[0].framing = zoomed
    await screen.rerender(
      <div style={{ width: 380, height: 700, display: 'flex' }}>
        <Stage selfId="p1" peers={peers} devices={[]} media={{ ...media }} videos={videosOf(media)} onCameraFraming={(d, f) => framings.push([d, f])} onSwitchCamera={() => {}} layoutKey="pan" settleMs={0} />
      </div>,
    )
    const count = framings.length
    await swipe({ x, y }, { x: x + 60, y })
    await expect.poll(() => framings.length).toBeGreaterThan(count)
    // A mirrored front camera: a finger moving right shows more of what is to
    // the camera's right, so the centre moves that way.
    expect(framings.at(-1)![1].cx).not.toBeCloseTo(zoomed.cx, 3)
  })

  test('a pinch is not a click: the tile is not spotlit by it', async () => {
    const { tile } = await withCameras()
    const before = tile('Ana').getBoundingClientRect().width
    const { x, y } = await centreOf(tile('Ana'))
    await pinch([{ x: x - 20, y }, { x: x + 20, y }], [{ x: x - 50, y }, { x: x + 50, y }])
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(tile('Ana').getBoundingClientRect().width).toBe(before)
  })
})

describe('placing feeds freely', () => {
  const rectOf = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
  }

  /** Our camera and Ana's, laid out in the runner's frame (414 px wide). */
  async function laidOut(layoutKey = `room-${Math.random()}`) {
    const media = makeMedia(1)
    media.remoteFeeds = [{ peerId: 'ana', mid: '0', feedId: 'ana-cam', label: 'Camera', stream: remoteStream() }]
    const screen = await mount(media, [], { width: 380, height: 700 }, 0, layoutKey)
    await expect.poll(() => tiles(screen).map((t) => Math.round(t.getBoundingClientRect().width))).toEqual([380, 380, 380])
    const tile = (name: string) => tiles(screen).find((t) => t.textContent?.includes(name))!
    return { screen, tile }
  }

  test('a feed moves by its name bar, and the others stay where they were', async () => {
    const { tile } = await laidOut()
    const before = { ana: rectOf(tile('Ana')), me: rectOf(tile('Tester')) }
    await mouseDrag(tile('Ana').querySelector('.tile-name')!, 0, -60)
    await expect.poll(() => rectOf(tile('Ana')).y).toBeLessThan(before.ana.y - 30)
    expect(rectOf(tile('Tester'))).toEqual(before.me)
    expect(rectOf(tile('Ana')).w).toBe(before.ana.w)
  })

  test('a feed is sized from its corner to any shape', async () => {
    const { tile } = await laidOut()
    const before = rectOf(tile('Tester'))
    // Narrower and taller: a phone held upright, say.
    await mouseDrag(tile('Tester').querySelector('.tile-resize')!, -150, 120)
    await expect.poll(() => rectOf(tile('Tester')).w).toBeLessThan(before.w - 80)
    const after = rectOf(tile('Tester'))
    expect(after.h).toBeGreaterThan(before.h + 60)
    expect([after.x, after.y]).toEqual([before.x, before.y])
  })

  test('the layout is kept for the room, and Arrange puts the grid back', async () => {
    const key = `room-${Math.random()}`
    const first = await laidOut(key)
    await mouseDrag(first.tile('Ana').querySelector('.tile-name')!, 0, -60)
    await expect.poll(() => rectOf(first.tile('Ana')).y).toBeLessThan(250)
    const moved = rectOf(first.tile('Ana'))
    await cleanup()

    const again = await mount(
      (() => {
        const media = makeMedia(1)
        media.remoteFeeds = [{ peerId: 'ana', mid: '0', feedId: 'ana-cam', label: 'Camera', stream: remoteStream() }]
        return media
      })(),
      [],
      { width: 380, height: 700 },
      0,
      key,
    )
    const ana = () => tiles(again).find((t) => t.textContent?.includes('Ana'))!
    await expect.poll(() => rectOf(ana())).toEqual(moved)

    again.getByRole('button', { name: 'Arrange' }).element().dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await expect.poll(() => tiles(again).map((t) => Math.round(t.getBoundingClientRect().width))).toEqual([380, 380, 380])
    await expect.element(again.getByRole('button', { name: 'Arrange' })).not.toBeInTheDocument()
  })

  test("feeds brought to the front stay under the room's note and Arrange", async () => {
    const key = `room-${Math.random()}`
    const first = await laidOut(key)
    // Ana to the very top, under the note and Arrange.
    await mouseDrag(first.tile('Ana').querySelector('.tile-name')!, 0, -400)
    await expect.poll(() => rectOf(first.tile('Ana')).y).toBeLessThan(30)
    await cleanup()
    // A room-wide fault, and every feed raised a few times over it.
    const media = withHealth(new Map([['ana', { ...healthy, limitation: 'bandwidth' }], ['bo', healthy]]))
    const screen = await mount(media, [], { width: 380, height: 700 }, 0, key)
    const note = screen.getByRole('status').element()
    for (let i = 0; i < 3; i++) {
      for (const tile of tiles(screen)) {
        tile.click()
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
    }
    // Brought to the front, each in turn: Bo last.
    expect(tiles(screen).map((t) => Number(t.style.zIndex))).toEqual([1, 2, 3])
    for (const el of [note, screen.getByRole('button', { name: 'Arrange' }).element()]) {
      const r = el.getBoundingClientRect()
      expect(el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))).toBe(true)
    }
  })

  test('fingers on the picture still zoom it: they never move the feed', async () => {
    const { tile } = await laidOut()
    await mouseDrag(tile('Ana').querySelector('.tile-name')!, 0, -40)
    await expect.poll(() => tile('Ana').style.position || getComputedStyle(tile('Ana')).position).toBe('absolute')
    const placed = rectOf(tile('Ana'))
    const { x, y } = await centreOf(tile('Ana'))
    await pinch([{ x: x - 20, y }, { x: x + 20, y }], [{ x: x - 70, y }, { x: x + 70, y }])
    await expect.poll(() => tile('Ana').querySelector('video')!.getBoundingClientRect().width / tile('Ana').getBoundingClientRect().width).toBeGreaterThan(1.5)
    expect(rectOf(tile('Ana'))).toEqual(placed)
  })
})

describe("your own camera's lenses", () => {
  /** An iPhone's cameras, as the browser lists them. */
  const iphone = ['Back Triple Camera', 'Back Ultra Wide Camera', 'Back Camera', 'Back Telephoto Camera', 'Front Camera'].map(
    (label) => ({ deviceId: label, label, kind: 'videoinput', groupId: '' }),
  ) as unknown as MediaDeviceInfo[]

  test('a button per camera on the side in use; a tap switches to it; the one in use is marked', async () => {
    const media = makeMedia(1)
    media.cameras = iphone
    media.localFeeds[0].deviceId = 'Back Camera'
    const switches: string[] = []
    const screen = await mount(media, [], undefined, 0, undefined, switches)
    await expect.element(screen.getByRole('button', { name: '1×' })).toHaveAttribute('aria-pressed', 'true')
    expect([...screen.container.querySelectorAll('.lens-buttons button')].map((b) => b.textContent)).toEqual(['0.5×', '1×', 'Tele'])
    screen.getByRole('button', { name: 'Tele' }).element().dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(switches).toEqual(['Back Telephoto Camera'])
    // A lens tap is not a tap on the tile: nothing spotlit.
    await expect.element(screen.getByLabelText('Tester (you), spotlit')).not.toBeInTheDocument()
  })

  test('a computer camera has no lens buttons', async () => {
    const screen = await mount(makeMedia(1))
    await expect.poll(() => screen.container.querySelectorAll('.stage-tile').length).toBeGreaterThan(0)
    expect(screen.container.querySelector('.lens-buttons')).toBeNull()
  })
})

describe('how a picture sits in its tile', () => {
  const rect = (el: Element) => el.getBoundingClientRect()

  /** Our camera and Ana's, each placed as a square tile. */
  async function squares() {
    const key = `room-${Math.random()}`
    localStorage.setItem(
      `screen-sharing:layout:${key}`,
      JSON.stringify({
        'ana/person': { x: 0, y: 0, w: 1, h: 0.5, z: 1 },
        'p1/person': { x: 0, y: 0.5, w: 1, h: 0.5, z: 2 },
        // Bo, a corner out of the way: a newcomer on a full stage lands on top.
        'bo/person': { x: 0.75, y: 0.9, w: 0.25, h: 0.1, z: 3 },
      }),
    )
    const media = makeMedia(1)
    media.remoteFeeds = [{ peerId: 'ana', mid: '0', feedId: 'ana-cam', label: 'Camera', stream: remoteStream() }]
    const screen = await mount(media, [], { width: 340, height: 680 }, 0, key)
    const tile = (name: string) => tiles(screen).find((t) => t.textContent?.includes(name))!
    await expect.poll(() => Math.round(rect(tile('Ana')).height)).toBe(340)
    await expect.poll(() => tile('Ana').querySelector('video')!.videoWidth).toBeGreaterThan(0)
    await expect.poll(() => tile('Tester').querySelector('video')!.videoWidth).toBeGreaterThan(0)
    return { tile }
  }

  test("your own picture is all there: fitted inside a tile of another shape, never cut off", async () => {
    const { tile } = await squares()
    const t = rect(tile('Tester'))
    await expect.poll(() => Math.round(rect(tile('Tester').querySelector('video')!).height)).toBe(Math.round((t.width * 9) / 16))
    const v = rect(tile('Tester').querySelector('video')!)
    expect(v.left).toBeGreaterThanOrEqual(t.left - 0.5)
    expect(v.right).toBeLessThanOrEqual(t.right + 0.5)
    expect(v.top).toBeGreaterThan(t.top)
  })

  test("someone else's picture fills its tile, and one finger slides to the part it cuts off — at 1× too", async () => {
    const { tile } = await squares()
    const video = () => rect(tile('Ana').querySelector('video')!)
    await expect.poll(() => Math.round(video().height)).toBe(340)
    const before = video().left
    expect(before).toBeLessThan(rect(tile('Ana')).left - 50)
    const { x, y } = await centreOf(tile('Ana'))
    await swipe({ x, y }, { x: x + 120, y })
    await expect.poll(() => video().left).toBeGreaterThan(before + 40)
    // Never past the picture's own edge.
    expect(video().left).toBeLessThanOrEqual(rect(tile('Ana')).left + 0.5)
  })

  test('no video is ever transformed: iOS Safari draws that wrongly', async () => {
    const { tile } = await squares()
    const { x, y } = await centreOf(tile('Ana'))
    await pinch([{ x: x - 15, y }, { x: x + 15, y }], [{ x: x - 60, y }, { x: x + 60, y }])
    for (const v of document.querySelectorAll('.stage-tile video')) expect(getComputedStyle(v).transform).toBe('none')
  })
})
