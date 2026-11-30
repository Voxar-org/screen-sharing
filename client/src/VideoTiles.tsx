import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  computePlates,
  joinTargetGroup,
  scaleGroup,
  snapRect,
  snapWidth,
  soloKeys,
  windowJoinTarget,
  TILE_ASPECT,
  TileLayout,
  tileRect,
  type Rect,
  type Tile,
} from './tileLayout.js'
import { isPrecisePointer } from './precisePointer.js'
import { feedOwner } from './feedViews.js'
import { POOR_SUSTAIN_MS, classifyVideo, isPoorVideo, sustainedPoor, type MediaSnapshot } from '@screen-sharing/lib'
import type { Peer, RemoteDevice } from '@screen-sharing/protocol'

interface FeedView {
  key: string
  owner: string
  color: string
  label: string
  stream: MediaStream
  /** Who speaks for this feed: the peer, or the device under its own id. */
  speakingId: string
  /** null for our own preview feeds (no view-size reporting to ourselves). */
  peerId: string | null
  feedId: string
}

interface Props {
  /** Where the layout persists; one per room, so each room keeps its own. */
  layoutKey: string
  selfId: string | null
  peers: readonly Peer[]
  devices: readonly RemoteDevice[]
  media: MediaSnapshot
  reportViewSize: (peerId: string, feedId: string, width: number) => void
  /** Idle opacity of the window backdrops; dragging always shows them solid. */
  plateOpacity: number
  /** How long trouble must last before a tile badges it. Injected so the
   * placement tests can neutralise the wait — the timing itself is covered in
   * `client/test/videoHealth.test.ts`, where it needs no browser. */
  settleMs?: number
}

const DRAG_THRESHOLD = 8
const LONG_PRESS_MS = 550
/** The window frame's width: the ring of plate around its videos, and the
    band its resize grip is drawn in. */
const PLATE_PAD = 10
const MIN_TILE_W = 120
const MAX_TILE_W = 1200
const WIDTH_BOUNDS = { min: MIN_TILE_W, max: MAX_TILE_W }

type Geometry = { x: number; y: number; w: number }

interface DragGesture {
  mode: 'drag'
  /** window: move the whole window (never regroups — windows can nest).
      feed: move one tile; on drop it joins/leaves windows via placeTile. */
  kind: 'window' | 'feed'
  pointerId: number
  grabbedKey: string
  base: Map<string, Geometry>
  grabbedStart: { x: number; y: number }
  startClient: { x: number; y: number }
  lastClient: { x: number; y: number }
  last: Map<string, { x: number; y: number }>
  moved: boolean
  longPress: ReturnType<typeof setTimeout> | null
}

interface PinchGesture {
  mode: 'pinch'
  kind: 'window' | 'feed'
  base: Map<string, Geometry>
  points: Map<number, { x: number; y: number }>
  startDist: number
  mid0: { x: number; y: number }
  last: Map<string, Geometry>
}

interface ResizeGesture {
  mode: 'resize'
  kind: 'window' | 'feed'
  pointerId: number
  grabbedKey: string
  grabbedBaseW: number
  base: Map<string, Geometry>
  anchor: { x: number; y: number }
  startX: number
  last: Map<string, Geometry>
}

type Gesture = DragGesture | PinchGesture | ResizeGesture

/** What the gesture controller needs from a pointer event, so the same
    handlers serve React's tiles and the imperatively drawn window plates. */
type PointerLike = { pointerId: number; clientX: number; clientY: number; type: string }

/**
 * Free-form video tiles over the page. A window is an explicit group of
 * tiles (shown by a plate that follows drags live): dragging a video moves
 * its whole window — dropping it onto another window NESTS it, never merges.
 * Each window carries one resize grip on its own frame.
 *
 * Chrome follows the pointer: the window under it shows its grip, and Alt —
 * the single modifier for "this one video, not its window" — moves that to
 * the hovered video's own grips. Touch has no hover and uses gestures
 * instead: pinch to resize, long-press for feed editing. Everything
 * magnet-snaps. During gestures the DOM is updated directly; the store
 * commits once on release.
 */
export function VideoTiles({
  layoutKey,
  selfId,
  peers,
  devices,
  media,
  reportViewSize,
  plateOpacity,
  settleMs = POOR_SUSTAIN_MS,
}: Props) {
  const layout = useMemo(() => new TileLayout(localStorage, `screen-sharing:tiles:${layoutKey}`), [layoutKey])
  const tiles = useSyncExternalStore(
    (cb) => layout.subscribe(cb),
    () => layout.tiles(),
  )
  const layerRef = useRef<HTMLDivElement>(null)
  const platesRef = useRef<HTMLDivElement>(null)
  const chromeRef = useRef<HTMLDivElement>(null)
  const tileEls = useRef(new Map<string, HTMLDivElement>())
  const gesture = useRef<Gesture | null>(null)
  // The plate handles' listeners are bound once, so they call through refs
  // that always point at this render's handlers.
  const onPointerMoveRef = useRef<(e: PointerLike) => void>(() => {})
  const onPointerUpRef = useRef<(e: PointerLike) => void>(() => {})
  const beginWindowResizeRef = useRef<(keys: string[], plateWidth: number, e: PointerLike) => void>(
    () => {},
  )
  const [dragging, setDragging] = useState(false)
  /** The video the pointer is over. Grips belong to what you are pointing at:
      that video's window, or with Alt held, that video itself. Nothing else
      on screen sprouts chrome. */
  const [hoverKey, setHoverKey] = useState<string | null>(null)
  const [feedEditing, setFeedEditing] = useState<string | null>(null)
  const [precisePointer, setPrecisePointer] = useState(false)
  const [feedMode, setFeedMode] = useState(false)

  // Alt — and only Alt — means "act on this one video, not its window". One
  // modifier, one meaning: it selects the target of a drag or resize, and
  // reveals that video's own grips while held.
  useEffect(() => {
    const sync = (e: KeyboardEvent) => setFeedMode(e.altKey)
    const clear = () => setFeedMode(false)
    window.addEventListener('keydown', sync)
    window.addEventListener('keyup', sync)
    // Alt-Tab and friends steal the keyup; never leave the mode stuck on.
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('keydown', sync)
      window.removeEventListener('keyup', sync)
      window.removeEventListener('blur', clear)
    }
  }, [])

  // Anything that is not a finger brings back the resize handles; a finger
  // hides them again. The rule is isPrecisePointer, and it excludes touch
  // rather than listing the devices we happened to think of — see there for
  // why. pointermove included so a hovering mouse counts without needing a
  // click.
  useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      setPrecisePointer(isPrecisePointer(e.pointerType))
    }
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('pointermove', onPointer, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('pointermove', onPointer, true)
    }
  }, [])

  // Keyed by peer id and feed id, both stable across sessions (the peer id is
  // the host's user id, the feed id is the camera's persisted key), so a
  // layout survives reloads and renames.
  const feeds = new Map<string, FeedView>()
  const self = selfId === null ? null : feedOwner(selfId, peers, devices)
  if (selfId !== null && self) {
    for (const feed of media.localFeeds) {
      const key = `${selfId}/${feed.feedId}`
      feeds.set(key, {
        key,
        owner: self.title,
        color: self.color,
        label: feed.label,
        stream: feed.stream,
        speakingId: selfId,
        peerId: null,
        feedId: feed.feedId,
      })
    }
  }
  for (const feed of media.remoteFeeds) {
    const owner = feedOwner(feed.peerId, peers, devices)
    if (!owner) continue // peer already left; feed is on its way out
    const key = `${feed.peerId}/${feed.feedId}`
    feeds.set(key, {
      key,
      owner: owner.title,
      color: owner.color,
      label: feed.label,
      stream: feed.stream,
      speakingId: owner.speakingId,
      peerId: feed.peerId,
      feedId: feed.feedId,
    })
  }

  // Keep the layout in sync with which feeds actually exist right now.
  const known = useRef(new Set<string>())
  useEffect(() => {
    for (const feed of feeds.values()) {
      if (!known.current.has(feed.key)) {
        // A person's other feeds are the default neighbours to snap beneath.
        const siblings = [...feeds.values()]
          .filter((f) => f.owner === feed.owner && f.key !== feed.key)
          .map((f) => f.key)
        layout.ensure(feed.key, siblings)
        known.current.add(feed.key)
      }
    }
    for (const key of [...known.current]) {
      if (!feeds.has(key)) {
        layout.remove(key)
        known.current.delete(key)
      }
    }
  })

  const toLayer = useCallback((clientX: number, clientY: number) => {
    const rect = layerRef.current?.getBoundingClientRect()
    return {
      x: Math.max(0, clientX - (rect?.left ?? 0)),
      y: Math.max(0, clientY - (rect?.top ?? 0)),
    }
  }, [])

  /**
   * Reconcile the plate DOM from current tile geometry, optionally overridden
   * with in-flight gesture values. Imperative so plates track drags live
   * without re-rendering React per pointer move.
   */
  const drawPlates = useCallback(
    (overrides?: Map<string, Geometry>, groupOverrides?: Map<string, string>) => {
      const host = platesRef.current
      if (!host) return
      const rects = new Map<string, Rect>()
      const zOf = new Map<string, number>()
      const groupOf = new Map<string, string>()
      for (const tile of layout.tiles()) {
        const o = overrides?.get(tile.key)
        const w = o?.w ?? tile.w
        rects.set(tile.key, { x: o?.x ?? tile.x, y: o?.y ?? tile.y, w, h: w / TILE_ASPECT })
        zOf.set(tile.key, tile.z)
        groupOf.set(tile.key, groupOverrides?.get(tile.key) ?? tile.group)
      }
      const byGroup = new Map<string, string[]>()
      for (const [key, group] of groupOf) {
        let members = byGroup.get(group)
        if (!members) byGroup.set(group, (members = []))
        members.push(key)
      }
      const chrome = chromeRef.current
      const plates = computePlates(rects, zOf, PLATE_PAD, [...byGroup.values()])
      while (host.children.length > plates.length) host.lastElementChild!.remove()
      while (host.children.length < plates.length) {
        const div = document.createElement('div')
        div.className = 'cluster-plate'
        host.appendChild(div)
      }
      // One resize handle per window. It lives in a layer ABOVE the videos:
      // the plate itself sits behind them, so a handle drawn on the plate
      // would be covered by the very videos it resizes.
      if (chrome) {
        while (chrome.children.length > plates.length) chrome.lastElementChild!.remove()
        while (chrome.children.length < plates.length) {
          const handle = document.createElement('div')
          handle.className = 'plate-resize'
          handle.title = 'Resize this window'
          chrome.appendChild(handle)
        }
      }
      plates.forEach((plate, i) => {
        const el = host.children[i] as HTMLElement
        el.style.left = `${plate.x}px`
        el.style.top = `${plate.y}px`
        el.style.width = `${plate.w}px`
        el.style.height = `${plate.h}px`
        el.style.zIndex = `${plate.z}`
        const handle = chrome?.children[i] as HTMLElement | undefined
        if (!handle) return
        handle.style.left = `${plate.x + plate.w}px`
        handle.style.top = `${plate.y + plate.h}px`
        // Read back by the chrome-layer pointerdown delegate.
        handle.dataset.keys = JSON.stringify(plate.keys)
        handle.dataset.width = String(plate.w)
        handle.dataset.group = groupOf.get(plate.keys[0]) ?? ''
      })
    },
    [layout],
  )

  // Redraw from committed state after every store change / feed change.
  useEffect(() => {
    drawPlates()
  })

  // --- gesture controller ---

  const geometryOf = (keys: string[]): Map<string, Geometry> => {
    const out = new Map<string, Geometry>()
    for (const t of layout.tiles()) {
      if (keys.includes(t.key)) out.set(t.key, { x: t.x, y: t.y, w: t.w })
    }
    return out
  }

  const applyLive = (entries: Map<string, Geometry | { x: number; y: number }>) => {
    for (const [key, geometry] of entries) {
      const el = tileEls.current.get(key)
      if (!el) continue
      el.style.left = `${geometry.x}px`
      el.style.top = `${geometry.y}px`
      if ('w' in geometry) el.style.width = `${geometry.w}px`
    }
    drawPlates(entries as Map<string, Geometry>)
  }

  const restoreFromStore = () => {
    for (const t of layout.tiles()) {
      const el = tileEls.current.get(t.key)
      if (!el) continue
      el.style.left = `${t.x}px`
      el.style.top = `${t.y}px`
      el.style.width = `${t.w}px`
    }
    drawPlates()
  }

  const endGesture = () => {
    const g = gesture.current
    if (g?.mode === 'drag' && g.longPress) clearTimeout(g.longPress)
    gesture.current = null
    setDragging(false)
    setFeedEditing(null)
  }

  const beginDrag = (tile: Tile, kind: 'window' | 'feed', e: React.PointerEvent) => {
    const keys = kind === 'window' ? layout.clusterOf(tile.key) : [tile.key]
    layout.bringToFront(keys)
    setDragging(true)
    if (kind === 'feed') setFeedEditing(tile.key)
    const base = geometryOf(keys)
    const drag: DragGesture = {
      mode: 'drag',
      kind,
      pointerId: e.pointerId,
      grabbedKey: tile.key,
      base,
      grabbedStart: base.get(tile.key) ?? { x: tile.x, y: tile.y },
      startClient: { x: e.clientX, y: e.clientY },
      lastClient: { x: e.clientX, y: e.clientY },
      last: new Map([...base].map(([k, v]) => [k, { x: v.x, y: v.y }])),
      moved: false,
      longPress: null,
    }
    // Touch long-press converts a window drag into feed editing: rearrange
    // or (with a second finger) resize just that video.
    if (e.pointerType === 'touch' && kind === 'window') {
      drag.longPress = setTimeout(() => {
        if (drag.moved || gesture.current !== drag) return
        drag.kind = 'feed'
        drag.base = geometryOf([tile.key])
        drag.last = new Map([[tile.key, { x: tile.x, y: tile.y }]])
        drag.grabbedStart = { x: tile.x, y: tile.y }
        setFeedEditing(tile.key)
        navigator.vibrate?.(30)
      }, LONG_PRESS_MS)
    }
    gesture.current = drag
  }

  const beginPinchFromDrag = (drag: DragGesture, e: React.PointerEvent) => {
    if (drag.longPress) clearTimeout(drag.longPress)
    const keys = drag.kind === 'window' ? [...drag.base.keys()] : [drag.grabbedKey]
    // Continue from wherever the drag has moved things to — no jump.
    const base = new Map<string, Geometry>()
    for (const key of keys) {
      const pos = drag.last.get(key) ?? drag.base.get(key)!
      base.set(key, { x: pos.x, y: pos.y, w: drag.base.get(key)!.w })
    }
    const points = new Map([
      [drag.pointerId, drag.lastClient],
      [e.pointerId, { x: e.clientX, y: e.clientY }],
    ])
    const [a, b] = [...points.values()]
    gesture.current = {
      mode: 'pinch',
      kind: drag.kind,
      base,
      points,
      startDist: Math.hypot(a.x - b.x, a.y - b.y),
      mid0: toLayer((a.x + b.x) / 2, (a.y + b.y) / 2),
      last: new Map(base),
    }
  }

  const onTileDown = (tile: Tile, e: React.PointerEvent) => {
    const g = gesture.current
    if (g?.mode === 'pinch' || g?.mode === 'resize') return
    if (g?.mode === 'drag') {
      if (e.pointerType === 'touch' && !e.isPrimary) {
        e.currentTarget.setPointerCapture(e.pointerId)
        beginPinchFromDrag(g, e)
      }
      return
    }
    if (!e.isPrimary || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    // Alt edits just this video; a plain drag moves the whole window.
    beginDrag(tile, e.altKey ? 'feed' : 'window', e)
  }

  const onGripDown = (tile: Tile, e: React.PointerEvent) => {
    if (gesture.current || !e.isPrimary || e.button !== 0) return
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    beginDrag(tile, 'feed', e)
  }

  /** The corner handle on a video resizes THAT video. For a tile that is a
      window of one the two are the same thing, which is why its handle is the
      one that stays visible. */
  const onFeedResizeDown = (tile: Tile, e: React.PointerEvent) => {
    if (gesture.current || !e.isPrimary) return
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    layout.bringToFront([tile.key])
    setDragging(true)
    setFeedEditing(tile.key)
    const base = geometryOf([tile.key])
    gesture.current = {
      mode: 'resize',
      kind: 'feed',
      pointerId: e.pointerId,
      grabbedKey: tile.key,
      grabbedBaseW: tile.w,
      base,
      anchor: { x: tile.x, y: tile.y },
      startX: e.clientX,
      last: new Map(base),
    }
  }

  /** The handle on a window's plate scales the whole window: every video in
      it, keeping their relative layout, anchored at the window's top-left. */
  const beginWindowResize = (keys: string[], plateWidth: number, e: PointerLike) => {
    if (gesture.current) return
    layout.bringToFront(keys)
    setDragging(true)
    const base = geometryOf(keys)
    if (base.size === 0 || plateWidth <= 0) return
    const rects = [...base.values()]
    gesture.current = {
      mode: 'resize',
      kind: 'window',
      pointerId: e.pointerId,
      // The window has no single grabbed tile; the plate's own width is what
      // the pointer tracks.
      grabbedKey: '',
      grabbedBaseW: plateWidth,
      base,
      anchor: { x: Math.min(...rects.map((r) => r.x)), y: Math.min(...rects.map((r) => r.y)) },
      startX: e.clientX,
      last: new Map(base),
    }
  }

  // Window chrome is drawn imperatively (it must track drags without a
  // re-render), so its handle listens here rather than through React.
  useEffect(() => {
    const host = chromeRef.current
    if (!host) return
    const onDown = (e: PointerEvent) => {
      const handle = (e.target as HTMLElement).closest<HTMLElement>('.plate-resize')
      if (!handle || !e.isPrimary || e.button !== 0) return
      e.preventDefault()
      let keys: string[]
      try {
        keys = JSON.parse(handle.dataset.keys ?? '[]') as string[]
      } catch {
        return // a handle we did not stamp; nothing sane to resize
      }
      const move = (ev: PointerEvent) => onPointerMoveRef.current(ev)
      const up = (ev: PointerEvent) => {
        handle.classList.remove('grabbing')
        handle.removeEventListener('pointermove', move)
        handle.removeEventListener('pointerup', up)
        handle.removeEventListener('pointercancel', up)
        onPointerUpRef.current(ev)
      }
      // The pointer leaves the tile while dragging, so hover alone would
      // hide the grip mid-resize.
      handle.classList.add('grabbing')
      handle.setPointerCapture(e.pointerId)
      handle.addEventListener('pointermove', move)
      handle.addEventListener('pointerup', up)
      handle.addEventListener('pointercancel', up)
      beginWindowResizeRef.current(keys, Number(handle.dataset.width ?? 0), e)
    }
    host.addEventListener('pointerdown', onDown)
    return () => host.removeEventListener('pointerdown', onDown)
  }, [])

  const othersRects = (excluded: Iterable<string>): Rect[] => {
    const excludedSet = new Set(excluded)
    return layout
      .tiles()
      .filter((t) => !excludedSet.has(t.key))
      .map(tileRect)
  }

  const onPointerMove = (e: PointerLike) => {
    const g = gesture.current
    if (!g) return

    if (g.mode === 'pinch' && g.points.has(e.pointerId)) {
      g.points.set(e.pointerId, { x: e.clientX, y: e.clientY })
      const [a, b] = [...g.points.values()]
      const dist = Math.hypot(a.x - b.x, a.y - b.y)
      if (g.startDist <= 0) return
      let factor = dist / g.startDist
      if (g.kind === 'feed') {
        // Snap the single tile's size against its neighbours.
        const base = [...g.base.values()][0]
        const raw = base.w * factor
        const snapped = snapWidth(
          { x: base.x, y: base.y, w: raw, h: raw / TILE_ASPECT },
          othersRects(g.base.keys()),
        )
        factor = snapped / base.w
      }
      const mid = toLayer((a.x + b.x) / 2, (a.y + b.y) / 2)
      const scaled = scaleGroup(g.base, g.mid0, factor, WIDTH_BOUNDS)
      const entries = new Map<string, Geometry>()
      for (const [key, geometry] of scaled) {
        entries.set(key, {
          x: Math.max(0, geometry.x + mid.x - g.mid0.x),
          y: Math.max(0, geometry.y + mid.y - g.mid0.y),
          w: geometry.w,
        })
      }
      g.last = entries
      applyLive(entries)
      return
    }

    if (g.mode === 'drag' && g.pointerId === e.pointerId) {
      g.lastClient = { x: e.clientX, y: e.clientY }
      const dx = e.clientX - g.startClient.x
      const dy = e.clientY - g.startClient.y
      if (!g.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) {
        g.moved = true
        if (g.longPress) {
          clearTimeout(g.longPress)
          g.longPress = null
        }
      }
      if (!g.moved) return
      const grabbedBase = g.base.get(g.grabbedKey)!
      const raw = { x: g.grabbedStart.x + dx, y: g.grabbedStart.y + dy }
      const movingRect = { x: raw.x, y: raw.y, w: grabbedBase.w, h: grabbedBase.w / TILE_ASPECT }
      const snapped = snapRect(movingRect, othersRects(g.base.keys()))
      const adjX = snapped.x - g.grabbedStart.x
      const adjY = snapped.y - g.grabbedStart.y
      const entries = new Map<string, { x: number; y: number }>()
      for (const [key, base] of g.base) {
        entries.set(key, { x: Math.max(0, base.x + adjX), y: Math.max(0, base.y + adjY) })
      }
      g.last = entries
      if (g.kind === 'feed') {
        // Live join preview: show the plate this feed WOULD join on drop,
        // using the same target logic placeTile applies — WYSIWYG grouping.
        const pos = entries.get(g.grabbedKey)!
        const rect = { x: pos.x, y: pos.y, w: grabbedBase.w, h: grabbedBase.w / TILE_ASPECT }
        const target = joinTargetGroup(rect, layout.tiles(), new Set([g.grabbedKey]))
        for (const [key, geometry] of entries) {
          const el = tileEls.current.get(key)
          if (el) {
            el.style.left = `${geometry.x}px`
            el.style.top = `${geometry.y}px`
          }
        }
        drawPlates(
          new Map([[g.grabbedKey, { ...pos, w: grabbedBase.w }]]),
          new Map([[g.grabbedKey, target ?? `preview-solo:${g.grabbedKey}`]]),
        )
        return
      }
      // Window drag: preview an edge-snap merge (flush contact joins on
      // drop; overlapping just nests, so no preview for that).
      for (const [key, geometry] of entries) {
        const el = tileEls.current.get(key)
        if (el) {
          el.style.left = `${geometry.x}px`
          el.style.top = `${geometry.y}px`
        }
      }
      const draggedRects = [...entries].map(([key, pos]) => {
        const w = g.base.get(key)!.w
        return { key, rect: { x: pos.x, y: pos.y, w, h: w / TILE_ASPECT } }
      })
      const mergeTarget = windowJoinTarget(draggedRects, layout.tiles())
      const geometryOverrides = new Map(
        [...entries].map(([key, pos]) => [key, { ...pos, w: g.base.get(key)!.w }]),
      )
      drawPlates(
        geometryOverrides,
        mergeTarget !== null
          ? new Map([...entries.keys()].map((key) => [key, mergeTarget]))
          : undefined,
      )
      return
    }

    if (g.mode === 'resize' && g.pointerId === e.pointerId) {
      const raw = g.grabbedBaseW + (e.clientX - g.startX)
      let factor = Math.max(0.05, raw / g.grabbedBaseW)
      if (g.kind === 'feed') {
        const base = g.base.get(g.grabbedKey)!
        const snapped = snapWidth(
          {
            x: base.x,
            y: base.y,
            w: Math.min(MAX_TILE_W, Math.max(MIN_TILE_W, raw)),
            h: raw / TILE_ASPECT,
          },
          othersRects(g.base.keys()),
        )
        factor = snapped / base.w
      }
      const entries = scaleGroup(g.base, g.anchor, factor, WIDTH_BOUNDS)
      g.last = entries
      applyLive(entries)
    }
  }

  const onPointerUp = (e: PointerLike) => {
    const g = gesture.current
    if (!g) return
    const cancelled = e.type === 'pointercancel'

    if (g.mode === 'pinch' && g.points.has(e.pointerId)) {
      endGesture()
      if (cancelled) restoreFromStore()
      else layout.moveMany([...g.last].map(([key, r]) => ({ key, ...r })))
      return
    }
    if ((g.mode === 'drag' || g.mode === 'resize') && g.pointerId === e.pointerId) {
      const wasMoved = g.mode === 'resize' || g.moved
      endGesture()
      if (cancelled || !wasMoved) {
        restoreFromStore()
        return
      }
      if (g.mode === 'drag') {
        if (g.kind === 'feed') {
          const pos = g.last.get(g.grabbedKey)!
          layout.placeTile(g.grabbedKey, pos.x, pos.y)
        } else {
          // Flush edge contact merges windows; overlap nests (placeWindow).
          layout.placeWindow([...g.last].map(([key, pos]) => ({ key, ...pos })))
        }
      } else {
        layout.moveMany([...g.last].map(([key, r]) => ({ key, ...r })))
      }
    }
  }

  useEffect(() => {
    onPointerMoveRef.current = onPointerMove
    onPointerUpRef.current = onPointerUp
    beginWindowResizeRef.current = beginWindowResize
  })

  // Only the window under the pointer shows its grip — and not while Alt has
  // handed the pointer to a single video inside it.
  const hoverGroup = hoverKey
    ? (tiles.find((t) => t.key === hoverKey)?.group ?? null)
    : null
  useEffect(() => {
    const chrome = chromeRef.current
    if (!chrome) return
    const shown = feedMode ? null : hoverGroup
    for (const handle of chrome.children) {
      handle.classList.toggle('hot', (handle as HTMLElement).dataset.group === shown)
    }
  })

  const live = tiles.filter((t) => feeds.has(t.key))
  // A tile alone in its window has no plate, so its own handle is the
  // window's handle and stays available.
  const solo = soloKeys(live)

  // One line for the whole room, and a flag per tile. Recomputed only when the
  // stats snapshot changes — mediaSession refreshes it once a second, so this
  // is nowhere near the per-frame path React must be kept out of.
  const verdict = useMemo(
    () => classifyVideo(media.video, (peerId) => feedOwner(peerId, peers, devices)?.title ?? 'They'),
    [media.video, peers, devices],
  )
  // Trouble has to last before a tile says so (dndtable#93, owner: "delay by like 3
  // seconds. all instances were very temporary"). The map lives across renders
  // because the settle is about elapsed time, not about this snapshot; the
  // memo re-runs when mediaSession refreshes stats, once a second.
  const poorSinceRef = useRef<Map<string, number>>(new Map())
  const poorPeers = useMemo(() => {
    const ids = new Set<string>()
    for (const [peerId, health] of media.video) {
      if (isPoorVideo(health.down)) ids.add(peerId)
    }
    // `performance.now()`, not `Date.now()`: this is elapsed time, and a
    // monotonic clock cannot be moved by an NTP step or a user changing their
    // system time — either of which would otherwise hide a warning or fire one.
    // It is also the clock the browser harness leaves running while it pins the
    // wall clock, which is what makes this reachable from a test at all.
    const sustained = sustainedPoor(poorSinceRef.current, ids, performance.now(), settleMs)
    // A peer the watchdog gave up on skips the settle entirely. The delay
    // exists so a badge does not fire on one bad second (dndtable#93); this peer has
    // already failed for four full replacement rounds — roughly 24 seconds —
    // and waiting three more says nothing new. It also produces NO stats, so it
    // never reaches `isPoorVideo` at all: without this the tile stays blank
    // with nothing to explain it, which is the whole of dndtable#298.
    for (const peerId of media.unreachable) sustained.add(peerId)
    return sustained
  }, [media.video, media.unreachable, settleMs])

  const layerClasses = [
    'video-layer',
    precisePointer ? 'precise-active' : '',
    feedMode ? 'feed-mode' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={layerClasses} ref={layerRef}>
      <div
        className="plate-layer"
        ref={platesRef}
        style={{ '--plate-alpha': dragging ? 1 : plateOpacity } as React.CSSProperties}
      />
      <div className="window-chrome-layer" ref={chromeRef} />
      {verdict.fault !== 'ok' && verdict.fault !== 'their-connection' && (
        // Faults that are not about one tile get one line, always visible
        // rather than behind a hover or a panel: a person who has to go looking
        // for this has already given up on it.
        <div className="video-verdict" role="status">
          {verdict.message}
        </div>
      )}
      {live.map((tile) => (
        <TileView
          key={tile.key}
          tile={tile}
          feed={feeds.get(tile.key)!}
          speaking={media.speaking}
          editing={feedEditing === tile.key}
          solo={solo.has(tile.key)}
          hot={hoverKey === tile.key}
          poor={feeds.get(tile.key)?.peerId !== null && poorPeers.has(feeds.get(tile.key)!.peerId!)}
          poorReason={
            // "This peer could not connect" and "the room is broken" are
            // different problems and a person needs to know which. The health
            // verdict already separates your-connection from their-connection;
            // an unreachable peer is the sharpest case of theirs, and it says
            // so instead of borrowing "breaking up", which would be false — it
            // is not breaking up, it never arrived.
            media.unreachable.has(feeds.get(tile.key)?.peerId ?? '')
              ? 'Could not connect to this person. The rest of the room is unaffected.'
              : verdict.peers.includes(feeds.get(tile.key)?.peerId ?? '')
                ? verdict.message
                : ''
          }
          onHover={setHoverKey}
          reportViewSize={reportViewSize}
          tileEls={tileEls}
          onTileDown={onTileDown}
          onGripDown={onGripDown}
          onResizeDown={onFeedResizeDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        />
      ))}
    </div>
  )
}

interface TileProps {
  tile: Tile
  feed: FeedView
  speaking: Set<string>
  editing: boolean
  /** The only video in its window: its handle resizes the window. */
  solo: boolean
  /** The pointer is on this video, so chrome may show here (and only here). */
  hot: boolean
  /** This peer's picture is bad enough to notice (dndtable#83). */
  poor: boolean
  /** Why, in plain words — empty when the verdict is not about this tile. */
  poorReason: string
  onHover: (key: string | null) => void
  reportViewSize: (peerId: string, feedId: string, width: number) => void
  tileEls: React.MutableRefObject<Map<string, HTMLDivElement>>
  onTileDown: (tile: Tile, e: React.PointerEvent) => void
  onGripDown: (tile: Tile, e: React.PointerEvent) => void
  onResizeDown: (tile: Tile, e: React.PointerEvent) => void
  onPointerMove: (e: React.PointerEvent) => void
  onPointerUp: (e: React.PointerEvent) => void
}

function TileView({
  tile,
  feed,
  speaking,
  editing,
  solo,
  hot,
  poor,
  poorReason,
  onHover,
  reportViewSize,
  tileEls,
  onTileDown,
  onGripDown,
  onResizeDown,
  onPointerMove,
  onPointerUp,
}: TileProps) {
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = rootRef.current
    if (el) tileEls.current.set(tile.key, el)
    return () => {
      tileEls.current.delete(tile.key)
    }
  }, [tile.key, tileEls])

  // Tell the sender how large we render this feed, so it can downscale.
  useEffect(() => {
    const el = rootRef.current
    if (!el || feed.peerId === null) return
    const peerId = feed.peerId
    let timer: ReturnType<typeof setTimeout> | null = null
    const report = () => {
      const width = Math.round(el.clientWidth * (window.devicePixelRatio || 1))
      if (width > 0) reportViewSize(peerId, feed.feedId, width)
    }
    const observer = new ResizeObserver(() => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(report, 300) // settle before renegotiating bitrate
    })
    observer.observe(el)
    report()
    return () => {
      observer.disconnect()
      if (timer) clearTimeout(timer)
    }
  }, [feed.peerId, feed.feedId, reportViewSize])

  return (
    <div
      ref={rootRef}
      className={`tile ${editing ? 'feed-editing' : ''} ${solo ? 'solo' : ''} ${hot ? 'hot' : ''}`}
      data-tile-key={tile.key}
      // Hover is a precise-pointer notion; a finger "entering" a tile is a
      // press, and touch gets its chrome from gestures instead.
      onPointerEnter={(e) => {
        if (e.pointerType !== 'touch') onHover(tile.key)
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'touch') onHover(null)
      }}
      style={{
        left: tile.x,
        top: tile.y,
        width: tile.w,
        zIndex: tile.z,
        aspectRatio: `${TILE_ASPECT}`,
      }}
      title={feed.peerId === null ? feed.label : undefined}
      onPointerDown={(e) => onTileDown(tile, e)}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      // Android fires contextmenu on long-press, which would break the
      // long-press feed-editing gesture.
      onContextMenu={(e) => e.preventDefault()}
    >
      <video
        autoPlay
        playsInline
        muted
        ref={(el) => {
          if (el && el.srcObject !== feed.stream) el.srcObject = feed.stream
        }}
      />
      {/* Always mounted, faded by state: mounting on the speaking flag made
          the badge pop in and out with every pause in a sentence. */}
      <div className={`tile-name ${speaking.has(feed.speakingId) ? 'speaking' : ''}`}>
        <span className="dot" style={{ background: feed.color }} />
        <span className="feed-label">{feed.owner}</span>
      </div>
      {poor && (
        // Never hover-only: on a tablet there is no hover, and this is the one
        // piece of chrome whose whole job is to be noticed without looking.
        // Icon only, no words (dndtable#93, owner: "The text warning is unnecessary, a
        // small icon in one corner of the stream is well enough"). The pill of
        // text was wide enough to cover controls on a phone, which is
        // dndtable's first-class phone viewport being broken in its owner's hands.
        //
        // The words stay as the accessible name rather than disappearing: a
        // `role="status"` with nothing to announce tells a screen reader
        // nothing, and "small on screen" is not a reason to be silent to
        // someone who cannot see the screen at all.
        //
        // THE NAME IS THE REASON, which is what the paragraph above always
        // claimed and the code did not do: `aria-label` was the constant
        // "Breaking up" while only `title` carried the reason. So someone who
        // cannot see the screen heard the same three words for a peer breaking
        // up, for their own connection failing, and for a peer that never
        // connected at all — three different problems with three different
        // responses. Found by dndtable#298 needing to say a fourth thing.
        <div
          className="tile-health"
          role="status"
          aria-label={poorReason || 'Breaking up'}
          title={poorReason || 'Breaking up'}
        >
          <span aria-hidden="true">▲</span>
        </div>
      )}
      <div
        className="tile-grip"
        title="Drag to move only this video (long-press the video on touch)"
        onPointerDown={(e) => onGripDown(tile, e)}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        ⠿
      </div>
      <div
        className="tile-resize"
        title={solo ? 'Resize this window' : 'Resize just this video'}
        onPointerDown={(e) => onResizeDown(tile, e)}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      />
    </div>
  )
}
