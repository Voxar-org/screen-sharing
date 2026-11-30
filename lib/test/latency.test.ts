import { describe, expect, test } from 'vitest'
import {
  createLoopbackProbe,
  createPingInitiator,
  createPingResponder,
  deriveLatency,
  makeToneWav,
  type LagControl,
} from '../src/latency.js'

// Counter semantics per the WebRTC stats spec: jitterBufferDelay and
// totalPlayoutDelay are sample-weighted accumulators, so a window's average
// delay is Δdelay / Δcount (seconds).
function statsAt(seconds: number, jitterMs: number, playoutMs: number, rttSec: number) {
  const samples = 48000 * seconds
  return [
    {
      type: 'inbound-rtp',
      kind: 'audio',
      jitterBufferDelay: (jitterMs / 1000) * samples,
      jitterBufferEmittedCount: samples,
    },
    {
      type: 'media-playout',
      kind: 'audio',
      totalPlayoutDelay: (playoutMs / 1000) * samples,
      totalSamplesCount: samples,
    },
    {
      type: 'candidate-pair',
      state: 'succeeded',
      nominated: true,
      currentRoundTripTime: rttSec,
    },
  ]
}

describe('deriveLatency', () => {
  test('computes windowed averages from counter deltas', () => {
    // Cumulative average jitter delay rises 40→48ms across a 10s→11s window,
    // so the last second alone averaged 48*11 - 40*10 = 128ms. Playout
    // rises 100→120ms → 120*11 - 100*10 = 320ms for the window.
    const prev = statsAt(10, 40, 100, 0.002)
    const curr = statsAt(11, 48, 120, 0.004)
    const result = deriveLatency(prev, curr)
    expect(result.networkRttMs).toBe(4)
    expect(result.jitterBufferMs).toBeCloseTo(128, 0)
    expect(result.playoutMs).toBeCloseTo(320, 0)
  })

  test('returns nulls when counters have not advanced or entries are missing', () => {
    const same = statsAt(10, 40, 100, 0.002)
    const stalled = deriveLatency(same, same)
    expect(stalled.jitterBufferMs).toBeNull()
    expect(stalled.playoutMs).toBeNull()

    // Browsers without media-playout stats (e.g. Safari) → playout unknown.
    const noPlayout = statsAt(1, 40, 100, 0.002).filter((e) => e.type !== 'media-playout')
    const later = statsAt(2, 40, 100, 0.002).filter((e) => e.type !== 'media-playout')
    const result = deriveLatency(noPlayout, later)
    expect(result.playoutMs).toBeNull()
    expect(result.jitterBufferMs).not.toBeNull()
  })

  test('ignores candidate pairs that are not the nominated succeeded pair', () => {
    const prev = statsAt(1, 40, 100, 0.002)
    const curr = [
      ...statsAt(2, 40, 100, 0.004),
      { type: 'candidate-pair', state: 'failed', nominated: false, currentRoundTripTime: 9 },
    ]
    expect(deriveLatency(prev, curr).networkRttMs).toBe(4)
  })
})

function makeHost(startAt = 0) {
  let t = startAt
  const controls: LagControl[] = []
  const tones: number[] = []
  const results: Array<number | null> = []
  return {
    tick: (ms: number) => (t += ms),
    controls,
    tones,
    results,
    host: {
      now: () => t,
      sendControl: (control: LagControl) => controls.push(control),
      emitTone: () => tones.push(t),
    },
    onResult: (ms: number | null) => results.push(ms),
  }
}

describe('ping initiator', () => {
  test('measures one-way latency as half the tone round trip', () => {
    const h = makeHost(1000)
    const s = createPingInitiator({ ...h.host, onResult: h.onResult })
    s.start()
    expect(h.controls).toEqual([{ kind: 'lag-ping' }])

    h.tick(10)
    s.handleControl({ kind: 'lag-armed' }) // responder ready → emit our tone now
    expect(h.tones).toEqual([1010])

    h.tick(300)
    s.toneDetected() // responder's reply tone heard 300ms after ours
    expect(h.results).toEqual([150])
  })

  test('reports null when the reply tone never arrives', () => {
    const h = makeHost()
    const s = createPingInitiator({ ...h.host, onResult: h.onResult, timeoutMs: 4000 })
    s.start()
    s.handleControl({ kind: 'lag-armed' })
    h.tick(4001)
    s.poll()
    expect(h.results).toEqual([null])
  })

  test('ignores tone detections before the measurement starts', () => {
    const h = makeHost()
    const s = createPingInitiator({ ...h.host, onResult: h.onResult })
    s.toneDetected()
    s.start()
    s.toneDetected() // still waiting for lag-armed — speech noise, not a reply
    expect(h.results).toEqual([])
  })

  test('only reports the first detection', () => {
    const h = makeHost()
    const s = createPingInitiator({ ...h.host, onResult: h.onResult })
    s.start()
    s.handleControl({ kind: 'lag-armed' })
    h.tick(100)
    s.toneDetected()
    h.tick(50)
    s.toneDetected()
    expect(h.results).toEqual([50])
  })
})

describe('loopback probe', () => {
  test('reports the full speaker-to-mic round trip, unhalved', () => {
    const h = makeHost(500)
    const p = createLoopbackProbe({ ...h.host, onResult: h.onResult })
    p.start()
    expect(h.tones).toEqual([500])
    h.tick(230)
    p.toneDetected()
    expect(h.results).toEqual([230])
  })

  test('reports null on timeout (e.g. echo cancellation ate the beep)', () => {
    const h = makeHost()
    const p = createLoopbackProbe({ ...h.host, onResult: h.onResult, timeoutMs: 3000 })
    p.start()
    h.tick(3001)
    p.poll()
    expect(h.results).toEqual([null])
    p.toneDetected() // late detection after timeout must not double-report
    expect(h.results).toEqual([null])
  })

  test('ignores detections when not running and reports only once', () => {
    const h = makeHost()
    const p = createLoopbackProbe({ ...h.host, onResult: h.onResult })
    p.toneDetected()
    expect(h.results).toEqual([])
    p.start()
    h.tick(100)
    p.toneDetected()
    h.tick(50)
    p.toneDetected()
    expect(h.results).toEqual([100])
  })
})

describe('makeToneWav', () => {
  test('produces a valid 16-bit mono PCM RIFF/WAVE of the right length', () => {
    const sampleRate = 44100
    const wav = makeToneWav(6000, 150, sampleRate)
    const samples = Math.round((sampleRate * 150) / 1000)
    expect(wav.byteLength).toBe(44 + samples * 2)
    const ascii = (off: number, len: number) =>
      String.fromCharCode(...wav.subarray(off, off + len))
    expect(ascii(0, 4)).toBe('RIFF')
    expect(ascii(8, 4)).toBe('WAVE')
    expect(ascii(36, 4)).toBe('data')
    const view = new DataView(wav.buffer)
    expect(view.getUint32(24, true)).toBe(sampleRate) // sample rate field
    expect(view.getUint16(22, true)).toBe(1) // mono
    expect(view.getUint32(40, true)).toBe(samples * 2) // data chunk size
  })

  test('contains an audible tone that fades in and out without clipping', () => {
    const wav = makeToneWav(6000, 150, 44100)
    const view = new DataView(wav.buffer)
    const sample = (i: number) => view.getInt16(44 + i * 2, true)
    expect(Math.abs(sample(0))).toBeLessThan(1000) // fade-in starts near silence
    let peak = 0
    const count = (wav.byteLength - 44) / 2
    for (let i = 0; i < count; i++) peak = Math.max(peak, Math.abs(sample(i)))
    expect(peak).toBeGreaterThan(15000)
    expect(peak).toBeLessThanOrEqual(32767)
    expect(Math.abs(sample(count - 1))).toBeLessThan(1000) // fade-out ends near silence
  })
})

describe('loopback probe with async tone start', () => {
  test('toneEmitted re-stamps the start so element startup is excluded', () => {
    const h = makeHost(1000)
    const p = createLoopbackProbe({ ...h.host, onResult: h.onResult })
    p.start() // play() requested
    h.tick(80) // element takes 80ms to actually start rendering
    p.toneEmitted()
    h.tick(200)
    p.toneDetected()
    expect(h.results).toEqual([200])
  })
})

describe('ping responder', () => {
  test('acks the ping, then echoes the first tone it hears while armed', () => {
    const h = makeHost()
    const r = createPingResponder(h.host)
    expect(r.isArmed()).toBe(false)

    r.handleControl({ kind: 'lag-ping' })
    expect(h.controls).toEqual([{ kind: 'lag-armed' }])
    expect(r.isArmed()).toBe(true)

    h.tick(150)
    r.toneDetected()
    expect(h.tones).toEqual([150])
    expect(r.isArmed()).toBe(false)

    r.toneDetected() // second detection after disarm does nothing
    expect(h.tones).toEqual([150])
  })

  test('disarms after a timeout if no tone arrives', () => {
    const h = makeHost()
    const r = createPingResponder({ ...h.host, timeoutMs: 5000 })
    r.handleControl({ kind: 'lag-ping' })
    h.tick(5001)
    r.poll()
    expect(r.isArmed()).toBe(false)
    r.toneDetected()
    expect(h.tones).toEqual([])
  })

  test('does not echo tones when it was never pinged', () => {
    const h = makeHost()
    const r = createPingResponder(h.host)
    r.toneDetected()
    expect(h.tones).toEqual([])
  })
})
