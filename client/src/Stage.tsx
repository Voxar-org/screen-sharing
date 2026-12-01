import { useEffect, useMemo, useRef, useState } from 'react'
import { FULL_FRAME, POOR_SUSTAIN_MS, classifyVideo, isPoorVideo, sustainedPoor, type CallVideo, type Framing, type LocalFeed, type MediaSnapshot } from '@screen-sharing/lib'
import type { Peer, RemoteDevice } from '@screen-sharing/protocol'
import { feedOwner } from './feedViews.js'
import { distance, IDENTITY, midpoint, panBy, panFraming, zoomAt, zoomFramingAt, type View } from './pinch.js'
import { fitGrid, stageTiles, type StageTile } from './stageTiles.js'

const GAP = 8

/** The room-wide notes, short enough for one line on a phone. */
const SHORT_NOTE: Record<string, string> = {
  'your-upload': 'Others see you at reduced quality',
  'your-connection': 'Everyone looks bad: your connection, not theirs',
  unknown: 'The picture is breaking up',
}

interface Props {
  selfId: string | null
  peers: readonly Peer[]
  devices: readonly RemoteDevice[]
  media: MediaSnapshot
  /** The call's video elements: the page only places them. */
  videos: readonly CallVideo[]
  /** Frame one of our own cameras: what everyone receives. */
  onCameraFraming: (deviceId: string, framing: Framing) => void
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
export function Stage({ selfId, peers, devices, media, videos, onCameraFraming, settleMs = POOR_SUSTAIN_MS }: Props) {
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

  // The room-wide note waits for trouble to last, as the tile badges do: a
  // call's upload always starts low and ramps up, and a note at every join
  // and every camera switch is noise.
  const noteSinceRef = useRef<Map<string, number>>(new Map())
  const roomFault = verdict.fault !== 'ok' && verdict.fault !== 'their-connection' ? verdict.fault : null
  const lasting = sustainedPoor(noteSinceRef.current, new Set(roomFault ? [roomFault] : []), performance.now(), settleMs)
  const roomNote = roomFault && lasting.has(roomFault) ? SHORT_NOTE[roomFault] : null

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
      // Our own camera: a pinch frames what everyone receives.
      camera={tile.self ? (media.localFeeds.find((feed) => feed.feedId === tile.feedId) ?? null) : null}
      onCameraFraming={onCameraFraming}
      onClick={() => setSpotKey(spotlit ? null : tile.key)}
    />
  )

  return (
    <div className="stage" ref={stageRef}>
      {roomNote && (
        // One short line, never over the faces for long: the full account is
        // its accessible name and tooltip. Faults about one person are badged
        // on their own tile instead.
        <div className="stage-verdict" role="status" aria-label={verdict.message} title={verdict.message}>
          <span aria-hidden="true">▲ </span>
          {roomNote}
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
  camera,
  onCameraFraming,
  onClick,
}: {
  tile: StageTile
  width: number
  height: number
  speaking: boolean
  spotlit: boolean
  problem: string | null
  camera: LocalFeed | null
  onCameraFraming: (deviceId: string, framing: Framing) => void
  onClick: () => void
}) {
  // The call's own element, moved in rather than copied: it keeps playing, and
  // it reports how large it is drawn to the person sending it.
  const holder = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = holder.current
    if (el && tile.video && tile.video.parentElement !== el) el.append(tile.video)
  }, [tile.video])

  const root = useRef<HTMLButtonElement>(null)
  // Pinching our own camera frames what it sends, so everyone receives it;
  // pinching anyone else's zooms only our view of it.
  const [view, setView] = useState<View>(IDENTITY)
  const gesture = useRef({
    points: new Map<number, { x: number; y: number }>(),
    /** A pinch or pan happened: the click that ends it is not a click. */
    moved: false,
    /** Our camera's framing as this gesture has left it, ahead of the call's
     *  snapshot catching up. */
    framing: FULL_FRAME,
  })

  const local = (e: { clientX: number; clientY: number }) => {
    const r = root.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const size = () => ({ w: root.current!.clientWidth, h: root.current!.clientHeight })
  /** Where on the tile, as fractions of it, in the camera's own left/right:
   *  a mirrored picture swaps them. */
  const fraction = (p: { x: number; y: number }) => {
    const { w, h } = size()
    return { u: tile.mirrored ? 1 - p.x / w : p.x / w, v: p.y / h }
  }
  const frame = (next: Framing) => {
    gesture.current.framing = next
    if (camera) onCameraFraming(camera.deviceId, next)
  }
  const zoomBy = (factor: number, focus: { x: number; y: number }) => {
    if (camera) {
      const { u, v } = fraction(focus)
      frame(zoomFramingAt(gesture.current.framing, factor, u, v, camera.maxFraming, camera.minFraming))
    } else if (tile.video) {
      setView((v) => zoomAt(v, factor, focus, size()))
    }
  }
  const drag = (before: { x: number; y: number }, now: { x: number; y: number }) => {
    if (camera) {
      const a = fraction(before)
      const b = fraction(now)
      frame(panFraming(gesture.current.framing, b.u - a.u, b.v - a.v, camera.maxFraming, camera.minFraming))
    } else {
      setView((v) => panBy(v, now.x - before.x, now.y - before.y, size()))
    }
  }
  const zoomed = camera ? camera.framing.scale > 1 : view.scale > 1

  // A trackpad pinch arrives as a wheel with ctrl held. Bound by hand: React's
  // wheel listener is passive, and only a non-passive one may stop the page
  // from zooming instead.
  useEffect(() => {
    const el = root.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      if (camera) gesture.current.framing = camera.framing
      zoomBy(Math.exp(-e.deltaY / 100), local(e))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  })

  const classes = ['stage-tile', speaking ? 'speaking' : '', spotlit ? 'spotlit' : '', tile.self ? 'self' : '']
  return (
    <button
      ref={root}
      className={classes.filter(Boolean).join(' ')}
      style={{ width, height, '--person': tile.color } as React.CSSProperties}
      onClick={() => {
        if (gesture.current.moved) {
          gesture.current.moved = false
          return
        }
        onClick()
      }}
      onDoubleClick={() => {
        if (camera) frame(FULL_FRAME)
        else setView(IDENTITY)
      }}
      onPointerDown={(e) => {
        const g = gesture.current
        g.points.set(e.pointerId, local(e))
        if (g.points.size === 1) g.moved = false
        if (camera && g.points.size === 1) g.framing = camera.framing
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        const g = gesture.current
        const before = g.points.get(e.pointerId)
        if (!before) return
        const now = local(e)
        const others = [...g.points].filter(([id]) => id !== e.pointerId).map(([, p]) => p)
        g.points.set(e.pointerId, now)
        if (others.length === 1) {
          const other = others[0]
          const was = distance(before, other)
          if (was > 0) {
            g.moved = true
            zoomBy(distance(now, other) / was, midpoint(now, other))
          }
        } else if (others.length === 0 && zoomed && distance(before, now) > 0) {
          g.moved = true
          drag(before, now)
        }
      }}
      onPointerUp={(e) => void gesture.current.points.delete(e.pointerId)}
      onPointerCancel={(e) => void gesture.current.points.delete(e.pointerId)}
      aria-label={`${tile.title}${tile.self ? ' (you)' : ''}${spotlit ? ', spotlit' : ''}`}
      title={spotlit ? 'Back to everyone' : 'Spotlight'}
    >
      {tile.video ? (
        <span
          className="tile-video"
          ref={holder}
          style={view === IDENTITY ? undefined : { transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
        />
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
