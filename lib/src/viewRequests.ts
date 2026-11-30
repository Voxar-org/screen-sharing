/** One receiver's requested render width for one of our feeds. */
export interface ViewRequest {
  peerId: string
  feedId: string
  width: number
}

export interface ViewRequestOptions {
  /** How long to wait before asking a sender that was not ready again. */
  retryMs?: number
  /** Attempts before a request sleeps until the next `replay`. */
  maxAttempts?: number
}

/**
 * Requested render widths, held until a sender actually takes them.
 *
 * A receiver reports how large it renders a feed once, when its tile mounts,
 * and after that only when the element resizes — and the sending side drops a
 * repeat of a width it already sent. So there is no "next report": a request
 * the sender cannot use at the moment it lands (no transceiver yet, no
 * encodings yet, or a `setParameters` the platform rejects as stale) is gone,
 * and the stream keeps going out at capture width for the life of the tile.
 *
 * Holding the request turns that from a permanent misconfiguration into a
 * retry. `replay` exists for the other recovery: a rebuilt peer connection
 * gets our track again, and everything anyone asked for is asked again.
 */
export class ViewRequests {
  private readonly wanted = new Map<string, { request: ViewRequest; attempts: number }>()
  private readonly retryMs: number
  private readonly maxAttempts: number
  private timer: ReturnType<typeof setTimeout> | null = null
  private stopped = false

  constructor(
    private readonly attempt: (request: ViewRequest) => Promise<boolean>,
    { retryMs = 1000, maxAttempts = 15 }: ViewRequestOptions = {},
  ) {
    this.retryMs = retryMs
    this.maxAttempts = maxAttempts
  }

  /** Record what a receiver wants, and try to give it to them now. */
  want(peerId: string, feedId: string, width: number): void {
    if (this.stopped) return
    const key = `${peerId}/${feedId}`
    this.wanted.set(key, { request: { peerId, feedId, width }, attempts: 0 })
    void this.tryOne(key)
  }

  /** Ask again for everything this peer wanted — its connection was rebuilt. */
  replay(peerId: string): void {
    if (this.stopped) return
    for (const [key, held] of this.wanted) {
      if (held.request.peerId !== peerId) continue
      held.attempts = 0
      void this.tryOne(key)
    }
  }

  /** The peer is gone; nothing it asked for is worth retrying. */
  forget(peerId: string): void {
    for (const [key, held] of [...this.wanted]) {
      if (held.request.peerId === peerId) this.wanted.delete(key)
    }
    if (this.wanted.size === 0) this.clearTimer()
  }

  stop(): void {
    this.stopped = true
    this.wanted.clear()
    this.clearTimer()
  }

  private async tryOne(key: string): Promise<void> {
    const held = this.wanted.get(key)
    if (!held || this.stopped) return
    held.attempts += 1
    const took = await this.attempt(held.request)
    // A newer width for this feed replaced what we just attempted, or the peer
    // left while we awaited; either way this result is about nothing current.
    if (this.stopped || this.wanted.get(key) !== held) return
    if (took) {
      this.wanted.delete(key)
      if (this.wanted.size === 0) this.clearTimer()
      return
    }
    this.schedule()
  }

  private schedule(): void {
    if (this.timer !== null || this.stopped) return
    if (!this.liveKeys().length) return
    this.timer = setTimeout(() => {
      this.timer = null
      for (const key of this.liveKeys()) void this.tryOne(key)
    }, this.retryMs)
  }

  /** Requests that have not yet exhausted their attempts. */
  private liveKeys(): string[] {
    return [...this.wanted]
      .filter(([, held]) => held.attempts < this.maxAttempts)
      .map(([key]) => key)
  }

  private clearTimer(): void {
    if (this.timer === null) return
    clearTimeout(this.timer)
    this.timer = null
  }
}
