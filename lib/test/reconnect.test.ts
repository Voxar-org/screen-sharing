import { describe, expect, test } from 'vitest'
import { RECONNECT_DELAY_CAP_MS, reconnectDelay, socketTeardown } from '../src/reconnect.js'

describe('reconnectDelay', () => {
  test('backs off exponentially from half a second', () => {
    expect(reconnectDelay(0)).toBe(500)
    expect(reconnectDelay(1)).toBe(1000)
    expect(reconnectDelay(2)).toBe(2000)
    expect(reconnectDelay(3)).toBe(4000)
  })

  test('caps so a long outage keeps polling instead of stalling', () => {
    expect(reconnectDelay(5)).toBe(RECONNECT_DELAY_CAP_MS)
    expect(reconnectDelay(50)).toBe(RECONNECT_DELAY_CAP_MS)
    // Huge attempt counts must not overflow into Infinity/NaN.
    expect(reconnectDelay(10_000)).toBe(RECONNECT_DELAY_CAP_MS)
  })

  test('nonsense attempts clamp to the first delay', () => {
    expect(reconnectDelay(-1)).toBe(500)
    expect(reconnectDelay(Number.NaN)).toBe(500)
  })
})

describe('socketTeardown (StrictMode double-mount console noise)', () => {
  test('a still-connecting socket is closed after its handshake, not aborted', () => {
    // Closing a CONNECTING WebSocket logs "WebSocket is closed before the
    // connection is established" on every StrictMode dev mount — defer it.
    expect(socketTeardown(0)).toBe('close-on-open') // WebSocket.CONNECTING
  })

  test('an open, closing, or closed socket just closes', () => {
    expect(socketTeardown(1)).toBe('close') // OPEN
    expect(socketTeardown(2)).toBe('close') // CLOSING
    expect(socketTeardown(3)).toBe('close') // CLOSED
  })
})
