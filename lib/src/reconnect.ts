/** Auto-reconnect pacing for the signaling socket: exponential backoff so a
 * server-wide outage doesn't hammer the server, capped so a long outage
 * keeps polling every few seconds instead of backing off forever. */

export const RECONNECT_DELAY_CAP_MS = 8000

const BASE_MS = 500

export function reconnectDelay(attempt: number): number {
  if (!Number.isFinite(attempt) || attempt <= 0) return BASE_MS
  return Math.min(BASE_MS * 2 ** Math.min(attempt, 30), RECONNECT_DELAY_CAP_MS)
}

/** How the effect teardown disposes its socket. Closing a socket that is
 * still CONNECTING makes browsers log "WebSocket is closed before the
 * connection is established" — which React StrictMode's dev double-mount
 * would print on every page load, burying real connection warnings. Such
 * a socket is closed the moment its handshake completes instead (readyState
 * 0 === WebSocket.CONNECTING; a number, so this stays testable without a
 * browser). */
export function socketTeardown(readyState: number): 'close' | 'close-on-open' {
  return readyState === 0 ? 'close-on-open' : 'close'
}
