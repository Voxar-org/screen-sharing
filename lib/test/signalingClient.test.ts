import { describe, expect, test } from 'vitest'
import { WIRE_VERSION, type ClientMessage, type ServerPacket } from '@screen-sharing/protocol'
import { reconnectDelay } from '../src/reconnect.js'
import { SignalingClient } from '../src/signalingClient.js'
import type { SocketLike } from '../src/socket.js'

// The client half of the signaling connection, driven through a scripted
// socket. What it owes the rest of the lib: a roster it can trust, every rtc
// payload in arrival order, and a connection that comes back by itself after
// anything except a refusal that will only repeat.

class FakeSocket implements SocketLike {
  readyState = 0
  sent: ClientMessage[] = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((raw: string) => void) | null = null
  onclose: (() => void) | null = null
  constructor(readonly url: string) {}
  send(raw: string) {
    this.sent.push(JSON.parse(raw))
  }
  close() {
    this.closed = true
    this.readyState = 3
  }
  // --- test controls ---
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  deliver(packet: ServerPacket | Record<string, unknown> | string) {
    this.onmessage?.(typeof packet === 'string' ? packet : JSON.stringify(packet))
  }
  drop() {
    this.readyState = 3
    this.onclose?.()
  }
}

function harness(options: { token?: () => Promise<string> } = {}) {
  const sockets: FakeSocket[] = []
  const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = []
  let tokens = 0
  const client = new SignalingClient({
    url: 'wss://signal.example/ws',
    token: options.token ?? (async () => `token-${++tokens}`),
    room: 'r1',
    connect: (url) => {
      const socket = new FakeSocket(url)
      sockets.push(socket)
      return socket
    },
    schedule: (fn, ms) => {
      const timer = { fn, ms, cancelled: false }
      timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    },
  })
  const latest = () => sockets[sockets.length - 1]
  /** Run the newest pending timer, as if its delay had passed. */
  const fire = async () => {
    const timer = timers.filter((t) => !t.cancelled).pop()
    if (!timer) throw new Error('no timer pending')
    timer.cancelled = true
    timer.fn()
    await flush()
  }
  return { client, sockets, timers, latest, fire }
}

/** Let the token promise and its continuation run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const init = (over: Partial<Extract<ServerPacket, { t: 'init' }>> = {}): ServerPacket => ({
  t: 'init',
  selfId: 'ann',
  room: 'r1',
  peers: [{ id: 'ann', name: 'Ann' }, { id: 'bob' }],
  devices: [],
  iceServers: [{ urls: ['stun:x'] }],
  wire: WIRE_VERSION,
  ...over,
})

async function joined(options?: Parameters<typeof harness>[0]) {
  const h = harness(options)
  h.client.start()
  await flush()
  h.latest().open()
  h.latest().deliver(init())
  return h
}

describe('joining', () => {
  test('opens the socket and joins with a token and the room', async () => {
    const h = harness()
    h.client.start()
    expect(h.client.getSnapshot().status).toBe('connecting')
    await flush()
    expect(h.latest().url).toBe('wss://signal.example/ws')
    h.latest().open()
    expect(h.latest().sent).toEqual([{ t: 'join', token: 'token-1', room: 'r1' }])
  })

  test('a token that names the room needs no room from us', async () => {
    const sockets: FakeSocket[] = []
    const client = new SignalingClient({
      url: 'wss://x/ws',
      token: async () => 't',
      connect: (url) => {
        const socket = new FakeSocket(url)
        sockets.push(socket)
        return socket
      },
    })
    client.start()
    await flush()
    sockets[0].open()
    expect(sockets[0].sent).toEqual([{ t: 'join', token: 't' }])
    client.stop()
  })

  test('the init becomes the snapshot', async () => {
    const { client } = await joined()
    expect(client.getSnapshot()).toMatchObject({
      status: 'joined',
      selfId: 'ann',
      room: 'r1',
      peers: [{ id: 'ann', name: 'Ann' }, { id: 'bob' }],
      initialPeers: ['ann', 'bob'],
      iceServers: [{ urls: ['stun:x'] }],
      error: null,
    })
  })

  test('a server speaking an incompatible protocol is refused once, legibly, for good', async () => {
    const h = harness()
    h.client.start()
    await flush()
    h.latest().open()
    h.latest().deliver(init({ wire: '99.0.0' }))
    expect(h.client.getSnapshot().status).toBe('error')
    expect(h.client.getSnapshot().error).toMatch(/99\.0\.0/)
    h.latest().drop()
    expect(h.timers.filter((t) => !t.cancelled)).toEqual([])
  })
})

describe('staying connected', () => {
  test('a drop reconnects with backoff, and with a fresh token', async () => {
    const h = await joined()
    h.latest().drop()
    expect(h.client.getSnapshot().status).toBe('reconnecting')
    expect(h.timers[0].ms).toBe(reconnectDelay(0))
    await h.fire()
    expect(h.sockets).toHaveLength(2)
    h.latest().open()
    expect(h.latest().sent).toEqual([{ t: 'join', token: 'token-2', room: 'r1' }])
  })

  test('backoff grows while failing and starts over after a successful join', async () => {
    const h = await joined()
    h.latest().drop()
    await h.fire()
    h.latest().drop()
    expect(h.timers[1].ms).toBe(reconnectDelay(1))
    await h.fire()
    h.latest().open()
    h.latest().deliver(init())
    h.latest().drop()
    expect(h.timers[2].ms).toBe(reconnectDelay(0))
  })

  test('the roster of the first join is kept; a rejoin refreshes the rest', async () => {
    // initialPeers is who MediaSession greets at start. A rejoin must not hand
    // it a new list, or it would greet — and so interrupt — everyone again.
    const h = await joined()
    h.latest().drop()
    await h.fire()
    h.latest().open()
    h.latest().deliver(init({ peers: [{ id: 'ann' }, { id: 'carl' }], iceServers: [{ urls: ['stun:y'] }] }))
    expect(h.client.getSnapshot()).toMatchObject({
      initialPeers: ['ann', 'bob'],
      peers: [{ id: 'ann' }, { id: 'carl' }],
      iceServers: [{ urls: ['stun:y'] }],
    })
  })

  test('a refusal that will only repeat stops the client', async () => {
    const h = harness()
    h.client.start()
    await flush()
    h.latest().open()
    h.latest().deliver({ t: 'error', message: 'token refused', code: 'unauthenticated' })
    h.latest().drop()
    expect(h.client.getSnapshot()).toMatchObject({
      status: 'error',
      error: 'token refused',
      errorCode: 'unauthenticated',
    })
    expect(h.timers.filter((t) => !t.cancelled)).toEqual([])
  })

  test('a throttle is waited out, not treated as final', async () => {
    const h = harness()
    h.client.start()
    await flush()
    h.latest().open()
    h.latest().deliver({ t: 'error', message: 'slow down', code: 'rate-limited' })
    h.latest().drop()
    expect(h.client.getSnapshot().status).toBe('reconnecting')
    expect(h.timers.filter((t) => !t.cancelled)).toHaveLength(1)
  })

  test('a host token endpoint that fails is retried like a dropped socket', async () => {
    let calls = 0
    const h = harness({
      token: async () => {
        calls += 1
        if (calls === 1) throw new Error('host down')
        return 'ok'
      },
    })
    h.client.start()
    await flush()
    expect(h.sockets).toHaveLength(0)
    expect(h.client.getSnapshot().status).toBe('reconnecting')
    await h.fire()
    h.latest().open()
    expect(h.latest().sent).toEqual([{ t: 'join', token: 'ok', room: 'r1' }])
  })
})

describe('events', () => {
  test('peers arriving, changing and leaving keep the roster true', async () => {
    const h = await joined()
    h.latest().deliver({ t: 'peer', peer: { id: 'carl', name: 'Carl' } })
    h.latest().deliver({ t: 'peer', peer: { id: 'bob', name: 'Robert' } })
    h.latest().deliver({ t: 'leave', id: 'ann' })
    expect(h.client.getSnapshot().peers).toEqual([{ id: 'bob', name: 'Robert' }, { id: 'carl', name: 'Carl' }])
  })

  test('devices come, change and go', async () => {
    const h = await joined()
    const device = { id: 'device:1', ownerId: 'ann', label: 'iPhone', online: true }
    h.latest().deliver({ t: 'device', device })
    h.latest().deliver({ t: 'device', device: { ...device, online: false } })
    expect(h.client.getSnapshot().devices).toEqual([{ ...device, online: false }])
    h.latest().deliver({ t: 'device-gone', id: 'device:1' })
    expect(h.client.getSnapshot().devices).toEqual([])
  })

  test('rtc payloads reach every handler, in order, until unsubscribed', async () => {
    const h = await joined()
    const seen: unknown[] = []
    const off = h.client.onRtc((from, data) => seen.push([from, data]))
    h.latest().deliver({ t: 'rtc', from: 'bob', data: { kind: 'hello' } })
    h.latest().deliver({ t: 'rtc', from: 'bob', data: { kind: 'ice' } })
    off()
    h.latest().deliver({ t: 'rtc', from: 'bob', data: { kind: 'bye' } })
    expect(seen).toEqual([
      ['bob', { kind: 'hello' }],
      ['bob', { kind: 'ice' }],
    ])
  })

  test('subscribers hear about changes', async () => {
    const h = await joined()
    let calls = 0
    h.client.subscribe(() => calls++)
    h.latest().deliver({ t: 'peer', peer: { id: 'carl' } })
    expect(calls).toBe(1)
  })

  test('a malformed frame is ignored', async () => {
    const h = await joined()
    h.latest().deliver('{nope')
    expect(h.client.getSnapshot().status).toBe('joined')
  })

  test('a pairing code is kept until cleared', async () => {
    const h = await joined()
    h.client.requestDevicePairing()
    expect(h.latest().sent.at(-1)).toEqual({ t: 'device-pair' })
    h.latest().deliver({ t: 'device-token', token: 'code', expiresAt: 5 })
    expect(h.client.getSnapshot().deviceToken).toEqual({ token: 'code', expiresAt: 5 })
    h.client.clearDeviceToken()
    expect(h.client.getSnapshot().deviceToken).toBeNull()
  })

  test('revoking a device asks the server', async () => {
    const h = await joined()
    h.client.revokeDevice('device:1')
    expect(h.latest().sent.at(-1)).toEqual({ t: 'device-revoke', id: 'device:1' })
  })
})

describe('sending and stopping', () => {
  test('nothing is sent on a socket that is not open', async () => {
    const h = await joined()
    h.latest().drop()
    h.client.send({ t: 'rtc', to: 'bob', data: { kind: 'hello' } })
    expect(h.latest().sent.filter((m) => m.t === 'rtc')).toEqual([])
  })

  test('leave says goodbye before closing, and does not come back', async () => {
    const h = await joined()
    h.client.leave()
    expect(h.latest().sent.at(-1)).toEqual({ t: 'leave' })
    expect(h.latest().closed).toBe(true)
    h.latest().drop()
    expect(h.timers.filter((t) => !t.cancelled)).toEqual([])
  })

  test('stop while the socket is still connecting closes it once it opens', async () => {
    // Closing a CONNECTING socket makes browsers log a warning on every
    // StrictMode double-mount; letting it open and closing it then does not.
    const h = harness()
    h.client.start()
    await flush()
    const socket = h.latest()
    h.client.stop()
    expect(socket.closed).toBe(false)
    socket.open()
    expect(socket.closed).toBe(true)
    expect(socket.sent).toEqual([])
  })

  test('stop before the token arrives opens nothing', async () => {
    const h = harness()
    h.client.start()
    h.client.stop()
    await flush()
    expect(h.sockets).toEqual([])
  })
})
