import { describe, expect, test, vi } from 'vitest'
import { ViewRequests, type ViewRequest } from '../src/viewRequests.js'

/**
 * A receiver reports its rendered width once per feed and then only when the
 * element resizes (`VideoTiles.tsx`), and `MediaSession.reportViewSize` drops
 * a re-send of the same width. So a request the sender cannot use at the
 * moment it lands is never re-sent — the stream stays at capture width for
 * the life of the tile. This holds the request until it takes.
 */

function harness(results: boolean[], options?: { retryMs?: number; maxAttempts?: number }) {
  const seen: ViewRequest[] = []
  let next = 0
  const requests = new ViewRequests(async (request) => {
    seen.push(request)
    return results[next++] ?? results[results.length - 1] ?? true
  }, options)
  return { requests, seen }
}

describe('ViewRequests', () => {
  test('a request the sender takes is attempted once and dropped', async () => {
    vi.useFakeTimers()
    const { requests, seen } = harness([true])
    requests.want('bob', 'cam', 240)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(seen).toEqual([{ peerId: 'bob', feedId: 'cam', width: 240 }])
    requests.stop()
    vi.useRealTimers()
  })

  test('a request the sender cannot take yet is retried until it can', async () => {
    vi.useFakeTimers()
    const { requests, seen } = harness([false, false, true])
    requests.want('bob', 'cam', 240)
    expect(seen).toHaveLength(1) // attempted immediately
    await vi.advanceTimersByTimeAsync(1_000)
    expect(seen).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(seen).toHaveLength(3)
    // Taken on the third attempt: no fourth.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(seen).toHaveLength(3)
    requests.stop()
    vi.useRealTimers()
  })

  test('retrying is bounded — a sender that never takes it does not spin forever', async () => {
    vi.useFakeTimers()
    const { requests, seen } = harness([false], { maxAttempts: 3 })
    requests.want('bob', 'cam', 240)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(seen).toHaveLength(3)
    requests.stop()
    vi.useRealTimers()
  })

  test('a rebuilt connection revives a request that had given up', async () => {
    vi.useFakeTimers()
    const { requests, seen } = harness([false, false, false, true], { maxAttempts: 2 })
    requests.want('bob', 'cam', 240)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(seen).toHaveLength(2) // gave up
    // The pc was rebuilt and our track re-added: ask again.
    requests.replay('bob')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(seen).toHaveLength(4)
    requests.stop()
    vi.useRealTimers()
  })

  test('a newer width for the same feed supersedes the one being retried', async () => {
    vi.useFakeTimers()
    const { requests, seen } = harness([false, false, false, false])
    requests.want('bob', 'cam', 240)
    requests.want('bob', 'cam', 480)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(seen.map((r) => r.width)).toEqual([240, 480, 480])
    requests.stop()
    vi.useRealTimers()
  })

  test('a peer that left is forgotten, and its retries stop', async () => {
    vi.useFakeTimers()
    const { requests, seen } = harness([false])
    requests.want('bob', 'cam', 240)
    requests.want('carol', 'cam', 320)
    expect(seen).toHaveLength(2)
    requests.forget('bob')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(seen.slice(2).map((r) => r.peerId)).toEqual(['carol'])
    requests.stop()
    vi.useRealTimers()
  })

  test('stop ends the retries', async () => {
    vi.useFakeTimers()
    const { requests, seen } = harness([false])
    requests.want('bob', 'cam', 240)
    requests.stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(seen).toHaveLength(1)
    vi.useRealTimers()
  })
})
