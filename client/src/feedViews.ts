import type { Peer, RemoteDevice } from '@screen-sharing/protocol'

export interface FeedOwner {
  /** Display title for the feed: "Bob", or "Bob · iPhone" for a device feed. */
  title: string
  color: string
  /** Id to check against the speaking set (devices speak under their own id). */
  speakingId: string
}

export function displayName(peer: Peer): string {
  return peer.name || peer.id
}

/** A colour per person, derived from their id: the protocol carries none, and
 *  everyone in the room computes the same one. */
export function colorFor(id: string): string {
  let hash = 0
  for (const char of id) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0
  const hue = Math.abs(hash) % 360
  return `hsl(${hue} 55% 60%)`
}

/** Resolve who a media peer is on screen: a peer, or a peer's paired device.
    Null means the peer already left and the feed is on its way out. */
export function feedOwner(peerId: string, peers: readonly Peer[], devices: readonly RemoteDevice[]): FeedOwner | null {
  const peer = peers.find((p) => p.id === peerId)
  if (peer) return { title: displayName(peer), color: colorFor(peer.id), speakingId: peerId }
  const device = devices.find((d) => d.id === peerId)
  if (!device) return null
  const owner = peers.find((p) => p.id === device.ownerId)
  return {
    title: owner ? `${displayName(owner)} · ${device.label}` : device.label,
    color: owner ? colorFor(owner.id) : '#888888',
    speakingId: peerId,
  }
}
