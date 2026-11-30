import { useEffect, useMemo, useRef, useState } from 'react'
import { POOR_SUSTAIN_MS, classifyVideo, isPoorVideo, sustainedPoor, type CallVideo, type MediaSnapshot } from '@screen-sharing/lib'
import type { Peer, RemoteDevice } from '@screen-sharing/protocol'
import { feedOwner } from './feedViews.js'
import { fitGrid, stageTiles, type StageTile } from './stageTiles.js'

const GAP = 8

interface Props {
  selfId: string | null
  peers: readonly Peer[]
  devices: readonly RemoteDevice[]
  media: MediaSnapshot
  /** The call's video elements: the page only places them. */
  videos: readonly CallVideo[]
  /** How long trouble must last before a tile badges it. Injected so tests can
   *  neutralise the wait — the timing itself is covered in
   *  `lib/test/videoHealth.test.ts`, where it needs no browser. */
  settleMs?: number
}

/** The size of an element, kept current. */
function useSize(ref: React.RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }))
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return size
}

/**
 * Everyone in the call, as big as the screen allows. Each person is a tile —
 * their camera, or their initial when it is off — in the grid that makes the
 * tiles largest. Clicking a tile spotlights it: it takes the stage and the rest
 * line up beneath it.
 */
export function Stage({ selfId, peers, devices, media, videos, settleMs = POOR_SUSTAIN_MS }: Props) {
  const tiles = stageTiles(selfId, peers, devices, videos)
  const stageRef = useRef<HTMLDivElement>(null)
  const { width, height } = useSize(stageRef)
  const [spotKey, setSpotKey] = useState<string | null>(null)
  const spot = tiles.find((tile) => tile.key === spotKey) ?? null
  const rest = spot ? tiles.filter((tile) => tile !== spot) : tiles

  // Spotlit: the strip below gets a fifth of the height, within reason.
  const stripH = spot && rest.length > 0 ? Math.min(140, Math.max(72, height * 0.2)) : 0
  const main = spot ? fitGrid(1, width, height - stripH - (stripH ? GAP : 0), GAP) : null
  const grid = fitGrid(rest.length, width, spot ? stripH : height, GAP)

  // One line for the whole room, and a flag per tile. Recomputed only when the
  // stats snapshot changes — once a second.
  const verdict = useMemo(
    () => classifyVideo(media.video, (peerId) => feedOwner(peerId, peers, devices)?.title ?? 'They'),
    [media.video, peers, devices],
  )
  // Trouble has to last before a tile says so (dndtable#93: "delay by like 3
  // seconds. all instances were very temporary"). The map lives across renders
  // because the settle is about elapsed time, not about this snapshot.
  const poorSinceRef = useRef<Map<string, number>>(new Map())
  const poorPeers = useMemo(() => {
    const ids = new Set<string>()
    for (const [peerId, health] of media.video) {
      if (isPoorVideo(health.down)) ids.add(peerId)
    }
    // Monotonic: an NTP step or a changed system clock must not hide or fire one.
    const sustained = sustainedPoor(poorSinceRef.current, ids, performance.now(), settleMs)
    // A peer the watchdog gave up on has failed for four full replacement
    // rounds and produces no stats at all, so it skips the settle — without
    // this its tile stays blank with nothing to explain it (dndtable#298).
    for (const peerId of media.unreachable) sustained.add(peerId)
    return sustained
  }, [media.video, media.unreachable, settleMs])

  const reasonFor = (tile: StageTile): string | null => {
    if (tile.peerId === null || !poorPeers.has(tile.peerId)) return null
    // "Could not connect" and "breaking up" are different problems with
    // different answers, and the badge's accessible name says which.
    if (media.unreachable.has(tile.peerId)) return 'Could not connect to this person. The rest of the room is unaffected.'
    return verdict.peers.includes(tile.peerId) ? verdict.message : 'Breaking up'
  }

  const view = (tile: StageTile, size: { width: number; height: number }, spotlit: boolean) => (
    <TileView
      key={tile.key}
      tile={tile}
      width={size.width}
      height={size.height}
      speaking={media.speaking.has(tile.speakingId)}
      spotlit={spotlit}
      problem={reasonFor(tile)}
      onClick={() => setSpotKey(spotlit ? null : tile.key)}
    />
  )

  return (
    <div className="stage" ref={stageRef}>
      {verdict.fault !== 'ok' && verdict.fault !== 'their-connection' && (
        // Faults that are not about one tile get one line, always visible: a
        // person who has to go looking for this has already given up on it.
        <div className="stage-verdict" role="status">
          {verdict.message}
        </div>
      )}
      {spot && main && <div className="stage-main">{view(spot, main, true)}</div>}
      <div
        className={spot ? 'stage-strip' : 'stage-grid'}
        style={{ maxWidth: grid.cols * grid.width + (grid.cols - 1) * GAP, height: spot ? stripH : undefined }}
      >
        {rest.map((tile) => view(tile, grid, false))}
      </div>
    </div>
  )
}

function TileView({
  tile,
  width,
  height,
  speaking,
  spotlit,
  problem,
  onClick,
}: {
  tile: StageTile
  width: number
  height: number
  speaking: boolean
  spotlit: boolean
  problem: string | null
  onClick: () => void
}) {
  // The call's own element, moved in rather than copied: it keeps playing, and
  // it reports how large it is drawn to the person sending it.
  const holder = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = holder.current
    if (el && tile.video && tile.video.parentElement !== el) el.append(tile.video)
  }, [tile.video])

  const classes = ['stage-tile', speaking ? 'speaking' : '', spotlit ? 'spotlit' : '', tile.self ? 'self' : '']
  return (
    <button
      className={classes.filter(Boolean).join(' ')}
      style={{ width, height, '--person': tile.color } as React.CSSProperties}
      onClick={onClick}
      aria-label={`${tile.title}${tile.self ? ' (you)' : ''}${spotlit ? ', spotlit' : ''}`}
      title={spotlit ? 'Back to everyone' : 'Spotlight'}
    >
      {tile.video ? (
        <span className="tile-video" ref={holder} />
      ) : (
        <span className="avatar" aria-hidden="true">
          {(tile.title.trim()[0] ?? '?').toUpperCase()}
        </span>
      )}
      <span className="tile-name">
        {tile.title}
        {tile.self && ' (you)'}
      </span>
      {problem !== null && (
        // An icon, never hover-only and never a pill of text over the picture
        // (dndtable#93); the reason is its accessible name.
        <span className="tile-health" role="status" aria-label={problem} title={problem}>
          <span aria-hidden="true">▲</span>
        </span>
      )}
    </button>
  )
}
