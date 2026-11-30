import { afterEach, describe, expect, test } from 'vitest'
import { Call } from '../../src/call.js'

// Two calls in one real Chromium, through the real signaling server, with the
// fake camera and microphone the browser project launches with. Everything
// else in the suite fakes one side; this is the check that the pieces, put
// together the way a host page puts them, actually carry media.
//
// What it cannot cover: two machines, real NATs, TURN, or WebKit.

const calls: Call[] = []
afterEach(() => {
  for (const call of calls.splice(0)) call.stop()
})

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}

function join(sub: string, room: string): Call {
  const call = new Call({
    url: `ws://${location.host}/ws`,
    room,
    token: async () => {
      const res = await fetch(`/dev-token?sub=${sub}&name=${sub}`)
      return ((await res.json()) as { token: string }).token
    },
    storage: memoryStorage(),
  })
  calls.push(call)
  call.start()
  return call
}

const room = () => `e2e-${Math.random().toString(36).slice(2, 10)}`
const live = (stream: MediaStream | undefined, kind: 'audio' | 'video') =>
  stream?.getTracks().some((t) => t.kind === kind && t.readyState === 'live') ?? false

describe('two people in a room', () => {
  test('hear each other', async () => {
    const r = room()
    const ann = join('ann', r)
    const bob = join('bob', r)
    await expect.poll(() => live(ann.getSnapshot().media.remoteStreams.get('bob'), 'audio'), { timeout: 15_000 }).toBe(true)
    await expect.poll(() => live(bob.getSnapshot().media.remoteStreams.get('ann'), 'audio'), { timeout: 15_000 }).toBe(true)
    // And it is actually playing: the call put the voice in an <audio> element.
    const playing = [...document.querySelectorAll<HTMLAudioElement>('audio')].map((el) => el.srcObject)
    expect(playing).toContain(ann.getSnapshot().media.remoteStreams.get('bob'))
  }, 40_000)

  test('see a camera once it is turned on', async () => {
    const r = room()
    const ann = join('ann', r)
    const bob = join('bob', r)
    await expect.poll(() => ann.getSnapshot().media.status, { timeout: 10_000 }).toBe('on')
    await expect.poll(() => ann.getSnapshot().media.cameras.length, { timeout: 10_000 }).toBeGreaterThan(0)
    ann.enableCamera(ann.getSnapshot().media.cameras[0].deviceId)
    await expect
      .poll(() => bob.getSnapshot().media.remoteFeeds.filter((f) => f.peerId === 'ann' && live(f.stream, 'video')).length, {
        timeout: 15_000,
      })
      .toBe(1)
    // The feed arrives with the name the sender announced for it.
    expect(bob.getSnapshot().media.remoteFeeds[0].label).toBe(ann.getSnapshot().media.localFeeds[0].label)
  }, 40_000)

  test('a deliberate leave is seen at once, and its media goes', async () => {
    const r = room()
    const ann = join('ann', r)
    const bob = join('bob', r)
    await expect.poll(() => live(ann.getSnapshot().media.remoteStreams.get('bob'), 'audio'), { timeout: 15_000 }).toBe(true)
    bob.leave()
    await expect.poll(() => ann.getSnapshot().connection.peers.map((p) => p.id), { timeout: 5_000 }).toEqual(['ann'])
    await expect.poll(() => ann.getSnapshot().media.remoteStreams.has('bob'), { timeout: 5_000 }).toBe(false)
  }, 40_000)
})
