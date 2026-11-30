import { render } from 'vitest-browser-react'
import { describe, expect, test } from 'vitest'
import type { MediaSnapshot, VideoHealth } from '@screen-sharing/lib'
import type { Peer } from '@screen-sharing/protocol'
import { Stage } from '../../src/Stage.js'
import { makeMedia } from './fixtures.js'

// The call stage in a real browser: whether a person can see who is here,
// whether the video gets the screen, and whether trouble is visible on the
// tile it is about. The pure halves — which tiles, which grid — are in
// `client/test/stage.test.ts`; the health classification in
// `lib/test/videoHealth.test.ts`.

const peers: Peer[] = [{ id: 'p1', name: 'Tester' }, { id: 'ana', name: 'Ana' }, { id: 'bo', name: 'Bo' }]

/** A stream of the kind a peer would send. */
const remoteStream = () => makeMedia(1).localFeeds[0].stream

async function mount(media: MediaSnapshot, reports: Array<[string, string, number]> = []) {
  const screen = await render(
    <div style={{ width: 800, height: 600, display: 'flex' }}>
      <Stage
        selfId="p1"
        peers={peers}
        devices={[]}
        media={media}
        reportViewSize={(peerId, feedId, width) => reports.push([peerId, feedId, width])}
        settleMs={0}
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

  test('the sender is told how wide its video is drawn here, so it can send no larger', async () => {
    const media = makeMedia(0)
    media.remoteFeeds = [{ peerId: 'ana', mid: '0', feedId: 'ana-cam', label: 'Camera', stream: remoteStream() }]
    const reports: Array<[string, string, number]> = []
    await mount(media, reports)
    await expect.poll(() => reports.at(-1)?.slice(0, 2)).toEqual(['ana', 'ana-cam'])
    expect(reports.at(-1)![2]).toBeGreaterThan(300)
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

  test('your own upload being cut back is said plainly, whoever else looks fine', async () => {
    const screen = await mount(withHealth(new Map([['ana', { ...healthy, limitation: 'bandwidth' }], ['bo', healthy]])))
    await expect.element(screen.getByText(/others see you at reduced quality/i)).toBeVisible()
  })
})
