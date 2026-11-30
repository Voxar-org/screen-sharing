import { describe, expect, test } from 'vitest'
import { WIRE_VERSION, type DevicePacket } from '@screen-sharing/protocol'
import { DeviceLink, credStorageKey, type LinkEvents } from '../src/deviceLink.js'
import type { SocketLike } from '../src/socket.js'

class FakeSocket implements SocketLike {
  readyState = 0
  sent: unknown[] = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((raw: string) => void) | null = null
  onclose: (() => void) | null = null

  send(raw: string) {
    // A browser WebSocket throws on send() unless it is open.
    if (this.readyState !== 1) throw new Error('InvalidStateError: still connecting')
    this.sent.push(JSON.parse(raw))
  }
  close() {
    this.closed = true
    this.readyState = 3
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  receive(packet: DevicePacket) {
    this.onmessage?.(JSON.stringify(packet))
  }
  serverClose() {
    this.readyState = 3
    this.onclose?.()
  }
}

class MemoryStorage {
  private map = new Map<string, string>()
  getItem(key: string) {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.map.set(key, value)
  }
  removeItem(key: string) {
    this.map.delete(key)
  }
}

interface Harness {
  link: DeviceLink
  sockets: FakeSocket[]
  storage: MemoryStorage
  states: string[]
  inits: unknown[]
  paired: string[]
  peers: string[]
  left: string[]
  rtc: Array<{ from: string; data: unknown }>
  pending: Array<{ fn: () => void; ms: number }>
}

function makeLink(opts: { token?: string; deviceId?: string; storage?: MemoryStorage }): Harness {
  const h: Harness = {
    link: null as unknown as DeviceLink,
    sockets: [],
    storage: opts.storage ?? new MemoryStorage(),
    states: [],
    inits: [],
    paired: [],
    peers: [],
    left: [],
    rtc: [],
    pending: [],
  }
  const events: LinkEvents = {
    onState: (state) => h.states.push(state),
    onPaired: (deviceId) => h.paired.push(deviceId),
    onInit: (init) => h.inits.push(init),
    onPeer: (id) => h.peers.push(id),
    onLeave: (id) => h.left.push(id),
    onRtc: (from, data) => h.rtc.push({ from, data }),
  }
  h.link = new DeviceLink(
    {
      connect: () => {
        const socket = new FakeSocket()
        h.sockets.push(socket)
        return socket
      },
      storage: h.storage,
      label: 'Test phone',
      schedule: (fn, ms) => {
        const job = { fn, ms }
        h.pending.push(job)
        return () => h.pending.splice(h.pending.indexOf(job), 1)
      },
    },
    events,
    { token: opts.token ?? null, deviceId: opts.deviceId ?? null },
  )
  return h
}

const init: DevicePacket = {
  t: 'device-init',
  deviceId: 'd1',
  ownerId: 'p1',
  peers: ['p1', 'p2'],
  iceServers: [{ urls: ['stun:stun.example:3478'] }],
  wire: WIRE_VERSION,
}

describe('DeviceLink pairing', () => {
  test('with a fresh token it claims, stores the credential, and goes online', () => {
    const h = makeLink({ token: 'tok' })
    h.link.start()
    const socket = h.sockets[0]
    socket.open()
    expect(socket.sent).toEqual([{ t: 'device-claim', token: 'tok', label: 'Test phone' }])
    socket.receive({ t: 'device-paired', deviceId: 'd1', secret: 's3cret' })
    expect(h.paired).toEqual(['d1'])
    expect(JSON.parse(h.storage.getItem(credStorageKey('d1'))!)).toEqual({
      deviceId: 'd1',
      secret: 's3cret',
    })
    socket.receive(init)
    expect(h.states.at(-1)).toBe('online')
    // The ICE servers ride along: a remote camera needs the relay as much as a
    // person does, and only the server can mint its credentials.
    expect(h.inits).toEqual([
      {
        deviceId: 'd1',
        ownerId: 'p1',
        peers: ['p1', 'p2'],
        iceServers: [{ urls: ['stun:stun.example:3478'] }],
      },
    ])
  })

  test('with a stored credential it authenticates', () => {
    const storage = new MemoryStorage()
    storage.setItem(credStorageKey('d1'), JSON.stringify({ deviceId: 'd1', secret: 's3cret' }))
    const h = makeLink({ deviceId: 'd1', storage })
    h.link.start()
    h.sockets[0].open()
    expect(h.sockets[0].sent).toEqual([{ t: 'device-auth', deviceId: 'd1', secret: 's3cret' }])
  })

  test('a server error packet means rejected: credential cleared, no reconnect', () => {
    const storage = new MemoryStorage()
    storage.setItem(credStorageKey('d1'), JSON.stringify({ deviceId: 'd1', secret: 'old' }))
    const h = makeLink({ deviceId: 'd1', storage })
    h.link.start()
    h.sockets[0].open()
    h.sockets[0].receive({
      t: 'error',
      message: 'pairing revoked or expired',
      code: 'pairing-revoked',
    })
    h.sockets[0].serverClose()
    expect(h.states.at(-1)).toBe('rejected')
    expect(h.storage.getItem(credStorageKey('d1'))).toBeNull()
    expect(h.pending).toEqual([])
  })

  test('opened in another tab: this one stops, and the pairing survives for that one', () => {
    // The pairing is fine; another page holding it took the seat. Clearing the
    // credential would unpair the phone under the tab that is now live, and
    // reconnecting would take the seat back, round and round.
    const storage = new MemoryStorage()
    storage.setItem(credStorageKey('d1'), JSON.stringify({ deviceId: 'd1', secret: 's3cret' }))
    const h = makeLink({ deviceId: 'd1', storage })
    h.link.start()
    h.sockets[0].open()
    h.sockets[0].receive(init)
    h.sockets[0].receive({ t: 'error', message: 'opened elsewhere', code: 'seat-taken' })
    h.sockets[0].serverClose()
    expect(h.states.at(-1)).toBe('displaced')
    expect(h.storage.getItem(credStorageKey('d1'))).not.toBeNull()
    expect(h.pending).toEqual([])
  })

  test('a server speaking an incompatible protocol is refused without forgetting the pairing', () => {
    // A version mismatch is a deploy in progress or a stale page, not a spent
    // pairing: the credential must survive it, or a reload after the deploy
    // would need a fresh code for nothing.
    const h = makeLink({ token: 'tok' })
    h.link.start()
    h.sockets[0].open()
    h.sockets[0].receive({ t: 'device-paired', deviceId: 'd1', secret: 's' })
    h.sockets[0].receive({ ...init, wire: '99.0.0' } as DevicePacket)
    expect(h.states.at(-1)).toBe('incompatible')
    expect(h.inits).toEqual([])
    expect(h.storage.getItem(credStorageKey('d1'))).not.toBeNull()
    h.sockets[0].serverClose()
    expect(h.pending).toEqual([])
  })

  test('a device page with neither token nor credential is rejected immediately', () => {
    const h = makeLink({ deviceId: 'd1' }) // no stored cred under this id
    h.link.start()
    expect(h.states.at(-1)).toBe('rejected')
    expect(h.sockets).toEqual([])
  })
})

describe('DeviceLink session traffic', () => {
  function online(h: Harness) {
    h.link.start()
    h.sockets.at(-1)!.open()
    h.sockets.at(-1)!.receive({ t: 'device-paired', deviceId: 'd1', secret: 's' })
    h.sockets.at(-1)!.receive(init)
  }

  test('peer, leave, and rtc packets reach their callbacks', () => {
    const h = makeLink({ token: 'tok' })
    online(h)
    const socket = h.sockets[0]
    socket.receive({ t: 'peer', id: 'p3' })
    socket.receive({ t: 'leave', id: 'p2' })
    socket.receive({ t: 'rtc', from: 'p1', data: { kind: 'hello' } })
    expect(h.peers).toEqual(['p3'])
    expect(h.left).toEqual(['p2'])
    expect(h.rtc).toEqual([{ from: 'p1', data: { kind: 'hello' } }])
  })

  test('leaving says goodbye BEFORE it closes the socket', () => {
    // Order is the whole content of this method. `stop()` closes the socket, so
    // a goodbye sent after it is never written to the wire and the phone
    // disappears silently — which dndtable's owner's own answer says is not a stop but a
    // probable connection issue, and which other clients therefore treat by
    // holding the tile (dndtable#209).
    const h = makeLink({ token: 'tok' })
    online(h)
    h.link.leave()
    expect(h.sockets[0].sent.at(-1)).toEqual({ t: 'device-leave' })
    expect(h.sockets[0].closed).toBe(true)
  })

  test('leaving without a live socket does not throw', () => {
    // The button exists while the link is reconnecting too, and a phone with no
    // socket must not crash the page on the way out. Nothing is sent, which is
    // correct: there is nobody to say goodbye to.
    const h = makeLink({ token: 'tok' })
    h.link.leave()
    expect(h.sockets[0]?.sent ?? []).toEqual([])
  })

  test('leaving while the socket is still connecting does not throw', () => {
    // The disconnect button is on screen while reconnecting, and a browser
    // WebSocket throws if sent to before it opens.
    const h = makeLink({ token: 'tok' })
    h.link.start()
    expect(() => h.link.leave()).not.toThrow()
  })

  test('send serializes onto the live socket', () => {
    const h = makeLink({ token: 'tok' })
    online(h)
    h.link.send({ t: 'rtc', to: 'p1', data: { kind: 'bye' } })
    expect(h.sockets[0].sent.at(-1)).toEqual({ t: 'rtc', to: 'p1', data: { kind: 'bye' } })
  })
})

describe('DeviceLink reconnection', () => {
  test('a dropped connection reconnects with the stored credential', () => {
    const h = makeLink({ token: 'tok' })
    h.link.start()
    h.sockets[0].open()
    h.sockets[0].receive({ t: 'device-paired', deviceId: 'd1', secret: 's3cret' })
    h.sockets[0].receive(init)
    h.sockets[0].serverClose()
    expect(h.states.at(-1)).toBe('reconnecting')
    expect(h.pending.length).toBe(1)
    h.pending.splice(0)[0].fn()
    const retry = h.sockets[1]
    retry.open()
    expect(retry.sent).toEqual([{ t: 'device-auth', deviceId: 'd1', secret: 's3cret' }])
    retry.receive(init)
    expect(h.states.at(-1)).toBe('online')
  })

  test('backoff grows per failed attempt and resets when online', () => {
    const h = makeLink({ token: 'tok' })
    h.link.start()
    h.sockets[0].open()
    h.sockets[0].receive({ t: 'device-paired', deviceId: 'd1', secret: 's' })
    h.sockets[0].receive(init)
    const delays: number[] = []
    for (let i = 0; i < 6; i++) {
      h.sockets.at(-1)!.serverClose()
      const job = h.pending.splice(0)[0]
      delays.push(job.ms)
      job.fn()
      h.sockets.at(-1)!.open()
    }
    expect(delays[0]).toBeLessThan(delays[3])
    expect(Math.max(...delays)).toBeLessThanOrEqual(15_000)
    h.sockets.at(-1)!.receive(init)
    h.sockets.at(-1)!.serverClose()
    expect(h.pending[0].ms).toBe(delays[0])
  })

  test('a close before pairing completed is rejected, not retried (token is spent)', () => {
    const h = makeLink({ token: 'tok' })
    h.link.start()
    h.sockets[0].open()
    h.sockets[0].serverClose()
    expect(h.states.at(-1)).toBe('rejected')
    expect(h.pending).toEqual([])
  })

  test('stop closes the socket and cancels reconnects', () => {
    const h = makeLink({ token: 'tok' })
    h.link.start()
    h.sockets[0].open()
    h.sockets[0].receive({ t: 'device-paired', deviceId: 'd1', secret: 's' })
    h.sockets[0].receive(init)
    h.sockets[0].serverClose()
    expect(h.pending.length).toBe(1)
    h.link.stop()
    expect(h.pending).toEqual([])
    h.link.start = () => {
      throw new Error('unused')
    }
  })
})
