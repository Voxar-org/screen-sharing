/**
 * Latency measurement logic, kept free of WebRTC/DOM objects so it can be
 * unit-tested. Two tools:
 *
 * 1. deriveLatency — turns two getStats() snapshots into windowed averages:
 *    network RTT, jitter-buffer delay (our tunable buffering) and playout
 *    delay (OS/output-device buffering, e.g. Bluetooth headphones).
 *
 * 2. Ping initiator/responder — an active probe. The initiator asks the far
 *    peer to arm, injects a tone into its outgoing track, the responder
 *    echoes a tone when it hears it, and the initiator reports half the
 *    round trip: the real encode→network→buffer→decode path.
 */

export interface LatencyStats {
  networkRttMs: number | null
  jitterBufferMs: number | null
  playoutMs: number | null
}

type StatEntry = Record<string, unknown>

function find(entries: StatEntry[], pred: (e: StatEntry) => boolean): StatEntry | undefined {
  return entries.find(pred)
}

function num(entry: StatEntry | undefined, key: string): number | null {
  const v = entry?.[key]
  return typeof v === 'number' ? v : null
}

/** Average of a sample-weighted delay accumulator over the snapshot window. */
function windowedDelayMs(
  prev: StatEntry | undefined,
  curr: StatEntry | undefined,
  delayKey: string,
  countKey: string,
): number | null {
  const delayDelta = (num(curr, delayKey) ?? NaN) - (num(prev, delayKey) ?? NaN)
  const countDelta = (num(curr, countKey) ?? NaN) - (num(prev, countKey) ?? NaN)
  if (!Number.isFinite(delayDelta) || !Number.isFinite(countDelta) || countDelta <= 0) return null
  return (delayDelta / countDelta) * 1000
}

export function deriveLatency(prev: StatEntry[], curr: StatEntry[]): LatencyStats {
  const inbound = (e: StatEntry) => e.type === 'inbound-rtp' && e.kind === 'audio'
  const playout = (e: StatEntry) => e.type === 'media-playout' && e.kind === 'audio'
  const pair = (e: StatEntry) =>
    e.type === 'candidate-pair' && e.state === 'succeeded' && e.nominated === true

  const rttSec = num(find(curr, pair), 'currentRoundTripTime')
  return {
    networkRttMs: rttSec === null ? null : rttSec * 1000,
    jitterBufferMs: windowedDelayMs(
      find(prev, inbound),
      find(curr, inbound),
      'jitterBufferDelay',
      'jitterBufferEmittedCount',
    ),
    playoutMs: windowedDelayMs(
      find(prev, playout),
      find(curr, playout),
      'totalPlayoutDelay',
      'totalSamplesCount',
    ),
  }
}

export type LagControl = { kind: 'lag-ping' } | { kind: 'lag-armed' }

export interface PingHost {
  now: () => number
  sendControl: (control: LagControl) => void
  emitTone: () => void
  timeoutMs?: number
}

const DEFAULT_TIMEOUT_MS = 4000

export interface PingInitiator {
  start: () => void
  handleControl: (control: LagControl) => void
  toneDetected: () => void
  poll: () => void
}

export function createPingInitiator(
  host: PingHost & { onResult: (oneWayMs: number | null) => void },
): PingInitiator {
  const timeoutMs = host.timeoutMs ?? DEFAULT_TIMEOUT_MS
  let phase: 'idle' | 'waiting-armed' | 'waiting-tone' = 'idle'
  let startedAt = 0
  let toneSentAt = 0

  const finish = (result: number | null) => {
    phase = 'idle'
    host.onResult(result)
  }

  return {
    start() {
      phase = 'waiting-armed'
      startedAt = host.now()
      host.sendControl({ kind: 'lag-ping' })
    },
    handleControl(control) {
      if (control.kind !== 'lag-armed' || phase !== 'waiting-armed') return
      phase = 'waiting-tone'
      toneSentAt = host.now()
      host.emitTone()
    },
    toneDetected() {
      if (phase !== 'waiting-tone') return
      finish((host.now() - toneSentAt) / 2)
    },
    poll() {
      if (phase !== 'idle' && host.now() - startedAt > timeoutMs) finish(null)
    },
  }
}

export interface LoopbackProbe {
  start: () => void
  /** Optional re-stamp when the tone actually starts rendering (e.g. the
      audio element's 'playing' event), excluding element startup time. */
  toneEmitted: () => void
  toneDetected: () => void
  poll: () => void
}

/**
 * Synthesize a 16-bit mono PCM WAV of a sine tone, with 5ms linear fades to
 * avoid clicks. Played via a plain <audio> element this works identically in
 * every browser — unlike WebAudio-generated streams, which Safari renders
 * glitchy (bugs.webkit.org/221334).
 */
export function makeToneWav(freqHz: number, durationMs: number, sampleRate: number): Uint8Array {
  const samples = Math.round((sampleRate * durationMs) / 1000)
  const buf = new ArrayBuffer(44 + samples * 2)
  const view = new DataView(buf)
  const ascii = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i))
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + samples * 2, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true) // fmt chunk size
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  ascii(36, 'data')
  view.setUint32(40, samples * 2, true)

  const fadeSamples = Math.round(sampleRate * 0.005)
  const amplitude = 0.8 * 32767
  for (let i = 0; i < samples; i++) {
    const fade = Math.min(1, i / fadeSamples, (samples - 1 - i) / fadeSamples)
    const value = Math.round(amplitude * fade * Math.sin((2 * Math.PI * freqHz * i) / sampleRate))
    view.setInt16(44 + i * 2, value, true)
  }
  return new Uint8Array(buf)
}

/**
 * Local speaker→microphone round trip: emit a tone through the playback path
 * and time until the mic hears it. Covers exactly the segments the peer ping
 * excludes — output buffering and the capture stack.
 */
export function createLoopbackProbe(
  host: Omit<PingHost, 'sendControl'> & { onResult: (roundTripMs: number | null) => void },
): LoopbackProbe {
  const timeoutMs = host.timeoutMs ?? DEFAULT_TIMEOUT_MS
  let startedAt: number | null = null

  const finish = (result: number | null) => {
    startedAt = null
    host.onResult(result)
  }

  return {
    start() {
      startedAt = host.now()
      host.emitTone()
    },
    toneEmitted() {
      if (startedAt !== null) startedAt = host.now()
    },
    toneDetected() {
      if (startedAt === null) return
      finish(host.now() - startedAt)
    },
    poll() {
      if (startedAt !== null && host.now() - startedAt > timeoutMs) finish(null)
    },
  }
}

export interface PingResponder {
  handleControl: (control: LagControl) => void
  toneDetected: () => void
  poll: () => void
  isArmed: () => boolean
}

export function createPingResponder(host: PingHost): PingResponder {
  const timeoutMs = host.timeoutMs ?? DEFAULT_TIMEOUT_MS
  let armedAt: number | null = null

  return {
    handleControl(control) {
      if (control.kind !== 'lag-ping') return
      armedAt = host.now()
      host.sendControl({ kind: 'lag-armed' })
    },
    toneDetected() {
      if (armedAt === null) return
      armedAt = null
      host.emitTone()
    },
    poll() {
      if (armedAt !== null && host.now() - armedAt > timeoutMs) armedAt = null
    },
    isArmed: () => armedAt !== null,
  }
}
