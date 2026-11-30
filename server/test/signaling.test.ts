import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocket, WebSocketServer } from 'ws'
import { afterEach, describe, expect, test } from 'vitest'
import { WIRE_VERSION, type DevicePacket, type ServerPacket } from '@screen-sharing/protocol'
import { attachSignaling, JOIN_DEADLINE_MS, type SignalingOptions, type SignalingServer } from '../src/signaling.js'
import { createTokenVerifier, mintToken, MIN_SECRET_LENGTH } from '../src/tokens.js'
import { DeviceRegistry } from '../src/devices.js'

// The signaling server driven through real sockets, the way a browser drives
// it. Nothing here reaches into the server's maps: every assertion is about
// what a client was sent, because that is the whole of the server's contract.

const SECRET = 's'.repeat(MIN_SECRET_LENGTH)

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

interface Started {
  url: string
  signaling: SignalingServer
  http: Server
  token: (sub: string, extra?: { room?: string; name?: string; meta?: Record<string, unknown> }) => Promise<string>
}

async function start(options: Partial<SignalingOptions> = {}): Promise<Started> {
  const http = createServer()
  const signaling = attachSignaling(http, {
    verifyToken: createTokenVerifier(SECRET),
    timers: false,
    ...options,
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => http.close(() => resolve())))
  cleanups.push(() => signaling.close())
  const { port } = http.address() as AddressInfo
  return {
    url: `ws://127.0.0.1:${port}/ws`,
    signaling,
    http,
    token: (sub, extra = {}) => mintToken({ sub, ...extra }, SECRET, { ttlSeconds: 60 }),
  }
}

type Packet = (ServerPacket | DevicePacket) & { t: string }

/** A socket that records everything it is sent and can wait for a kind. */
class Client {
  readonly packets: Packet[] = []
  private waiters: Array<() => void> = []
  closed = false
  readonly ws: WebSocket

  constructor(url: string, options: { autoPong?: boolean; origin?: string } = {}) {
    this.ws = new WebSocket(url, {
      autoPong: options.autoPong ?? true,
      ...(options.origin ? { origin: options.origin } : {}),
    })
    this.ws.on('message', (raw) => {
      this.packets.push(JSON.parse(String(raw)))
      this.wake()
    })
    this.ws.on('close', () => {
      this.closed = true
      this.wake()
    })
    cleanups.push(() => {
      if (!this.closed) this.ws.terminate()
    })
  }

  private wake() {
    for (const waiter of this.waiters.splice(0)) waiter()
  }

  open(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return Promise.resolve()
    return new Promise((resolve, reject) => {
      this.ws.once('open', () => resolve())
      this.ws.once('error', reject)
    })
  }

  send(message: unknown) {
    this.ws.send(JSON.stringify(message))
  }

  /** The first packet of this kind not yet consumed by an earlier `next`. */
  private consumed = new Set<Packet>()
  async next<T extends Packet['t']>(t: T, timeoutMs = 2000): Promise<Extract<Packet, { t: T }>> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const found = this.packets.find((p) => p.t === t && !this.consumed.has(p))
      if (found) {
        this.consumed.add(found)
        return found as Extract<Packet, { t: T }>
      }
      const left = deadline - Date.now()
      if (left <= 0) throw new Error(`no '${t}' within ${timeoutMs} ms; got ${JSON.stringify(this.packets)}`)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left)
        this.waiters.push(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
  }

  /** Every packet of this kind received so far. */
  all<T extends Packet['t']>(t: T): Extract<Packet, { t: T }>[] {
    return this.packets.filter((p) => p.t === t) as Extract<Packet, { t: T }>[]
  }

  async waitClosed(timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs
    while (!this.closed) {
      if (Date.now() > deadline) throw new Error('socket did not close')
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 20)
        this.waiters.push(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
  }
}

/** Long enough for a packet that is coming to arrive; used to show one did not. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100))

async function join(s: Started, sub: string, room = 'r1', extra: { name?: string } = {}) {
  const client = new Client(s.url)
  await client.open()
  client.send({ t: 'join', token: await s.token(sub, extra), room })
  const init = await client.next('init')
  return { client, init }
}

describe('joining', () => {
  test('a valid token gets an init naming us, the room and the wire version', async () => {
    const s = await start()
    const { init } = await join(s, 'ann', 'r1', { name: 'Ann' })
    expect(init).toMatchObject({
      t: 'init',
      selfId: 'ann',
      room: 'r1',
      peers: [{ id: 'ann', name: 'Ann' }],
      devices: [],
      wire: WIRE_VERSION,
    })
    // STUN is always offered; TURN only when configured.
    expect(init.iceServers).toEqual([{ urls: ['stun:stun.l.google.com:19302'] }])
  })

  test('TURN credentials are minted for the peer when a relay is configured', async () => {
    const s = await start({ turn: { secret: 'relay', uris: ['turn:relay.example:3478'], ttlSeconds: 600 } })
    const { init } = await join(s, 'ann')
    const relay = init.iceServers.find((server) => server.urls.includes('turn:relay.example:3478'))
    expect(relay?.username).toMatch(/^\d+:ann$/)
    expect(relay?.credential).toBeTruthy()
  })

  test('a token that names a room pins it', async () => {
    const s = await start()
    const client = new Client(s.url)
    await client.open()
    client.send({ t: 'join', token: await s.token('ann', { room: 'pinned' }) })
    expect((await client.next('init')).room).toBe('pinned')
  })

  test('a token for one room cannot open another', async () => {
    const s = await start()
    const client = new Client(s.url)
    await client.open()
    client.send({ t: 'join', token: await s.token('ann', { room: 'pinned' }), room: 'other' })
    expect(await client.next('error')).toMatchObject({ code: 'not-a-member' })
    await client.waitClosed()
  })

  test('no room anywhere is a protocol error, not a default room', async () => {
    const s = await start()
    const client = new Client(s.url)
    await client.open()
    client.send({ t: 'join', token: await s.token('ann') })
    expect(await client.next('error')).toMatchObject({ code: 'protocol' })
  })

  test('a bad token is refused, and a source spraying them is throttled', async () => {
    const s = await start()
    const codes: string[] = []
    for (let i = 0; i < 12; i++) {
      const client = new Client(s.url)
      await client.open()
      client.send({ t: 'join', token: 'not-a-token', room: 'r1' })
      codes.push((await client.next('error')).code)
    }
    expect(codes.slice(0, 10).every((code) => code === 'unauthenticated')).toBe(true)
    expect(codes.slice(10)).toEqual(['rate-limited', 'rate-limited'])
  })

  test('anything before a join is a protocol error', async () => {
    const s = await start()
    const client = new Client(s.url)
    await client.open()
    client.send({ t: 'rtc', to: 'x', data: {} })
    expect(await client.next('error')).toMatchObject({ code: 'protocol' })
  })

  test('a full room refuses the next person, but not someone already in it', async () => {
    const s = await start({ maxPeersPerRoom: 2 })
    await join(s, 'ann')
    await join(s, 'bob')
    const carl = new Client(s.url)
    await carl.open()
    carl.send({ t: 'join', token: await s.token('carl'), room: 'r1' })
    expect(await carl.next('error')).toMatchObject({ code: 'room-full' })
    // Ann reconnecting is not a third person.
    const again = await join(s, 'ann')
    expect(again.init.selfId).toBe('ann')
  })

  test('a host verifier replaces token checking wholesale', async () => {
    const s = await start({
      verifyToken: async (token) => (token === 'opaque-session-42' ? { sub: 'user-42', room: 'r9' } : null),
    })
    const client = new Client(s.url)
    await client.open()
    client.send({ t: 'join', token: 'opaque-session-42' })
    expect(await client.next('init')).toMatchObject({ selfId: 'user-42', room: 'r9' })
  })

  test('a host verifier that throws refuses the join instead of crashing the server', async () => {
    const s = await start({
      verifyToken: async () => {
        throw new Error('session store unreachable')
      },
    })
    const client = new Client(s.url)
    await client.open()
    client.send({ t: 'join', token: 'anything', room: 'r1' })
    expect(await client.next('error')).toMatchObject({ code: 'unauthenticated' })
    // Still serving: the next join, with a verifier that works, goes through.
    const later = await start()
    expect((await join(later, 'ann')).init.selfId).toBe('ann')
  })

  test("a host verifier's claims are held to the same rules as a token's", async () => {
    // A subject under the device prefix would receive what the room sends
    // only to that device; a malformed room or oversize meta has no business
    // on the wire either, whoever vouched for it.
    const bad = [
      { sub: 'device:x' },
      { sub: 'a b' },
      { sub: 'ann', room: '../x' },
      { sub: 'ann', meta: { blob: 'x'.repeat(4096) } },
    ]
    for (const claims of bad) {
      const s = await start({ verifyToken: async () => claims as never })
      const client = new Client(s.url)
      await client.open()
      client.send({ t: 'join', token: 't', room: 'r1' })
      expect(await client.next('error'), JSON.stringify(claims)).toMatchObject({ code: 'unauthenticated' })
    }
  })

  test("a host verifier's claims that cannot even be measured refuse the join, not crash", async () => {
    // Checking meta's size serializes it; a circular object or a BigInt makes
    // that throw, and a throw from an async join handler nobody awaits is an
    // unhandled rejection: the process ends, and every room with it.
    const meta: Record<string, unknown> = {}
    meta.self = meta
    for (const claims of [{ sub: 'ann', meta }, { sub: 'ann', meta: { id: 1n } }]) {
      const s = await start({ verifyToken: async () => claims as never })
      const client = new Client(s.url)
      await client.open()
      client.send({ t: 'join', token: 't', room: 'r1' })
      expect(await client.next('error')).toMatchObject({ code: 'unauthenticated' })
    }
  })

  test('a cross-origin socket is refused when origins are restricted', async () => {
    const s = await start({ allowedOrigins: ['https://host.example'] })
    const foreign = new Client(s.url, { origin: 'https://evil.example' })
    await foreign.open()
    expect(await foreign.next('error')).toMatchObject({ code: 'not-a-member' })
    const own = new Client(s.url, { origin: 'https://host.example' })
    await own.open()
    own.send({ t: 'join', token: await s.token('ann'), room: 'r1' })
    expect((await own.next('init')).selfId).toBe('ann')
  })
})

describe('living on a host site\'s server', () => {
  test("the host's own WebSockets on other paths keep working", async () => {
    // attachSignaling goes onto an HTTP server the host already runs, which may
    // carry its own sockets (a dev server's hot reload, the app's live
    // updates). Upgrades for other paths are theirs, not ours to refuse.
    const s = await start()
    const theirs = new WebSocketServer({ noServer: true })
    s.http.on('upgrade', (req, socket, head) => {
      if (req.url === '/live') theirs.handleUpgrade(req, socket, head, (ws) => ws.send('hello from the host'))
    })
    cleanups.push(() => new Promise<void>((resolve) => theirs.close(() => resolve())))
    const port = (s.http.address() as AddressInfo).port
    const host = new WebSocket(`ws://127.0.0.1:${port}/live`)
    const first = await new Promise<string>((resolve, reject) => {
      host.on('message', (raw) => resolve(String(raw)))
      host.on('error', reject)
    })
    host.close()
    expect(first).toBe('hello from the host')
    // And ours still answers on its own path.
    expect((await join(s, 'ann')).init.selfId).toBe('ann')
  })
})

describe('presence', () => {
  test('the room hears about a newcomer, and the newcomer sees the room', async () => {
    const s = await start()
    const ann = await join(s, 'ann', 'r1', { name: 'Ann' })
    const bob = await join(s, 'bob', 'r1', { name: 'Bob' })
    expect(await ann.client.next('peer')).toMatchObject({ peer: { id: 'bob', name: 'Bob' } })
    expect(bob.init.peers.map((p) => p.id).sort()).toEqual(['ann', 'bob'])
  })

  test('rooms are separate', async () => {
    const s = await start()
    const ann = await join(s, 'ann', 'r1')
    await join(s, 'bob', 'r2')
    await settle()
    expect(ann.client.all('peer')).toEqual([])
  })

  test('a deliberate leave is announced at once', async () => {
    const s = await start({ seatGraceMs: 60_000 })
    const ann = await join(s, 'ann')
    const bob = await join(s, 'bob')
    bob.client.send({ t: 'leave' })
    expect(await ann.client.next('leave', 500)).toEqual({ t: 'leave', id: 'bob' })
  })

  test('a dropped socket keeps its place for the grace period, then leaves', async () => {
    // dndtable#66: the mesh is keyed on the peer id, so a `leave` is what makes
    // everyone tear down their connection — a Wi-Fi blip must not do that.
    const s = await start({ seatGraceMs: 300 })
    const ann = await join(s, 'ann')
    const bob = await join(s, 'bob')
    bob.client.ws.terminate()
    await settle()
    expect(ann.client.all('leave')).toEqual([])
    expect(await ann.client.next('leave', 1000)).toEqual({ t: 'leave', id: 'bob' })
  })

  test('coming back within the grace period is not a leave at all', async () => {
    const s = await start({ seatGraceMs: 300 })
    const ann = await join(s, 'ann')
    const bob = await join(s, 'bob')
    await ann.client.next('peer')
    bob.client.ws.terminate()
    await settle()
    await join(s, 'bob')
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(ann.client.all('leave')).toEqual([])
    // Nor a second arrival: to the room, Bob never went anywhere.
    expect(ann.client.all('peer')).toHaveLength(1)
  })

  test('the same user connecting again takes the place over from the old socket', async () => {
    const s = await start()
    const ann = await join(s, 'ann')
    const first = await join(s, 'bob')
    const second = await join(s, 'bob')
    expect(await first.client.next('error')).toMatchObject({ code: 'seat-taken' })
    await first.client.waitClosed()
    expect(second.init.selfId).toBe('bob')
    // The old socket closing must not take the new one's place down with it:
    // no leave, and signaling still reaches the new socket.
    await settle()
    expect(ann.client.all('leave')).toEqual([])
    ann.client.send({ t: 'rtc', to: 'bob', data: { kind: 'hello' } })
    expect((await second.client.next('rtc')).from).toBe('ann')
  })

  test('a changed name on rejoin is announced', async () => {
    const s = await start()
    const ann = await join(s, 'ann')
    await join(s, 'bob', 'r1', { name: 'Bob' })
    await ann.client.next('peer')
    await join(s, 'bob', 'r1', { name: 'Robert' })
    expect(await ann.client.next('peer')).toMatchObject({ peer: { id: 'bob', name: 'Robert' } })
  })
})

describe('the rtc relay', () => {
  test('signaling reaches its target, stamped with the sender by the server', async () => {
    const s = await start()
    const ann = await join(s, 'ann')
    const bob = await join(s, 'bob')
    ann.client.send({ t: 'rtc', to: 'bob', data: { kind: 'hello' } })
    expect(await bob.client.next('rtc')).toEqual({ t: 'rtc', from: 'ann', data: { kind: 'hello' } })
  })

  test('a sender cannot pretend to be someone else', async () => {
    const s = await start()
    const ann = await join(s, 'ann')
    const bob = await join(s, 'bob')
    ann.client.send({ t: 'rtc', to: 'bob', from: 'carl', data: { kind: 'hello' } })
    expect((await bob.client.next('rtc')).from).toBe('ann')
  })

  test('payloads that are not objects are dropped, not relayed into a handler', async () => {
    const s = await start()
    const ann = await join(s, 'ann')
    const bob = await join(s, 'bob')
    for (const data of [null, 42, 'x', [1]]) ann.client.send({ t: 'rtc', to: 'bob', data })
    await settle()
    expect(bob.client.all('rtc')).toEqual([])
  })

  test('nothing crosses between rooms', async () => {
    const s = await start()
    const ann = await join(s, 'ann', 'r1')
    const bob = await join(s, 'bob', 'r2')
    ann.client.send({ t: 'rtc', to: 'bob', data: { kind: 'hello' } })
    await settle()
    expect(bob.client.all('rtc')).toEqual([])
  })

  test('malformed frames are ignored without taking the socket down', async () => {
    const s = await start()
    const ann = await join(s, 'ann')
    const bob = await join(s, 'bob')
    ann.client.ws.send('{not json')
    ann.client.send({ t: 'rtc', to: 'bob', data: { kind: 'hello' } })
    expect((await bob.client.next('rtc')).from).toBe('ann')
  })
})

describe('liveness', () => {
  test('a socket that stops answering pings is closed after two silent rounds', async () => {
    const s = await start()
    const silent = new Client(s.url, { autoPong: false })
    await silent.open()
    const answering = new Client(s.url)
    await answering.open()
    // Give the server's open handlers a beat to register both sockets.
    await settle()
    s.signaling.checkLiveness()
    s.signaling.checkLiveness()
    await settle()
    expect(silent.closed).toBe(false)
    s.signaling.checkLiveness()
    await silent.waitClosed()
    expect(answering.closed).toBe(false)
  })

  test('a socket that never joins is closed at the join deadline', async () => {
    // Browsers answer pings by themselves, so liveness alone keeps an idle
    // socket forever, and the join throttle counts failed joins, which an idle
    // socket never makes: without a deadline, open sockets cost nothing to hoard.
    let clock = 1_000_000
    const s = await start({ now: () => clock })
    const idle = new Client(s.url)
    await idle.open()
    const ann = await join(s, 'ann')
    await settle()
    clock += JOIN_DEADLINE_MS - 1
    s.signaling.checkLiveness()
    await settle()
    expect(idle.closed).toBe(false)
    clock += 2
    s.signaling.checkLiveness()
    await idle.waitClosed()
    expect(idle.all('error')).toMatchObject([{ code: 'protocol' }])
    expect(ann.client.closed).toBe(false)
  })
})

describe('devices', () => {
  async function pairDevice(s: Started, owner: Client, label = 'iPhone') {
    owner.send({ t: 'device-pair' })
    const { token } = await owner.next('device-token')
    const device = new Client(s.url)
    await device.open()
    device.send({ t: 'device-claim', token, label })
    const paired = await device.next('device-paired')
    const init = await device.next('device-init')
    return { device, paired, init }
  }

  test('a peer pairs a device, which comes online for the whole room', async () => {
    const s = await start()
    const ann = await join(s, 'ann')
    const bob = await join(s, 'bob')
    const { paired, init } = await pairDevice(s, ann.client)
    expect(paired.deviceId.startsWith('device:')).toBe(true)
    expect(init).toMatchObject({ deviceId: paired.deviceId, ownerId: 'ann', wire: WIRE_VERSION })
    expect(init.peers.sort()).toEqual(['ann', 'bob'])
    expect(await bob.client.next('device')).toEqual({
      t: 'device',
      device: { id: paired.deviceId, ownerId: 'ann', label: 'iPhone', online: true },
    })
  })

  test('the pairing code goes to the asker only', async () => {
    const s = await start()
    const ann = await join(s, 'ann')
    const bob = await join(s, 'bob')
    ann.client.send({ t: 'device-pair' })
    await ann.client.next('device-token')
    await settle()
    expect(bob.client.all('device-token')).toEqual([])
  })

  test('a device learns ids and nothing else about the room', async () => {
    const s = await start()
    const ann = await join(s, 'ann', 'r1', { name: 'Ann' })
    const { device } = await pairDevice(s, ann.client)
    await join(s, 'bob', 'r1', { name: 'Bob' })
    expect(await device.next('peer')).toEqual({ t: 'peer', id: 'bob' })
    expect(JSON.stringify(device.packets)).not.toContain('Bob')
    expect(JSON.stringify(device.packets)).not.toContain('Ann')
  })

  test('signaling flows both ways between a device and the room', async () => {
    const s = await start()
    const ann = await join(s, 'ann')
    const bob = await join(s, 'bob')
    const { device, paired } = await pairDevice(s, ann.client)
    device.send({ t: 'rtc', to: 'bob', data: { kind: 'hello' } })
    expect(await bob.client.next('rtc')).toEqual({ t: 'rtc', from: paired.deviceId, data: { kind: 'hello' } })
    bob.client.send({ t: 'rtc', to: paired.deviceId, data: { kind: 'ice' } })
    expect(await device.next('rtc')).toEqual({ t: 'rtc', from: 'bob', data: { kind: 'ice' } })
  })

  test('a device comes back with its credential after a drop', async () => {
    const s = await start()
    const ann = await join(s, 'ann')
    const { device, paired } = await pairDevice(s, ann.client)
    device.ws.terminate()
    expect(await ann.client.next('device')).toMatchObject({ device: { online: true } })
    expect(await ann.client.next('device')).toMatchObject({ device: { online: false } })
    const again = new Client(s.url)
    await again.open()
    again.send({ t: 'device-auth', deviceId: paired.deviceId, secret: paired.secret })
    expect(await again.next('device-init')).toMatchObject({ deviceId: paired.deviceId })
    expect(await ann.client.next('device')).toMatchObject({ device: { online: true } })
  })

  test('the same device opened twice: the newer socket wins and the older is told why', async () => {
    // Told, not just closed: a plain close reads as a dropped link, the old
    // tab reconnects and displaces the new one, and the two take turns for as
    // long as both are open.
    const s = await start()
    const ann = await join(s, 'ann')
    const { device, paired } = await pairDevice(s, ann.client)
    const again = new Client(s.url)
    await again.open()
    again.send({ t: 'device-auth', deviceId: paired.deviceId, secret: paired.secret })
    await again.next('device-init')
    expect(await device.next('error')).toMatchObject({ code: 'seat-taken' })
    await device.waitClosed()
    expect(again.closed).toBe(false)
  })

  test('a wrong credential is refused as a revoked pairing', async () => {
    const s = await start()
    const ann = await join(s, 'ann')
    const { paired } = await pairDevice(s, ann.client)
    const imposter = new Client(s.url)
    await imposter.open()
    imposter.send({ t: 'device-auth', deviceId: paired.deviceId, secret: 'guess' })
    expect(await imposter.next('error')).toMatchObject({ code: 'pairing-revoked' })
  })

  test('a spent code cannot pair a second device', async () => {
    const s = await start()
    const ann = await join(s, 'ann')
    ann.client.send({ t: 'device-pair' })
    const { token } = await ann.client.next('device-token')
    const first = new Client(s.url)
    await first.open()
    first.send({ t: 'device-claim', token, label: 'a' })
    await first.next('device-paired')
    const second = new Client(s.url)
    await second.open()
    second.send({ t: 'device-claim', token, label: 'b' })
    expect(await second.next('error')).toMatchObject({ code: 'pairing-failed' })
  })

  test('only the owner can revoke a device', async () => {
    const s = await start()
    const ann = await join(s, 'ann')
    const bob = await join(s, 'bob')
    const { device, paired } = await pairDevice(s, ann.client)
    bob.client.send({ t: 'device-revoke', id: paired.deviceId })
    await settle()
    expect(device.closed).toBe(false)
    ann.client.send({ t: 'device-revoke', id: paired.deviceId })
    expect(await bob.client.next('device-gone')).toEqual({ t: 'device-gone', id: paired.deviceId })
    await device.waitClosed()
  })

  test('a device can end itself, and nothing else', async () => {
    const s = await start()
    const ann = await join(s, 'ann')
    const { device, paired } = await pairDevice(s, ann.client)
    device.send({ t: 'device-leave' })
    expect(await ann.client.next('device-gone')).toEqual({ t: 'device-gone', id: paired.deviceId })
    const again = new Client(s.url)
    await again.open()
    again.send({ t: 'device-auth', deviceId: paired.deviceId, secret: paired.secret })
    expect(await again.next('error')).toMatchObject({ code: 'pairing-revoked' })
  })

  test("leaving on purpose takes the owner's devices along", async () => {
    const s = await start()
    const ann = await join(s, 'ann')
    const bob = await join(s, 'bob')
    const { device, paired } = await pairDevice(s, ann.client)
    ann.client.send({ t: 'leave' })
    expect(await bob.client.next('device-gone')).toEqual({ t: 'device-gone', id: paired.deviceId })
    await device.waitClosed()
  })

  test('a newcomer is told about devices already in the room', async () => {
    const s = await start()
    const ann = await join(s, 'ann')
    const { paired } = await pairDevice(s, ann.client)
    const bob = await join(s, 'bob')
    expect(bob.init.devices).toEqual([{ id: paired.deviceId, ownerId: 'ann', label: 'iPhone', online: true }])
  })

  test('devices count toward the room cap: each one is another encode in the mesh', async () => {
    const s = await start({ maxPeersPerRoom: 2 })
    const ann = await join(s, 'ann')
    await pairDevice(s, ann.client)
    ann.client.send({ t: 'device-pair' })
    const { token } = await ann.client.next('device-token')
    const extra = new Client(s.url)
    await extra.open()
    extra.send({ t: 'device-claim', token, label: 'iPad' })
    expect(await extra.next('error')).toMatchObject({ code: 'room-full' })
    const bob = new Client(s.url)
    await bob.open()
    bob.send({ t: 'join', token: await s.token('bob'), room: 'r1' })
    expect(await bob.next('error')).toMatchObject({ code: 'room-full' })
  })

  test('expired pairings are swept out of the room', async () => {
    let clock = 1_000_000
    const devices = new DeviceRegistry()
    const s = await start({ devices, now: () => clock })
    const ann = await join(s, 'ann')
    const { device, paired } = await pairDevice(s, ann.client)
    clock += 13 * 3_600_000
    s.signaling.sweepDevices()
    expect(await ann.client.next('device-gone')).toEqual({ t: 'device-gone', id: paired.deviceId })
    await device.waitClosed()
  })
})
