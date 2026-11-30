/** The slice of a WebSocket the lib's connections drive. Narrow on purpose:
 *  tests substitute a scripted fake, and a host can supply its own transport. */
export interface SocketLike {
  /** WebSocket readyState: 0 connecting, 1 open, 2 closing, 3 closed. */
  readonly readyState: number
  send(raw: string): void
  close(): void
  onopen: (() => void) | null
  onmessage: ((raw: string) => void) | null
  onclose: (() => void) | null
}

/** The browser's WebSocket behind SocketLike. */
export function browserSocket(url: string): SocketLike {
  const ws = new WebSocket(url)
  const like: SocketLike = {
    get readyState() {
      return ws.readyState
    },
    send: (raw) => ws.send(raw),
    close: () => ws.close(),
    onopen: null,
    onmessage: null,
    onclose: null,
  }
  ws.onopen = () => like.onopen?.()
  ws.onmessage = (event) => like.onmessage?.(String(event.data))
  ws.onclose = () => like.onclose?.()
  return like
}
