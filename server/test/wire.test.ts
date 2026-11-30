import { describe, expect, test } from 'vitest'
import { createBucket, MAX_BUFFERED_BYTES, sendWithBudget, takeToken } from '../src/wire.js'

/** Minimal stand-in for a ws socket's outbound surface (an external
 * dependency — not our own code). */
function fakeSocket(bufferedAmount: number) {
  const sent: string[] = []
  let terminated = false
  return {
    socket: {
      bufferedAmount,
      send: (raw: string) => sent.push(raw),
      terminate: () => {
        terminated = true
      },
    },
    sent,
    isTerminated: () => terminated,
  }
}

describe('sendWithBudget (outbound backpressure)', () => {
  test('sends while the backlog is under budget', () => {
    const { socket, sent, isTerminated } = fakeSocket(0)
    expect(sendWithBudget(socket, 'hello')).toBe(true)
    expect(sent).toEqual(['hello'])
    expect(isTerminated()).toBe(false)
  })

  test('a backlog exactly at the budget still sends', () => {
    const { socket, sent } = fakeSocket(MAX_BUFFERED_BYTES)
    expect(sendWithBudget(socket, 'x')).toBe(true)
    expect(sent).toEqual(['x'])
  })

  test('cuts a socket whose backlog exceeds the budget instead of buffering without bound', () => {
    const { socket, sent, isTerminated } = fakeSocket(MAX_BUFFERED_BYTES + 1)
    expect(sendWithBudget(socket, 'x')).toBe(false)
    expect(sent).toEqual([])
    expect(isTerminated()).toBe(true)
  })
})

describe('takeToken (rate limiting)', () => {
  test('a fresh bucket allows a full burst, then refuses', () => {
    const bucket = createBucket(3)
    expect(takeToken(bucket, 3, 1, 1000)).toBe(true)
    expect(takeToken(bucket, 3, 1, 1000)).toBe(true)
    expect(takeToken(bucket, 3, 1, 1000)).toBe(true)
    expect(takeToken(bucket, 3, 1, 1000)).toBe(false)
  })

  test('tokens refill with elapsed time', () => {
    const bucket = createBucket(1)
    expect(takeToken(bucket, 1, 2, 1000)).toBe(true)
    expect(takeToken(bucket, 1, 2, 1000)).toBe(false)
    // 2/s refill: 500ms buys one token back.
    expect(takeToken(bucket, 1, 2, 1500)).toBe(true)
    expect(takeToken(bucket, 1, 2, 1501)).toBe(false)
  })

  test('refill never exceeds the capacity', () => {
    const bucket = createBucket(2)
    expect(takeToken(bucket, 2, 1, 0)).toBe(true)
    // An hour later: capacity, not 3600 tokens.
    expect(takeToken(bucket, 2, 1, 3_600_000)).toBe(true)
    expect(takeToken(bucket, 2, 1, 3_600_000)).toBe(true)
    expect(takeToken(bucket, 2, 1, 3_600_000)).toBe(false)
  })

  test('a clock stepping backwards grants nothing', () => {
    const bucket = createBucket(1)
    expect(takeToken(bucket, 1, 1, 10_000)).toBe(true)
    expect(takeToken(bucket, 1, 1, 0)).toBe(false)
    expect(takeToken(bucket, 1, 1, 1)).toBe(false)
  })
})
