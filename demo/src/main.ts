/**
 * The whole client side of an integration, in plain TypeScript: no framework,
 * nothing but the lib's public API. Everything about the call — signaling,
 * reconnects, the mesh, playing remote voices — is the lib's; the page only
 * draws the snapshot and wires four buttons.
 */
import { Call, type CallSnapshot } from '@screen-sharing/lib'

const app = document.getElementById('app')!

interface User {
  id: string
  name: string
}

async function me(): Promise<User | null> {
  return (await (await fetch('/api/me')).json()) as User | null
}

/** A DOM element with properties and children; the demo's only helper. */
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  Object.assign(node, props)
  node.append(...children)
  return node
}

/** Step 1 belongs to the host site: who you are. */
function showLogin() {
  const name = el('input', { required: true, placeholder: 'Ann' })
  const form = el('form', {}, el('label', {}, 'Your name', name), el('button', { type: 'submit' }, 'Sign in'))
  form.onsubmit = async (e) => {
    e.preventDefault()
    await fetch('/api/login', { method: 'POST', body: JSON.stringify({ name: name.value }) })
    void start()
  }
  app.replaceChildren(el('h1', {}, 'screen-sharing demo'), el('p', {}, 'A stand-in for your site\'s sign-in.'), form)
}

function showRoomPicker(user: User) {
  const room = el('input', { required: true, value: 'demo', pattern: '[A-Za-z0-9._\\-]{1,64}' })
  const form = el('form', {}, el('label', {}, 'Room', room), el('button', { type: 'submit' }, 'Join'))
  form.onsubmit = (e) => {
    e.preventDefault()
    showCall(user, room.value)
  }
  app.replaceChildren(el('h1', {}, `Hello, ${user.name}`), form)
}

/** Step 2 is the lib: one Call, rendered from its snapshot. */
function showCall(user: User, room: string) {
  const call = new Call({
    url: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`,
    // No room here: the host pinned it in the token, and the token is all the
    // server goes by. Asked before every connection attempt, so a reconnect
    // after the token expired gets a fresh one from the host.
    token: async () => {
      const res = await fetch(`/api/call-token?room=${encodeURIComponent(room)}`)
      if (!res.ok) throw new Error(`token: ${res.status}`)
      return ((await res.json()) as { token: string }).token
    },
  })

  const mute = el('button', {}, 'Mute')
  const camera = el('button', {}, 'Camera on')
  const leave = el('button', {}, 'Leave')
  const status = el('span', { className: 'status' })
  const people = el('div', { className: 'people' })
  const grid = el('div', { className: 'grid' })
  const problem = el('p', { className: 'error' })
  app.replaceChildren(el('h1', {}, room), el('div', { className: 'bar' }, mute, camera, leave, status), people, problem, grid)

  mute.onclick = () => call.toggleMute()
  camera.onclick = () => {
    const { media } = call.getSnapshot()
    if (media.localFeeds.length > 0) {
      for (const feed of media.localFeeds) call.disableCamera(feed.deviceId)
    } else {
      // '' asks for any camera, which is what a one-button demo wants.
      call.enableCamera(media.cameras[0]?.deviceId ?? '')
    }
  }
  leave.onclick = () => {
    call.leave()
    showRoomPicker(user)
  }

  /** Video elements keyed by peer and feed, kept across renders: recreating
   *  one restarts its playback. */
  const tiles = new Map<string, { figure: HTMLElement; video: HTMLVideoElement; observer?: ResizeObserver }>()

  const render = (snapshot: CallSnapshot) => {
    const { connection, media } = snapshot
    status.textContent = connection.status
    problem.textContent = connection.error ?? (media.status === 'error' ? 'Microphone unavailable.' : '')
    mute.textContent = media.muted ? 'Unmute' : 'Mute'
    mute.disabled = media.status !== 'on'
    camera.textContent = media.localFeeds.length > 0 ? 'Camera off' : 'Camera on'
    camera.disabled = media.status !== 'on'

    const nameOf = (id: string) => {
      const peer = connection.peers.find((p) => p.id === id)
      if (peer) return peer.name ?? peer.id
      const device = connection.devices.find((d) => d.id === id)
      return device ? device.label : id
    }
    people.replaceChildren(
      ...connection.peers.map((peer) =>
        el('span', { className: media.speaking.has(peer.id) ? 'speaking' : '' }, nameOf(peer.id) + (peer.id === connection.selfId ? ' (you)' : '')),
      ),
    )

    const feeds = [
      ...media.localFeeds.map((f) => ({ key: `self/${f.feedId}`, peerId: null, feedId: f.feedId, stream: f.stream, label: `${user.name} (you)` })),
      ...media.remoteFeeds.map((f) => ({ key: `${f.peerId}/${f.feedId}`, peerId: f.peerId, feedId: f.feedId, stream: f.stream, label: nameOf(f.peerId) })),
    ]
    const live = new Set(feeds.map((f) => f.key))
    for (const [key, tile] of tiles) {
      if (live.has(key)) continue
      tile.observer?.disconnect()
      tile.figure.remove()
      tiles.delete(key)
    }
    for (const feed of feeds) {
      let tile = tiles.get(feed.key)
      if (!tile) {
        // Muted: voices play through the call's own <audio> elements, never
        // through video elements and never through WebAudio.
        const video = el('video', { autoplay: true, playsInline: true, muted: true })
        const figure = el('figure', {}, video, el('figcaption', {}, feed.label))
        tile = { figure, video }
        if (feed.peerId !== null) {
          // Tell the sender how large this renders, so it can scale its encode.
          const peerId = feed.peerId
          tile.observer = new ResizeObserver(() => {
            call.reportViewSize(peerId, feed.feedId, Math.round(video.clientWidth * devicePixelRatio))
          })
          tile.observer.observe(video)
        }
        tiles.set(feed.key, tile)
        grid.append(figure)
      }
      if (tile.video.srcObject !== feed.stream) tile.video.srcObject = feed.stream
    }
  }

  call.subscribe(() => render(call.getSnapshot()))
  call.start()
  render(call.getSnapshot())
}

async function start() {
  const user = await me()
  if (user) showRoomPicker(user)
  else showLogin()
}

void start()
