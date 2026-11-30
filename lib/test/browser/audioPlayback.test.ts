import { afterEach, describe, expect, test } from 'vitest'
import { AudioPlayback } from '../../src/audioPlayback.js'

// Remote voices play through <audio> elements, never WebAudio: media elements
// compensate for clock drift between the stream and the output device, and a
// MediaStreamAudioSourceNode does not — its latency grows without bound
// (docs/media-lessons.md). This is the one piece of DOM the lib owns, so a host
// page gets that right without knowing why.

const playbacks: AudioPlayback[] = []
afterEach(() => {
  for (const playback of playbacks.splice(0)) playback.stop()
})

function make() {
  const host = document.createElement('div')
  document.body.append(host)
  const playback = new AudioPlayback(host)
  playbacks.push(playback)
  return { host, playback }
}

function stream(): MediaStream {
  // A real stream with a real audio track, from WebAudio — a source only, never
  // the playback path under test.
  const ctx = new AudioContext()
  return ctx.createMediaStreamDestination().stream
}

describe('AudioPlayback', () => {
  test('one autoplaying <audio> per remote stream', () => {
    const { host, playback } = make()
    const a = stream()
    const b = stream()
    playback.sync(new Map([['ann', a], ['bob', b]]), '')
    const elements = [...host.querySelectorAll('audio')]
    expect(elements).toHaveLength(2)
    expect(elements.map((el) => el.srcObject)).toEqual([a, b])
    expect(elements.every((el) => el.autoplay)).toBe(true)
  })

  test('a peer that leaves takes its element along; one that stays keeps it', () => {
    const { host, playback } = make()
    const a = stream()
    playback.sync(new Map([['ann', a], ['bob', stream()]]), '')
    const kept = host.querySelector('audio')
    playback.sync(new Map([['ann', a]]), '')
    expect(host.querySelectorAll('audio')).toHaveLength(1)
    // The same element, not a replacement: re-creating it restarts playback.
    expect(host.querySelector('audio')).toBe(kept)
  })

  test('a new stream for the same peer replaces the source in place', () => {
    const { host, playback } = make()
    playback.sync(new Map([['ann', stream()]]), '')
    const next = stream()
    playback.sync(new Map([['ann', next]]), '')
    expect(host.querySelector('audio')?.srcObject).toBe(next)
  })

  test('the chosen output device is applied where the browser can (Chromium)', async () => {
    const { host, playback } = make()
    playback.sync(new Map([['ann', stream()]]), 'default')
    const el = host.querySelector('audio') as HTMLAudioElement & { sinkId?: string }
    await expect.poll(() => el.sinkId).toBe('default')
  })

  test('stop removes everything it made', () => {
    const { host, playback } = make()
    playback.sync(new Map([['ann', stream()]]), '')
    playback.stop()
    expect(host.querySelectorAll('audio')).toHaveLength(0)
  })
})
