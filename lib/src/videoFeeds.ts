/**
 * Matches incoming video tracks to their announced metadata. Tracks arrive via
 * ontrack (keyed by transceiver mid) and metadata via the signaling channel;
 * either can arrive first, and renegotiation can replace the metadata set.
 * Generic over the stream type so the logic is testable without a browser.
 */

export interface FeedMeta {
  mid: string
  feedId: string
  label: string
}

export interface RemoteFeed<S> {
  peerId: string
  mid: string
  feedId: string
  label: string
  stream: S
}

export class FeedRegistry<S> {
  private metas = new Map<string, FeedMeta[]>() // peerId -> announced feeds
  private tracks = new Map<string, Map<string, S>>() // peerId -> mid -> stream

  onFeedsMeta(peerId: string, metas: FeedMeta[]): void {
    this.metas.set(peerId, metas)
  }

  onTrack(peerId: string, mid: string, stream: S): void {
    let byMid = this.tracks.get(peerId)
    if (!byMid) this.tracks.set(peerId, (byMid = new Map()))
    byMid.set(mid, stream)
  }

  removePeer(peerId: string): void {
    this.metas.delete(peerId)
    this.tracks.delete(peerId)
  }

  /** Feeds with both a live stream and current metadata, in stable order. */
  resolved(): RemoteFeed<S>[] {
    const out: RemoteFeed<S>[] = []
    for (const [peerId, metas] of this.metas) {
      for (const meta of metas) {
        const stream = this.tracks.get(peerId)?.get(meta.mid)
        if (stream !== undefined) out.push({ peerId, ...meta, stream })
      }
    }
    return out.sort(
      (a, b) => a.peerId.localeCompare(b.peerId) || a.feedId.localeCompare(b.feedId),
    )
  }
}
