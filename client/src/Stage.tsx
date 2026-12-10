import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FULL_FRAME, POOR_SUSTAIN_MS, classifyVideo, isPoorVideo, sustainedPoor, type CallVideo, type Framing, type LocalFeed, type MediaSnapshot } from '@screen-sharing/lib'
import type { Peer, RemoteDevice } from '@screen-sharing/protocol'
import { lensButtons, type LensButton } from './cameraChoices.js'
import { feedOwner } from './feedViews.js'
import { distance, midpoint, panFraming, zoomFramingAt } from './pinch.js'
import { coverLayout, fitLayout, panView, zoomViewAt, type Box } from './videoLayout.js'
import { FreeLayout, moveTile, placeNew, raise, resizeTile, shapeTo, TILE_ASPECT, type Placement, type Rect } from './freeLayout.js'
import { gridRects, spotRects, stageTiles, type StageTile } from './stageTiles.js'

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
  /** Crop one of our own cameras: what everyone receives. */
  onCameraFraming: (deviceId: string, framing: Framing) => void
  /** Switch our camera to another lens: on a phone, a camera of its own. */
  onSwitchCamera: (deviceId: string) => void
  /** Whose layout this is: a free layout is kept per room. */
  layoutKey: string
  /** How long trouble must last before a tile badges it. Injected so tests can
   *  neutralise the wait — the timing itself is covered in
   *  `lib/test/videoHealth.test.ts`, where it needs no browser. */
  settleMs?: number
}

/** Keep a pointer's events on the element it went down on. A pointer the
 *  browser has already let go of (iOS can lose a finger without saying)
 *  cannot be captured, and the gesture goes on without it. */
function capture(e: React.PointerEvent) {
  try {
    e.currentTarget.setPointerCapture(e.pointerId)
  } catch {
    // Not active any more: nothing to keep.
  }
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

/** Each picture's shape, width over height, once its element knows it, and
 *  kept while a new picture loads. Read on the element's events and twice a
 *  second: an event can be missed, and a stale shape crops or bars the
 *  picture for as long as it lasts. */
function useAspects(videos: readonly CallVideo[]): ReadonlyMap<HTMLVideoElement, number> {
  const [aspects, setAspects] = useState<ReadonlyMap<HTMLVideoElement, number>>(() => new Map())
  useEffect(() => {
    const read = () =>
      setAspects((was) => {
        const next = new Map<HTMLVideoElement, number>()
        for (const { video } of videos) {
          const aspect = video.videoWidth > 0 && video.videoHeight > 0 ? video.videoWidth / video.videoHeight : was.get(video)
          if (aspect !== undefined) next.set(video, aspect)
        }
        const same = next.size === was.size && [...next].every(([video, aspect]) => was.get(video) === aspect)
        return same ? was : next
      })
    read()
    for (const { video } of videos) {
      video.addEventListener('loadedmetadata', read)
      video.addEventListener('resize', read)
    }
    const timer = setInterval(read, 500)
    return () => {
      clearInterval(timer)
      for (const { video } of videos) {
        video.removeEventListener('loadedmetadata', read)
        video.removeEventListener('resize', read)
      }
    }
  }, [videos])
  return aspects
}

/**
 * Everyone in the call, as big as the screen allows. Each person is a tile —
 * their camera, or their initial when it is off — in the grid that makes the
 * tiles largest. Clicking a tile spotlights it: it takes the stage and the rest
 * line up beneath it.
 */
export function Stage({ selfId, peers, devices, media, videos, onCameraFraming, onSwitchCamera, layoutKey, settleMs = POOR_SUSTAIN_MS }: Props) {
  const tiles = stageTiles(selfId, peers, devices, videos)
  const stageRef = useRef<HTMLDivElement>(null)
  const { width, height } = useSize(stageRef)
  // Every tile takes its picture's shape: nothing cropped, no bars.
  const aspects = useAspects(videos)
  const aspectOf = (tile: StageTile) => (tile.video && aspects.get(tile.video)) || TILE_ASPECT

  // Free layout: the grid until a feed is moved or sized, then where each was
  // put, kept for the room on this device. Arrange returns to the grid.
  const layout = useMemo(() => new FreeLayout(localStorage, layoutKey), [layoutKey])
  const [placements, setPlacements] = useState<Map<string, Placement> | null>(() => layout.placements())
  useEffect(() => setPlacements(layout.placements()), [layout])
  const rectFor = (p: Placement): Rect => ({ x: p.x * width, y: p.y * height, w: p.w * width, h: p.h * height })
  /** Where a placed feed is drawn: at its picture's shape when it is on stage. */
  const drawnAt = (key: string, p: Placement): Rect => {
    const tile = tiles.find((t) => t.key === key)
    return tile ? shapeTo(rectFor(p), aspectOf(tile), { w: width, h: height }) : rectFor(p)
  }
  const placementFor = (r: Rect, z: number): Placement => ({ x: r.x / width, y: r.y / height, w: r.w / width, h: r.h / height, z })
  // Newcomers to a free layout go into the first place nobody on stage is
  // in. Someone who left keeps their place for when they are back.
  const placed = new Map<string, Placement>(placements ?? [])
  if (placements && width > 0) {
    const present = new Set(tiles.map((tile) => tile.key))
    for (const tile of tiles) {
      if (placed.has(tile.key)) continue
      const size = { w: Math.min(320, width), h: Math.min(320, width) / aspectOf(tile) }
      const occupied = [...placed].filter(([key]) => present.has(key)).map(([key, p]) => drawnAt(key, p))
      const spot = placeNew(size, occupied, { w: width, h: height })
      placed.set(tile.key, placementFor(spot, Math.max(0, ...[...placed.values()].map((p) => p.z)) + 1))
    }
  }
  useEffect(() => {
    if (placements && placed.size !== placements.size) {
      setPlacements(placed)
      layout.save(placed)
    }
  })

  /** A hand on a feed's name bar or corner. */
  const hand = useRef<{ key: string; kind: 'move' | 'size'; x: number; y: number; start: Rect; aspect: number; others: Rect[]; base: Map<string, Placement> } | null>(null)
  const grab = (key: string, kind: 'move' | 'size', e: React.PointerEvent) => {
    e.stopPropagation()
    capture(e)
    // Into free layout from wherever the feeds are drawn now.
    let base = placed
    if (!placements) {
      base = new Map(tiles.map((tile, z) => [tile.key, placementFor(rects.get(tile.key)!, z + 1)]))
      setSpotKey(null)
    }
    if (!base.has(key)) return
    base = raise(base, key)
    const mine = base.get(key)!
    const tile = tiles.find((t) => t.key === key)
    hand.current = {
      key,
      kind,
      x: e.clientX,
      y: e.clientY,
      start: drawnAt(key, mine),
      aspect: tile ? aspectOf(tile) : TILE_ASPECT,
      others: [...base].filter(([k]) => k !== key && tiles.some((t) => t.key === k)).map(([k, p]) => drawnAt(k, p)),
      base,
    }
    setPlacements(base)
  }
  const handMove = (e: React.PointerEvent) => {
    const h = hand.current
    if (!h) return
    const stage = { w: width, h: height }
    const next =
      h.kind === 'move'
        ? moveTile(h.start, e.clientX - h.x, e.clientY - h.y, h.others, stage)
        : resizeTile(h.start, e.clientX - h.x, e.clientY - h.y, h.others, stage, h.aspect)
    const was = h.base.get(h.key)!
    // A move keeps the size asked for: drawn smaller to fit, it grows back.
    const moved = h.kind === 'move' ? { ...placementFor(next, was.z), w: was.w, h: was.h } : placementFor(next, was.z)
    setPlacements(new Map(h.base).set(h.key, moved))
  }
  const handUp = () => {
    if (!hand.current) return
    hand.current = null
    setPlacements((now) => {
      if (now) layout.save(now)
      return now
    })
  }
  const toFront = (key: string) => {
    setPlacements((now) => {
      if (!now) return now
      const next = raise(now, key)
      layout.save(next)
      return next
    })
  }

  const [spotKey, setSpotKey] = useState<string | null>(null)
  const spot = tiles.find((tile) => tile.key === spotKey) ?? null
  const rest = spot ? tiles.filter((tile) => tile !== spot) : tiles

  // Where every tile is drawn, in each layout alike: free, where it was put;
  // spotlit, large with the rest in a strip beneath; else the grid.
  const rects = new Map<string, Rect & { z: number }>()
  if (placements) {
    for (const tile of tiles) {
      const p = placed.get(tile.key)
      if (p) rects.set(tile.key, { ...drawnAt(tile.key, p), z: p.z })
    }
  } else if (spot) {
    const { main, strip } = spotRects(aspectOf(spot), rest.map(aspectOf), width, height, GAP)
    rects.set(spot.key, { ...main, z: 0 })
    rest.forEach((tile, i) => rects.set(tile.key, { ...strip[i], z: 0 }))
  } else {
    gridRects(tiles.map(aspectOf), width, height, GAP).forEach((r, i) => rects.set(tiles[i].key, { ...r, z: 0 }))
  }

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

  const view = (tile: StageTile, at: Rect & { z: number }, spotlit: boolean) => (
    <TileView
      key={tile.key}
      tile={tile}
      at={at}
      aspect={aspectOf(tile)}
      handles={{
        down: (kind, e) => grab(tile.key, kind, e),
        move: handMove,
        up: handUp,
      }}
      speaking={media.speaking.has(tile.speakingId)}
      spotlit={spotlit}
      problem={reasonFor(tile)}
      // Our own camera: a pinch frames what everyone receives.
      camera={tile.self ? (media.localFeeds.find((feed) => feed.feedId === tile.feedId) ?? null) : null}
      onCameraFraming={onCameraFraming}
      lenses={tile.self ? lensButtons(media.cameras, media.localFeeds.find((feed) => feed.feedId === tile.feedId)?.deviceId ?? null) : []}
      onSwitchCamera={onSwitchCamera}
      onClick={() => (placements ? toFront(tile.key) : setSpotKey(spotlit ? null : tile.key))}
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
      {/* One container and one element per feed in every layout, each placed
          by position: spotlighting, arranging or dragging a feed out of the
          grid moves it, never rebuilds it — rebuilt, it would restart its
          picture and drop the pointer dragging it. Its own layer, so the
          feeds' order never covers the note or Arrange. */}
      <div className="stage-tiles">
        {tiles.map((tile) => {
          const at = rects.get(tile.key)
          return at ? view(tile, at, !placements && tile === spot) : null
        })}
      </div>
      {placements && (
        <button
          className="arrange"
          onClick={() => {
            layout.clear()
            setPlacements(null)
          }}
        >
          Arrange
        </button>
      )}
    </div>
  )
}

function TileView({
  tile,
  at,
  aspect,
  handles,
  speaking,
  spotlit,
  problem,
  camera,
  onCameraFraming,
  lenses,
  onSwitchCamera,
  onClick,
}: {
  tile: StageTile
  /** Where on the stage, its size, and its order among overlapping feeds. */
  at: Rect & { z: number }
  /** The picture's shape, width over height. */
  aspect: number
  /** The name bar moves the feed and the corner sizes it, in any layout. */
  handles: {
    down: (kind: 'move' | 'size', e: React.PointerEvent) => void
    move: (e: React.PointerEvent) => void
    up: () => void
  }
  speaking: boolean
  spotlit: boolean
  problem: string | null
  camera: LocalFeed | null
  onCameraFraming: (deviceId: string, framing: Framing) => void
  /** Our camera's lenses, each a camera of its own; empty where there are none. */
  lenses: LensButton[]
  onSwitchCamera: (deviceId: string) => void
  onClick: () => void
}) {
  // The call's own element, moved in rather than copied: it keeps playing, and
  // it reports how large it is drawn to the person sending it. Moved in the
  // same commit that took it from another tile: off the page any longer, the
  // browser pauses it.
  const holder = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const el = holder.current
    if (!el || !tile.video) return
    if (tile.video.parentElement !== el) el.replaceChildren(tile.video)
    if (tile.video.paused) {
      void tile.video.play().catch(() => {
        // Refused or interrupted: the call's own check resumes it.
      })
    }
  }, [tile.video])

  const { w: width, h: height } = at
  const root = useRef<HTMLDivElement>(null)

  // Our own tile shows what is sent, all of it: fitted inside the tile at the
  // picture's own shape. So does a spotlit one. Everyone else's fills its tile,
  // and slides and zooms on this screen only.
  const fit = camera !== null || spotlit
  // Pinching our own camera frames what it sends, so everyone receives it;
  // pinching anyone else's changes only our view of it. A view means
  // something else fitted than filling: it starts over when that changes.
  const [view, setView] = useState<Framing>(FULL_FRAME)
  const [viewFit, setViewFit] = useState(fit)
  if (viewFit !== fit) {
    setViewFit(fit)
    setView(FULL_FRAME)
  }
  const gesture = useRef({
    points: new Map<number, { x: number; y: number }>(),
    /** A pinch or pan happened: the click that ends it is not a click. */
    moved: false,
    /** Our camera's framing as this gesture has left it, ahead of the call's
     *  snapshot catching up: taken from the camera when a gesture starts. */
    framing: FULL_FRAME,
    /** When the last trackpad pinch step came: steps close together are one
     *  gesture. */
    wheelAt: 0,
  })
  // The region of our camera actually sent follows its own zoom as that
  // catches up, which fires nothing: read a few times a second while framed.
  const [, tick] = useState(0)
  useEffect(() => {
    if (!camera || camera.framing === FULL_FRAME) return
    const timer = setInterval(() => tick((n) => n + 1), 100)
    return () => clearInterval(timer)
  }, [camera, camera?.framing])

  const tileSize = { w: width, h: height }
  const shown = camera ? tile.crop() : view
  const layout: { box: Box; video: Box } = fit
    ? fitLayout(tileSize, aspect, shown)
    : { box: { left: 0, top: 0, width, height }, video: coverLayout(tileSize, aspect, view) }

  const local = (e: { clientX: number; clientY: number }) => {
    const r = root.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  /** Where on the picture, as fractions of the box it is shown in, in the
   *  picture's own left/right: a mirrored picture swaps them. */
  const fraction = (p: { x: number; y: number }) => {
    const { box } = layout
    const u = (p.x - box.left) / box.width
    return { u: tile.mirrored ? 1 - u : u, v: (p.y - box.top) / box.height }
  }
  const frame = (next: Framing) => {
    gesture.current.framing = next
    if (camera) onCameraFraming(camera.deviceId, next)
  }
  const zoomBy = (factor: number, focus: { x: number; y: number }) => {
    if (!tile.video) return
    const { u, v } = fraction(focus)
    // Our camera: its own zoom first where it has one (it never switches
    // camera), then a crop for the rest.
    if (camera) frame(zoomFramingAt(gesture.current.framing, factor, u, v, camera.maxFraming, camera.minFraming))
    else if (fit) setView((now) => zoomFramingAt(now, factor, u, v))
    else setView((now) => zoomViewAt(now, factor, focus.x / width, focus.y / height, tileSize, aspect))
  }
  /** One finger: true when it moved the picture. */
  const drag = (before: { x: number; y: number }, now: { x: number; y: number }): boolean => {
    if (!tile.video) return false
    if (fit) {
      const zoomedIn = camera ? gesture.current.framing.scale > 1 : view.scale > 1
      if (!zoomedIn) return false
      const a = fraction(before)
      const b = fraction(now)
      if (camera) frame(panFraming(gesture.current.framing, b.u - a.u, b.v - a.v, camera.maxFraming, camera.minFraming))
      else setView((v) => panFraming(v, b.u - a.u, b.v - a.v))
      return true
    }
    // Filling its tile, a picture of another shape overflows it: slide to the
    // part it cuts off, at 1× too.
    const next = panView(view, (now.x - before.x) / width, (now.y - before.y) / height, tileSize, aspect)
    if (next === view || (next.cx === view.cx && next.cy === view.cy && next.scale === view.scale)) return false
    setView(next)
    return true
  }

  // A trackpad pinch arrives as a wheel with ctrl held. Bound by hand: React's
  // wheel listener is passive, and only a non-passive one may stop the page
  // from zooming instead.
  useEffect(() => {
    const el = root.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      const g = gesture.current
      if (camera && e.timeStamp - g.wheelAt > 250) g.framing = camera.framing
      g.wheelAt = e.timeStamp
      zoomBy(Math.exp(-e.deltaY / 100), local(e))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  })

  const classes = ['stage-tile', speaking ? 'speaking' : '', spotlit ? 'spotlit' : '', tile.self ? 'self' : '']
  return (
    <div
      ref={root}
      className={classes.filter(Boolean).join(' ')}
      style={
        {
          width,
          height,
          '--person': tile.color,
          left: at.x,
          top: at.y,
          zIndex: at.z,
        } as React.CSSProperties
      }
      onClick={() => {
        if (gesture.current.moved) {
          gesture.current.moved = false
          return
        }
        onClick()
      }}
      onDoubleClick={() => {
        if (camera) frame(FULL_FRAME)
        else setView(FULL_FRAME)
      }}
      onPointerDown={(e) => {
        const g = gesture.current
        // The first finger of a touch starts a new gesture: anything still in
        // the list is a finger whose lifting never arrived (iOS can take a
        // touch over without saying), and would make every pinch count three.
        if (e.isPrimary) g.points.clear()
        g.points.set(e.pointerId, local(e))
        if (g.points.size === 1) g.moved = false
        if (camera && g.points.size === 1) g.framing = camera.framing
        capture(e)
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
        } else if (others.length === 0 && distance(before, now) > 0 && drag(before, now)) {
          g.moved = true
        }
      }}
      onPointerUp={(e) => void gesture.current.points.delete(e.pointerId)}
      onPointerCancel={(e) => void gesture.current.points.delete(e.pointerId)}
      onLostPointerCapture={(e) => void gesture.current.points.delete(e.pointerId)}
      // A container, not a button: it holds buttons of its own (the lens
      // steps), and a button inside a button is not one a screen reader can
      // reach. Focusable, and Enter or Space taps it.
      role="group"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          onClick()
        }
      }}
      aria-label={`${tile.title}${tile.self ? ' (you)' : ''}${spotlit ? ', spotlit' : ''}`}
      title={spotlit ? 'Back to everyone' : 'Spotlight'}
    >
      {tile.video ? (
        // Laid out, never transformed: a size and a position, the frame
        // clipping the rest. Mirroring is the frame's, not the video's.
        <span
          className="tile-frame"
          style={{
            left: layout.box.left,
            top: layout.box.top,
            width: layout.box.width,
            height: layout.box.height,
            transform: tile.mirrored ? 'scaleX(-1)' : undefined,
          }}
        >
          <span
            className="tile-video"
            ref={holder}
            style={{ left: layout.video.left, top: layout.video.top, width: layout.video.width, height: layout.video.height }}
          />
        </span>
      ) : (
        <span className="avatar" aria-hidden="true">
          {(tile.title.trim()[0] ?? '?').toUpperCase()}
        </span>
      )}
      <span
        className="tile-name"
        title="Drag to move"
        onPointerDown={(e) => handles.down('move', e)}
        onPointerMove={handles.move}
        onPointerUp={handles.up}
        onPointerCancel={handles.up}
        // A drag that ends here is not a tap on the feed.
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {tile.title}
        {tile.self && ' (you)'}
      </span>
      <span
        className="tile-resize"
        title="Drag to resize"
        aria-hidden="true"
        onPointerDown={(e) => handles.down('size', e)}
        onPointerMove={handles.move}
        onPointerUp={handles.up}
        onPointerCancel={handles.up}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      />
      {camera && lenses.length > 0 && (
        // A phone's lenses, as its camera app offers them: each a camera of
        // its own, switched to. Pinching only crops what it sees.
        <span className="lens-buttons" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
          {lenses.map((lens) => (
            <button key={lens.deviceId} aria-pressed={lens.deviceId === camera.deviceId} onClick={() => onSwitchCamera(lens.deviceId)}>
              {lens.label}
            </button>
          ))}
        </span>
      )}
      {problem !== null && (
        // An icon, never hover-only and never a pill of text over the picture
        // (dndtable#93); the reason is its accessible name.
        <span className="tile-health" role="status" aria-label={problem} title={problem}>
          <span aria-hidden="true">▲</span>
        </span>
      )}
    </div>
  )
}
