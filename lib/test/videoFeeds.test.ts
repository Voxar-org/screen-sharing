import { describe, expect, test } from 'vitest'
import { FeedRegistry } from '../src/videoFeeds.js'

// The registry is generic over the stream type so tests need no browser objects.
const streamA = { id: 'sA' }
const streamB = { id: 'sB' }

describe('FeedRegistry', () => {
  test('resolves a feed once both metadata and track arrived, either order', () => {
    const reg = new FeedRegistry<{ id: string }>()
    reg.onFeedsMeta('p1', [{ mid: '2', feedId: 'cam-front', label: 'DM cam' }])
    expect(reg.resolved()).toEqual([])
    reg.onTrack('p1', '2', streamA)
    expect(reg.resolved()).toEqual([
      { peerId: 'p1', mid: '2', feedId: 'cam-front', label: 'DM cam', stream: streamA },
    ])

    const reg2 = new FeedRegistry<{ id: string }>()
    reg2.onTrack('p1', '2', streamA)
    expect(reg2.resolved()).toEqual([])
    reg2.onFeedsMeta('p1', [{ mid: '2', feedId: 'cam-front', label: 'DM cam' }])
    expect(reg2.resolved()).toHaveLength(1)
  })

  test('new metadata replaces the old set: relabels live feeds, drops unannounced ones', () => {
    const reg = new FeedRegistry<{ id: string }>()
    reg.onFeedsMeta('p1', [
      { mid: '2', feedId: 'cam-a', label: 'Table' },
      { mid: '3', feedId: 'cam-b', label: 'Dice tower' },
    ])
    reg.onTrack('p1', '2', streamA)
    reg.onTrack('p1', '3', streamB)
    expect(reg.resolved()).toHaveLength(2)

    reg.onFeedsMeta('p1', [{ mid: '2', feedId: 'cam-a', label: 'Table (wide)' }])
    expect(reg.resolved()).toEqual([
      { peerId: 'p1', mid: '2', feedId: 'cam-a', label: 'Table (wide)', stream: streamA },
    ])
  })

  test('keeps peers separate and removePeer clears everything for that peer', () => {
    const reg = new FeedRegistry<{ id: string }>()
    reg.onFeedsMeta('p1', [{ mid: '1', feedId: 'cam', label: 'A cam' }])
    reg.onFeedsMeta('p2', [{ mid: '1', feedId: 'cam', label: 'B cam' }])
    reg.onTrack('p1', '1', streamA)
    reg.onTrack('p2', '1', streamB)
    expect(reg.resolved()).toHaveLength(2)
    reg.removePeer('p1')
    expect(reg.resolved()).toEqual([
      { peerId: 'p2', mid: '1', feedId: 'cam', label: 'B cam', stream: streamB },
    ])
  })

  test('resolved order is stable: by peer, then feed id', () => {
    const reg = new FeedRegistry<{ id: string }>()
    reg.onFeedsMeta('p2', [{ mid: '1', feedId: 'z', label: 'z' }])
    reg.onTrack('p2', '1', streamB)
    reg.onFeedsMeta('p1', [
      { mid: '5', feedId: 'b', label: 'b' },
      { mid: '4', feedId: 'a', label: 'a' },
    ])
    reg.onTrack('p1', '4', streamA)
    reg.onTrack('p1', '5', streamA)
    expect(reg.resolved().map((f) => `${f.peerId}:${f.feedId}`)).toEqual(['p1:a', 'p1:b', 'p2:z'])
  })
})
