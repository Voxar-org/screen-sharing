import { describe, expect, test } from 'vitest'
import { mediaSessionKey, reconcilePeers, shouldReconcile } from '../src/mediaLifecycle.js'

// A five-second Wi-Fi blip used to tear down every RTCPeerConnection and
// renegotiate the whole mesh, for a call whose media path never went anywhere
// (dndtable#66). These two decisions are what makes that stop: what a media session's
// identity actually is, and what has to change about the mesh when the socket
// comes back.

describe('what identifies a media session', () => {
  test('a blip is not a new session: reconnecting and back is the same key', () => {
    // The status leaves 'joined' for 'reconnecting' and returns. If that round
    // trip changes the key, the session is rebuilt and voice drops — which is
    // the whole of dndtable#66.
    const before = mediaSessionKey('joined', 'peer-1')
    expect(mediaSessionKey('reconnecting', 'peer-1')).toBe(before)
    expect(mediaSessionKey('joined', 'peer-1')).toBe(before)
    expect(before).not.toBeNull()
  })

  test('no session before the first join, and none after an error', () => {
    expect(mediaSessionKey('connecting', '')).toBeNull()
    expect(mediaSessionKey('connecting', 'peer-1')).toBeNull()
    // 'error' is terminal — the socket gave up rather than retrying, so there
    // is nothing left to keep media alive for.
    expect(mediaSessionKey('error', 'peer-1')).toBeNull()
  })

  test('a different peer is a different session', () => {
    // Signing in as someone else must not inherit the previous mesh: the
    // selfId is what every peer negotiates against.
    expect(mediaSessionKey('joined', 'peer-2')).not.toBe(mediaSessionKey('joined', 'peer-1'))
  })

  test('reconnecting keeps the session even before the first join has landed', () => {
    // Guarded because the reconnect path can report 'reconnecting' with a
    // selfId already set; that must not spawn a session the join never made.
    expect(mediaSessionKey('reconnecting', '')).toBeNull()
  })
})

describe('what the mesh owes the room after a reconnect', () => {
  test('a peer who arrived while we were away is greeted', () => {
    // The bug this half exists for, and it is on main today: their hello was
    // sent to a socket that was closed (`app.ts` drops a direct event when
    // `socket.open` is false), and our own greeting list is frozen at the
    // first init — so neither side ever calls the other and that peer has no
    // voice with us for the rest of the session.
    const { greet, drop } = reconcilePeers({
      selfId: 'me',
      inRoom: ['me', 'old-friend', 'arrived-during-the-blip'],
      inMesh: ['old-friend'],
    })
    expect(greet).toEqual(['arrived-during-the-blip'])
    expect(drop).toEqual([])
  })

  test('a peer still there is left strictly alone', () => {
    // Not "re-greeted to be safe": a hello makes the far side drop its
    // connection to us and reconnect, which is the voice interruption this
    // issue is about, performed deliberately.
    const { greet, drop } = reconcilePeers({
      selfId: 'me',
      inRoom: ['me', 'still-here'],
      inMesh: ['still-here'],
    })
    expect(greet).toEqual([])
    expect(drop).toEqual([])
  })

  test('a peer who left while we were away is dropped', () => {
    const { greet, drop } = reconcilePeers({
      selfId: 'me',
      inRoom: ['me', 'still-here'],
      inMesh: ['still-here', 'gone'],
    })
    expect(greet).toEqual([])
    expect(drop).toEqual(['gone'])
  })

  test('we are never a peer of ourselves', () => {
    const { greet } = reconcilePeers({ selfId: 'me', inRoom: ['me'], inMesh: [] })
    expect(greet).toEqual([])
  })

  test('an empty roster drops nothing — that is a reconnect mid-flight, not an empty room', () => {
    // The roster arrives with the init packet. Acting on a momentarily empty
    // one would tear down every connection at exactly the wrong moment.
    const { greet, drop } = reconcilePeers({ selfId: 'me', inRoom: [], inMesh: ['friend'] })
    expect(greet).toEqual([])
    expect(drop).toEqual([])
  })
})

describe('when a rejoin may touch the mesh', () => {
  test('not before the microphone is up: start() owns the first greet', () => {
    // A greeting is not free — the hello makes the far side drop its
    // connection to us and rebuild it. Greeting on mount as well as in start()
    // would be the interruption this change removes, on the way in.
    expect(shouldReconcile('joined', 'off')).toBe(false)
    expect(shouldReconcile('joined', 'acquiring')).toBe(false)
  })

  test('yes once the session is running — that is the case this exists for', () => {
    expect(shouldReconcile('joined', 'on')).toBe(true)
  })

  test('not while the socket is still down', () => {
    // Reconciling against a roster we cannot refresh would act on stale truth.
    expect(shouldReconcile('reconnecting', 'on')).toBe(false)
  })
})
