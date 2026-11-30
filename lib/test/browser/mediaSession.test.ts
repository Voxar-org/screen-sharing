import { afterEach, expect, test } from 'vitest'
import type { ClientMessage } from '@screen-sharing/protocol'
import { MediaSession } from '../../src/mediaSession.js'
import { MediaSettings } from '../../src/mediaSettings.js'

// MediaSession in a real Chromium with the fake microphone: the parts that
// depend on when capture actually finishes, which no stub can time honestly.

const sessions: MediaSession[] = []
afterEach(() => {
  for (const session of sessions.splice(0)) session.stop()
})

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}

test('a connection made before the microphone was up still gets our voice', async () => {
  // Someone greets us while capture is still starting — the permission prompt
  // is a human, and can take seconds. The mesh makes a connection for them on
  // the spot, with no microphone to put on it. Nothing used to add the
  // microphone to it afterwards: they heard nothing from us, ever, while we
  // heard them. Found by two calls joining one room at the same moment.
  const sent: ClientMessage[] = []
  let deliver: (from: string, data: unknown) => void = () => {}
  const session = new MediaSession(
    {
      selfId: 'me',
      initialPeers: [],
      iceServers: [],
      send: (msg) => void sent.push(msg),
      onRtc: (handler) => {
        deliver = handler
        return () => {}
      },
      isDevice: () => false,
    },
    new MediaSettings(memoryStorage()),
  )
  sessions.push(session)
  session.start()
  // Before capture can have finished: the hello is handled on the signal
  // chain's microtasks, getUserMedia resolves on a later task.
  deliver('friend', { kind: 'hello' })
  await expect.poll(() => session.getSnapshot().status, { timeout: 10_000 }).toBe('on')

  const offersWithAudio = () =>
    sent.filter(
      (msg) =>
        msg.t === 'rtc' &&
        msg.to === 'friend' &&
        msg.data.kind === 'desc' &&
        /m=audio[\s\S]*a=(sendrecv|sendonly)/.test(String((msg.data.description as { sdp?: string }).sdp)),
    ).length
  await expect.poll(offersWithAudio, { timeout: 5_000 }).toBeGreaterThan(0)
})
