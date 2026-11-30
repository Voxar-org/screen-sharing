import { describe, expect, test } from 'vitest'
import { isPeerId, isRetryableError, isRoomId, isRtcPayload } from '../src/index.js'

/** The rule both relays and every client handler share, so it is tested where
 * it lives rather than only through a server handler (dndtable#43). */
describe('isRtcPayload', () => {
  test('accepts an object, which is all WebRTC signaling ever is', () => {
    expect(isRtcPayload({})).toBe(true)
    expect(isRtcPayload({ kind: 'desc', description: { type: 'offer' } })).toBe(true)
  })

  test('rejects the values that would throw in a receiving handler', () => {
    for (const value of [null, undefined, 0, 42, '', 'desc', false, true]) {
      expect(isRtcPayload(value)).toBe(false)
    }
  })

  /** Not an obvious case, so it is pinned: nothing in the mesh vocabulary is an
   * array, and `[].kind` is a silent undefined rather than an honest refusal. */
  test('rejects arrays', () => {
    expect(isRtcPayload([])).toBe(false)
    expect(isRtcPayload([{ kind: 'desc' }])).toBe(false)
  })
})

describe('isRetryableError', () => {
  test('a throttle is waited out', () => {
    expect(isRetryableError('rate-limited')).toBe(true)
  })

  test('a refusal about who you are cannot be waited out', () => {
    for (const code of ['unauthenticated', 'not-a-member', 'seat-taken', 'protocol'] as const) {
      expect(isRetryableError(code), `${code} fails the same way every time`).toBe(false)
    }
  })

  test('a full room is the person\'s call, not a timer\'s', () => {
    expect(isRetryableError('room-full')).toBe(false)
  })

  test('a spent pairing needs a human, not a timer', () => {
    for (const code of ['pairing-failed', 'pairing-revoked'] as const) {
      expect(isRetryableError(code)).toBe(false)
    }
  })

  test('THE CONTROL: an error with no code is not assumed retryable', () => {
    expect(isRetryableError(undefined)).toBe(false)
  })
})

describe('ids', () => {
  test('room ids are narrow enough to sit in a URL or a log line', () => {
    for (const ok of ['a', 'team-standup', 'Room_1.2', 'x'.repeat(64)]) expect(isRoomId(ok), ok).toBe(true)
    for (const bad of ['', '.', '..', 'a/b', 'a?b', 'a b', 'x'.repeat(65), 'ä', 42, null]) {
      expect(isRoomId(bad), String(bad)).toBe(false)
    }
  })

  test('peer ids take what identity providers put in a subject', () => {
    for (const ok of ['user-1', 'auth0|x'.replace('|', ':'), 'ann@example.com', 'x'.repeat(128)]) {
      expect(isPeerId(ok), ok).toBe(true)
    }
    for (const bad of ['', '..', 'a b', 'x'.repeat(129), 'a/b', undefined]) {
      expect(isPeerId(bad), String(bad)).toBe(false)
    }
  })

  test('no subject can pass itself off as a device', () => {
    // Devices are minted by the server under this prefix; a token claiming it
    // would let a person receive what the room only sends to their own device.
    expect(isPeerId('device:1234')).toBe(false)
  })
})
