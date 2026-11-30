import { render } from 'vitest-browser-react'
import { beforeEach, describe, expect, test } from 'vitest'
import { VideoTiles } from '../../src/VideoTiles.js'
import type { VideoHealth } from '@screen-sharing/lib'
import { makeMedia } from './fixtures.js'

// dndtable#83 in the DOM: the pure classification is covered by
// `lib/test/videoHealth.test.ts`; this covers the half that only a real
// browser can answer — whether a person would actually see it. Chromium only,
// which is all this repo has.

let token = 'health-0'
beforeEach(() => {
  token = `health-${Math.floor(performance.now() * 1000)}`
  localStorage.clear()
})

const healthy: VideoHealth = {
  down: { fps: 25, width: 640, height: 360, lossPct: 0, freezeMs: 0, audioLossPct: 0 },
  up: { lossPct: 0, rttMs: 30 },
  limitation: 'none',
}
const breakingUp: VideoHealth = { ...healthy, down: { ...healthy.down, fps: 3, lossPct: 9 } }

/** Two other people, each sending one feed, with whatever health the test wants. */
async function table(video: Map<string, VideoHealth>, unreachable: string[] = []) {
  const peers = [{ id: 'p1', name: 'Tester' }, { id: 'ana', name: 'Ana' }, { id: 'bo', name: 'Bo' }]
  const media = makeMedia(1)
  media.video = video
  media.unreachable = new Set(unreachable)
  // Feeds for every peer the test names, INCLUDING an unreachable one: a peer
  // the watchdog gave up on still has a tile, and the blank tile is the thing
  // being explained.
  media.remoteFeeds = [...new Set([...video.keys(), ...unreachable])].map((peerId) => ({
    peerId,
    mid: `${peerId}-0`,
    feedId: `${peerId}-cam`,
    label: 'Camera',
    stream: makeMedia(1).localFeeds[0].stream,
  }))
  return render(
    <div style={{ width: 800, height: 600, position: 'relative' }}>
      <VideoTiles
        layoutKey={token}
        selfId="p1"
        peers={peers}
        devices={[]}
        media={media}
        reportViewSize={() => {}}
        plateOpacity={0.6}
        settleMs={0}
      />
    </div>,
  )
}

describe('what a person sees when video goes bad', () => {
  test('a healthy call says nothing at all', async () => {
    const screen = await table(new Map([['ana', healthy], ['bo', healthy]]))
    await expect.element(screen.getByLabelText('Breaking up')).not.toBeInTheDocument()
    await expect.element(screen.getByRole('status')).not.toBeInTheDocument()
  })

  /* dndtable#298, in the DOM. dndtable's owner: "I don't understand any of this and I don't see
   * why you can't make an informed decision on it." The decision was the cap;
   * this is the half he would actually see.
   *
   * A peer the watchdog gave up on produces NO stats — it never connected — so
   * `isPoorVideo` reads it as "not bad" and every check above passes while the
   * person looks at a blank tile with nothing to explain it. That is the
   * failure a unit test of the classifier cannot reach. */
  test('THE CONTROL: a peer that never connected is badged, and says the room is fine', async () => {
    const screen = await table(new Map([['ana', healthy]]), ['bo'])
    const badge = screen.getByLabelText(/Could not connect to this person/)
    await expect.element(badge).toBeInTheDocument()
    // The words matter as much as the badge: "breaking up" would be false — it
    // is not breaking up, it never arrived — and a person needs to know the
    // rest of the room is unaffected.
    await expect.element(badge).toHaveAccessibleName(/rest of the room is unaffected/)
    // Not "no 'Breaking up' badge" — that name can no longer appear at all, so
    // the assertion would pass whatever happened. The connected peer must have
    // NO health badge.
    expect(screen.container.querySelectorAll('.tile-health').length, 'a connected peer was badged too').toBe(1)
  })

  test('and it does not badge the peers that ARE connected', async () => {
    // A guard bought by badging everything is no guard: the whole point is that
    // one peer is broken and the others are not.
    const screen = await table(new Map([['ana', healthy]]), ['bo'])
    const badges = screen.container.querySelectorAll('[aria-label*="Could not connect"]')
    expect(badges.length, 'more than the unreachable peer was badged').toBe(1)
  })

  test('one bad peer is badged on its own tile, not announced over the table', async () => {
    const screen = await table(new Map([['ana', breakingUp], ['bo', healthy]]))
    // Visible without hovering or tapping: on a tablet there is no hover.
    // By accessible name, not visible text: the badge is an icon now, and the
    // words are what a screen reader gets (dndtable#93).
    //
    // The name used to be the constant "Breaking up" for every fault, while
    // only `title` carried the reason — so someone who cannot see the screen
    // heard the same three words for a peer breaking up, for their own
    // connection failing, and (once dndtable#298 landed) for a peer that never
    // connected. It is the reason now, which is what the comment beside it
    // always claimed.
    await expect.element(screen.getByLabelText(/coming through badly|breaking up/i)).toBeVisible()
    // "It is them" belongs on their tile; the table-wide line is for faults
    // that are not about one person.
    await expect.element(screen.getByText(/not yours/i)).not.toBeInTheDocument()

    // And it stays a badge rather than a banner. The owner's report on dndtable#93 was
    // that the warning was "large and covering elements hindering use on a
    // small screen" — CLAUDE.md's first-class phone viewport, broken in his
    // hands. A text pill spanned about half the tile; the icon is 20px on a
    // 240px tile. The bound is generous on purpose: it is there to catch a
    // return to words, not to pin a pixel.
    const badge = screen.getByLabelText(/coming through badly|breaking up/i).element() as HTMLElement
    const tile = (badge.closest('.video-tile') ?? badge.parentElement!) as HTMLElement
    const share = badge.getBoundingClientRect().width / tile.getBoundingClientRect().width
    expect(share).toBeLessThan(0.25)

    // And it does not sit on the drag handle. `.tile-grip` owns the top-left
    // corner; the badge started there too, and `pointer-events: none` hid the
    // problem from every functional test because dragging still worked. What a
    // person loses is being able to see the handle — which is what he meant by
    // "covering elements hindering use on a small screen".
    // Every control on the tile, not just the one that was broken: the grip
    // owns the top-left and the resize handle the bottom-right, and a badge has
    // to stay out of both. Naming only `.tile-grip` here would pass the day
    // somebody moves the badge into the other occupied corner.
    const b = badge.getBoundingClientRect()
    const controls = [...(badge.parentElement as HTMLElement).querySelectorAll('.tile-grip, .tile-resize')]
    expect(controls.length).toBeGreaterThan(0)
    for (const control of controls) {
      const c = control.getBoundingClientRect()
      const overlaps = b.left < c.right && b.right > c.left && b.top < c.bottom && b.bottom > c.top
      expect({ control: control.className, overlaps }).toEqual({ control: control.className, overlaps: false })
    }
  })

  test('everyone bad at once says it is your connection, in one line', async () => {
    const screen = await table(new Map([['ana', breakingUp], ['bo', breakingUp]]))
    await expect.element(screen.getByText(/your connection, not theirs/i)).toBeVisible()
  })

  test('your own upload being cut back is said plainly, whoever else looks fine', async () => {
    const limited: VideoHealth = { ...healthy, limitation: 'bandwidth' }
    const screen = await table(new Map([['ana', limited], ['bo', healthy]]))
    await expect.element(screen.getByText(/others see you at reduced quality/i)).toBeVisible()
  })
})
