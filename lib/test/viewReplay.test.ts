import { afterEach, describe, expect, test, vi } from 'vitest'
import { FakePc, startedSession } from './fakeSession.js'

/**
 * dndtable#164: a receiver's view report that the sender cannot use the moment it
 * lands must not be lost.
 *
 * The receiver sends one report per feed (on mount, then only on resize), and
 * `reportViewSize` suppresses a re-send of the same width — so "the next view
 * report re-applies" was never true. Driven here without a browser: the sender
 * has no encodings when the report arrives, exactly as it would mid-negotiation.
 */

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a view report that arrives before the sender can use it', () => {
  test('is applied once the sender has encodings, without a second report', async () => {
    vi.useFakeTimers()
    const { session, deliver } = startedSession()
    await session.enableCamera('cam-1')
    const feedId = session.getSnapshot().localFeeds[0]?.feedId
    expect(feedId).toBeTruthy()

    const pc = FakePc.made[0]
    expect(pc).toBeTruthy()
    const sender = pc.senders.find((s) => (s.track as { kind?: string })?.kind === 'video')
    expect(sender).toBeTruthy()
    // Mid-negotiation: the transceiver exists but has no encodings to retune.
    sender!.params = {}
    // Adding the camera to the peer sets degradationPreference through the same
    // stub; only what happens from here is this test's subject.
    sender!.applied.length = 0

    deliver({ kind: 'view', feedId, width: 240 })
    await vi.advanceTimersByTimeAsync(0)
    expect(sender!.applied).toHaveLength(0) // nothing to apply to, yet

    // Negotiation settles. The receiver sends nothing further — its tile has
    // not changed size, and reportViewSize would suppress a repeat anyway.
    sender!.params = { encodings: [{}] }
    await vi.advanceTimersByTimeAsync(2_000)

    expect(sender!.applied).toHaveLength(1)
    expect(sender!.params.encodings![0].scaleResolutionDownBy).toBeCloseTo(1280 / 240, 5)
    session.stop()
  })
})
