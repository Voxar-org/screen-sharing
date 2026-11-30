// Socket-layer budgets (dndtable spec "Robustness"): pure helpers the ws layer uses
// to keep one slow or hostile connection from growing server memory or
// amplifying traffic without bound. Framework-free so they test without
// sockets or timers.

/** Ceiling on bytes ws may hold queued for one socket. dndtable sized its
 * ceiling (64 MB) above its largest game-state init; this server carries only
 * signaling: its messages are SDPs and ICE candidates, a few kilobytes each for
 * a handful of tracks (an estimate, not a measurement — size grows with
 * transceivers), and maxPayload caps any one at 64 KiB. A megabyte of backlog
 * is many renegotiations' worth: a client that far behind is not reading, and
 * is cut off to reconnect rather than held in server memory. */
export const MAX_BUFFERED_BYTES = 1024 * 1024

/** The outbound surface of a ws socket this module relies on. */
export interface OutboundSocket {
  bufferedAmount: number
  send(raw: string): void
  terminate(): void
}

/** Send unless the socket's unsent backlog is over budget; over it, the
 * socket is terminated instead (dropping individual events would silently
 * desync the client — a cut connection heals via reconnect + init).
 * Returns false when the socket was cut. */
export function sendWithBudget(socket: OutboundSocket, raw: string): boolean {
  if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
    socket.terminate()
    return false
  }
  socket.send(raw)
  return true
}

/** Token bucket for rate limits. Plain data (no timers): callers pass a
 * timestamp, so tests and the socket layer share one implementation. */
export interface TokenBucket {
  tokens: number
  lastMs: number
}

export function createBucket(capacity: number): TokenBucket {
  return { tokens: capacity, lastMs: 0 }
}

/** Take one token, refilled at `refillPerSec` up to `capacity`. A clock
 * stepping backwards refills nothing (and never goes negative). */
export function takeToken(
  bucket: TokenBucket,
  capacity: number,
  refillPerSec: number,
  nowMs: number,
): boolean {
  const elapsedSec = Math.max(0, nowMs - bucket.lastMs) / 1000
  bucket.tokens = Math.min(capacity, bucket.tokens + elapsedSec * refillPerSec)
  bucket.lastMs = Math.max(bucket.lastMs, nowMs)
  if (bucket.tokens < 1) return false
  bucket.tokens -= 1
  return true
}
