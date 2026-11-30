import { describe, expect, test } from 'vitest'
import {
  POOR_SUSTAIN_MS,
  classifyVideo,
  deriveVideoHealth,
  sustainedPoor,
  type VideoHealth,
} from '../src/videoHealth.js'

/** getStats() reports, as the shapes this code actually reads. A window is two
 * snapshots a second apart, which is the cadence mediaSession already polls at. */
function inbound(over: Record<string, unknown> = {}) {
  return {
    type: 'inbound-rtp',
    kind: 'video',
    framesPerSecond: 25,
    frameWidth: 640,
    frameHeight: 360,
    packetsReceived: 1000,
    packetsLost: 0,
    totalFreezesDuration: 0,
    ...over,
  }
}

function inboundAudio(over: Record<string, unknown> = {}) {
  return { type: 'inbound-rtp', kind: 'audio', packetsReceived: 500, packetsLost: 0, ...over }
}

function outbound(over: Record<string, unknown> = {}) {
  return { type: 'outbound-rtp', kind: 'video', qualityLimitationReason: 'none', ...over }
}

function remoteInbound(over: Record<string, unknown> = {}) {
  return { type: 'remote-inbound-rtp', kind: 'video', fractionLost: 0, roundTripTime: 0.03, ...over }
}

const healthy: VideoHealth = {
  down: { fps: 25, width: 640, height: 360, lossPct: 0, freezeMs: 0, audioLossPct: 0 },
  up: { lossPct: 0, rttMs: 30 },
  limitation: 'none',
}
const poor = (over: Partial<VideoHealth['down']> = {}): VideoHealth => ({
  ...healthy,
  down: { ...healthy.down, fps: 4, ...over },
})

describe('reading one peer out of two stats snapshots', () => {
  test('reports what is actually arriving', () => {
    const health = deriveVideoHealth(
      [inbound({ packetsReceived: 1000, packetsLost: 0 }), inboundAudio()],
      [inbound({ packetsReceived: 1050, packetsLost: 0, framesPerSecond: 24 }), inboundAudio({ packetsReceived: 550 })],
    )
    expect(health.down.fps).toBe(24)
    expect(health.down.width).toBe(640)
    expect(health.down.height).toBe(360)
    expect(health.down.lossPct).toBe(0)
  })

  test('loss is measured over the window, not since the call began', () => {
    // 5 lost of 55 arriving in this second, after a clean first minute: a
    // cumulative ratio would call this fine.
    const health = deriveVideoHealth(
      [inbound({ packetsReceived: 10_000, packetsLost: 0 })],
      [inbound({ packetsReceived: 10_050, packetsLost: 5 })],
    )
    expect(health.down.lossPct).toBeCloseTo((5 / 55) * 100, 1)
  })

  test('freezing is time frozen during the window', () => {
    const health = deriveVideoHealth(
      [inbound({ totalFreezesDuration: 2 })],
      [inbound({ totalFreezesDuration: 2.75 })],
    )
    expect(health.down.freezeMs).toBe(750)
  })

  test('audio on the same connection is read too, because it is the tie-breaker', () => {
    const health = deriveVideoHealth(
      [inbound(), inboundAudio({ packetsReceived: 500, packetsLost: 0 })],
      [inbound(), inboundAudio({ packetsReceived: 550, packetsLost: 10 })],
    )
    expect(health.down.audioLossPct).toBeCloseTo((10 / 60) * 100, 1)
  })

  test('what the far end says about our own stream comes back too', () => {
    const health = deriveVideoHealth(
      [outbound(), remoteInbound()],
      [outbound({ qualityLimitationReason: 'bandwidth' }), remoteInbound({ fractionLost: 0.08, roundTripTime: 0.2 })],
    )
    expect(health.limitation).toBe('bandwidth')
    expect(health.up.lossPct).toBeCloseTo(8, 1)
    expect(health.up.rttMs).toBe(200)
  })

  test('missing stats read as unknown rather than as zero', () => {
    const health = deriveVideoHealth([], [])
    expect(health.down.fps).toBeNull()
    expect(health.down.lossPct).toBeNull()
    expect(health.up.lossPct).toBeNull()
    // A peer with the camera off is not a peer with a broken connection.
    expect(classifyVideo(new Map([['a', health]]), () => 'Ana').fault).toBe('ok')
  })
})

describe('telling whose connection it is', () => {
  const names = (id: string) => ({ a: 'Ana', b: 'Bo', c: 'Cy' })[id] ?? id

  test('says nothing at all when everything is fine', () => {
    const verdict = classifyVideo(new Map([['a', healthy], ['b', healthy]]), names)
    expect(verdict.fault).toBe('ok')
    expect(verdict.message).toBe('')
  })

  test('one bad tile among good ones is theirs, and says so by name', () => {
    const verdict = classifyVideo(new Map([['a', poor()], ['b', healthy], ['c', healthy]]), names)
    expect(verdict.fault).toBe('their-connection')
    expect(verdict.peers).toEqual(['a'])
    expect(verdict.message).toContain('Ana')
    // The half a player actually needs: it is not their own connection.
    expect(verdict.message.toLowerCase()).toContain('not yours')
  })

  test('everyone looking bad at once is yours', () => {
    const verdict = classifyVideo(new Map([['a', poor()], ['b', poor()], ['c', poor()]]), names)
    expect(verdict.fault).toBe('your-connection')
    expect(verdict.message.toLowerCase()).toContain('your connection')
  })

  test('your own upload being cut back outranks anything you receive', () => {
    const limited: VideoHealth = { ...healthy, limitation: 'bandwidth' }
    const verdict = classifyVideo(new Map([['a', { ...limited, down: poor().down }], ['b', limited]]), names)
    // Everyone else sees *you* badly — that is the thing to tell the player
    // first, because it is the one they can act on.
    expect(verdict.fault).toBe('your-upload')
    expect(verdict.message.toLowerCase()).toContain('others see you')
  })

  test('a CPU limit says CPU, because the remedy is different', () => {
    const verdict = classifyVideo(new Map([['a', { ...healthy, limitation: 'cpu' }]]), names)
    expect(verdict.fault).toBe('your-upload')
    expect(verdict.message.toLowerCase()).toContain('this device')
  })

  test('with one other person and clean audio, the video is theirs', () => {
    // An encoder under bandwidth pressure sheds video and protects audio, so
    // clean audio on the same connection points away from the shared path.
    const verdict = classifyVideo(new Map([['a', poor({ audioLossPct: 0 })]]), names)
    expect(verdict.fault).toBe('their-connection')
    expect(verdict.message).toContain('Ana')
  })

  test('with one other person and audio suffering too, it refuses to guess', () => {
    const verdict = classifyVideo(new Map([['a', poor({ audioLossPct: 9 })]]), names)
    expect(verdict.fault).toBe('unknown')
    // Saying "it's them" here would be a coin flip the player would act on.
    expect(verdict.message.toLowerCase()).toContain('cannot tell')
    expect(verdict.message).toContain('Ana')
  })

  test('a peer sending nothing yet is not a verdict', () => {
    const silent: VideoHealth = {
      down: { fps: null, width: null, height: null, lossPct: null, freezeMs: null, audioLossPct: null },
      up: { lossPct: null, rttMs: null },
      limitation: null,
    }
    expect(classifyVideo(new Map([['a', silent], ['b', healthy]]), names).fault).toBe('ok')
  })
})

describe('a warning waits until the trouble lasts (owner, dndtable#93)', () => {
  // "The warning does not need to appear immediately, delay by like 3 seconds.
  // all instances were very temporary." — the complaint is false positives, not
  // thresholds: a badge that fires on one bad second teaches players to ignore
  // it, which is the failure dndtable#93 was opened to avoid.
  const now = (ms: number) => ms

  test('a peer poor for less than the settle time is not reported', () => {
    const since = new Map<string, number>()
    expect([...sustainedPoor(since, new Set(['a']), now(0))]).toEqual([])
    expect([...sustainedPoor(since, new Set(['a']), now(2999))]).toEqual([])
  })

  test('a peer poor for the settle time is reported', () => {
    const since = new Map<string, number>()
    sustainedPoor(since, new Set(['a']), now(0))
    expect([...sustainedPoor(since, new Set(['a']), now(POOR_SUSTAIN_MS))]).toEqual(['a'])
  })

  test('recovering resets the clock, so a flapping peer never qualifies', () => {
    const since = new Map<string, number>()
    sustainedPoor(since, new Set(['a']), now(0))
    sustainedPoor(since, new Set(), now(2000)) // one good sample
    sustainedPoor(since, new Set(['a']), now(2500)) // bad again — clock restarts
    expect([...sustainedPoor(since, new Set(['a']), now(4000))]).toEqual([])
    expect([...sustainedPoor(since, new Set(['a']), now(5500))]).toEqual(['a'])
  })

  test('peers are tracked apart, so one settling does not carry another', () => {
    const since = new Map<string, number>()
    sustainedPoor(since, new Set(['a']), now(0))
    sustainedPoor(since, new Set(['a', 'b']), now(2000))
    expect([...sustainedPoor(since, new Set(['a', 'b']), now(3000))]).toEqual(['a'])
  })

  test('a peer that recovers is forgotten rather than accumulating', () => {
    const since = new Map<string, number>()
    sustainedPoor(since, new Set(['a']), now(0))
    sustainedPoor(since, new Set(), now(1000))
    expect(since.size).toBe(0)
  })
})

describe('the settle can be switched off', () => {
  // The placement tests in the browser pass `settleMs={0}` so they can assert
  // where a badge goes without waiting three seconds for it. That only works if
  // zero means "now" — and it did not: the first sighting started the clock and
  // returned nothing, so zero behaved as "one sample late" and the browser test
  // caught what these had not.
  test('a settle of zero reports on the first bad sample', () => {
    const since = new Map<string, number>()
    expect([...sustainedPoor(since, new Set(['a']), 0, 0)]).toEqual(['a'])
  })
})
