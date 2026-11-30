/** Where the signaling connection is. 'reconnecting': the socket dropped and
 *  retries are running; 'error': the server refused us and retrying the same
 *  join cannot succeed. */
export type ConnectionStatus = 'connecting' | 'joined' | 'reconnecting' | 'error'

/**
 * What identifies a media session, so a reconnect does not become a new one.
 *
 * dndtable's `useMedia` used to rebuild `MediaSession` whenever the connection status,
 * the peer list or the ICE servers changed — and a rejoin changes all three. A five
 * second Wi-Fi blip therefore tore down every `RTCPeerConnection` and
 * renegotiated the whole mesh, for a call whose media path had not gone
 * anywhere (dndtable#66). Voice drops for that, and people talk over each
 * other and lose the thread.
 *
 * The key deliberately excludes everything that a rejoin refreshes. What is
 * left is the only thing a peer connection is actually bound to: who we are.
 *
 * `'reconnecting'` keeps the session alive — that is the whole point — while
 * `'error'` ends it, because that status means the socket gave up rather than
 * retrying and there is nothing left to keep media alive for.
 */
export function mediaSessionKey(status: ConnectionStatus, selfId: string | null): string | null {
  if (!selfId) return null
  if (status !== 'joined' && status !== 'reconnecting') return null
  return selfId
}

export interface PeerReconciliation {
  /** Peers in the room we have no connection to. */
  greet: string[]
  /** Connections to peers who are no longer in the room. */
  drop: string[]
}

/**
 * What the mesh owes the room after a reconnect.
 *
 * Leaving the mesh alone is not enough on its own. A peer who joins while we
 * are disconnected greets everyone on arrival, and the server relays a signal
 * only to an open socket — so that hello is dropped, not queued. Our own
 * greeting list is the roster of our first join, so we never call them either,
 * and they would have no voice with us for the rest of the call.
 *
 * A peer that is still there is left strictly alone. Re-greeting "to be safe"
 * makes the far side drop its connection and reconnect — the interruption this
 * whole change exists to remove, performed on purpose.
 */
export function reconcilePeers(args: {
  selfId: string
  /** Everyone the server says is in the room, from the latest init. */
  inRoom: readonly string[]
  /** Everyone we currently hold a peer connection to. */
  inMesh: readonly string[]
}): PeerReconciliation {
  const { selfId, inRoom, inMesh } = args
  // A roster arrives with the init packet, so an empty one means we are
  // mid-flight rather than alone in the room. Acting on it would tear down
  // every connection at exactly the wrong moment.
  if (inRoom.length === 0) return { greet: [], drop: [] }

  const present = new Set(inRoom)
  const held = new Set(inMesh)
  return {
    greet: inRoom.filter((id) => id !== selfId && !held.has(id)),
    drop: inMesh.filter((id) => !present.has(id)),
  }
}

/**
 * Whether a rejoin should reconcile the mesh yet.
 *
 * Not merely "are we joined". Before the microphone is up, `MediaSession.start`
 * has not greeted the room and will — and a greeting is not free: the hello
 * makes the far side **drop** its connection to us and rebuild it. Two greets
 * at join time would be exactly the interruption this change removes,
 * performed on the way in.
 *
 * So the first greet belongs to `start()`, and reconciliation waits for the
 * session to be running. After that every rejoin reconciles, which is the case
 * the whole change exists for.
 */
export function shouldReconcile(connection: ConnectionStatus, mediaStatus: string): boolean {
  return connection === 'joined' && mediaStatus === 'on'
}
