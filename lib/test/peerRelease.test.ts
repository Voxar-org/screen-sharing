import { afterEach, describe, expect, test, vi } from 'vitest'
import { MAX_REPLACEMENTS } from '../src/peerMesh.js'
import { FakePc, startedSession } from './fakeSession.js'

// What a session keeps per peer, and that it lets go of it: a peer who leaves,
// or whose connection is rebuilt, must not leave behind state that describes
// the connection that is gone.

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Bob's connections never get anywhere, until the watchdog gives up on him. */
async function givenUpOnBob() {
  vi.useFakeTimers()
  const started = startedSession()
  for (const pc of FakePc.made) pc.connectionState = 'connecting'
  FakePc.startState = 'connecting'
  // Six stuck ticks a replacement (three to an ICE restart, three more to a
  // replacement), and one more round of six to give up.
  await vi.advanceTimersByTimeAsync((MAX_REPLACEMENTS + 1) * 6 * 1000)
  expect(started.session.getSnapshot().unreachable.has('bob')).toBe(true)
  return started
}

describe('unreachable', () => {
  test('a peer given up on stops being unreachable when it leaves', async () => {
    const { session, deliver } = await givenUpOnBob()
    deliver({ kind: 'bye' })
    await vi.advanceTimersByTimeAsync(0)
    expect(session.getSnapshot().unreachable.has('bob')).toBe(false)
    session.stop()
  })

  test('…or when its connection comes through after all', async () => {
    const { session } = await givenUpOnBob()
    FakePc.made.at(-1)!.connectionState = 'connected'
    await vi.advanceTimersByTimeAsync(1000)
    expect(session.getSnapshot().unreachable.has('bob')).toBe(false)
    session.stop()
  })
})

describe('a rebuilt or departed connection', () => {
  test('hears our view size again: the sender forgot it with the old connection', async () => {
    vi.useFakeTimers()
    const { session, sent, deliver } = startedSession()
    const views = () => sent.filter((m) => m.t === 'rtc' && m.data.kind === 'view')
    session.reportViewSize('bob', 'feed-1', 320)
    expect(views()).toHaveLength(1)
    // Bob's session restarted: the connection is rebuilt from scratch.
    deliver({ kind: 'hello' })
    await vi.advanceTimersByTimeAsync(0)
    session.reportViewSize('bob', 'feed-1', 320)
    expect(views()).toHaveLength(2)
    session.stop()
  })

  test('ends a lag measurement that was running over it', async () => {
    vi.useFakeTimers()
    const { session, deliver } = startedSession()
    session.measureLag('bob')
    expect(session.getSnapshot().measuring).toBe('bob')
    deliver({ kind: 'bye' })
    await vi.advanceTimersByTimeAsync(0)
    expect(session.getSnapshot().measuring).toBeNull()
    session.stop()
  })

  test('leaves no readings behind for a peer who left', async () => {
    vi.useFakeTimers()
    const { session, deliver } = startedSession()
    await vi.advanceTimersByTimeAsync(3000)
    expect(session.getSnapshot().latency.has('bob')).toBe(true)
    expect(session.getSnapshot().video.has('bob')).toBe(true)
    deliver({ kind: 'bye' })
    await vi.advanceTimersByTimeAsync(0)
    expect(session.getSnapshot().latency.has('bob')).toBe(false)
    expect(session.getSnapshot().video.has('bob')).toBe(false)
    session.stop()
  })
})
