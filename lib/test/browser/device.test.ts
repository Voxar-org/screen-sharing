import { afterEach, expect, test } from 'vitest'
import { Call } from '../../src/call.js'
import { DeviceSession } from '../../src/deviceSession.js'

// A paired device end to end, through the real server, in one Chromium with
// the fake camera: the owner asks for a code, the device redeems it, the rest
// of the room receives its camera, and the owner can steer it.

const stops: Array<() => void> = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
})

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}

function join(sub: string, room: string): Call {
  const call = new Call({
    url: `ws://${location.host}/ws`,
    room,
    token: async () => ((await (await fetch(`/dev-token?sub=${sub}`)).json()) as { token: string }).token,
    storage: memoryStorage(),
  })
  stops.push(() => call.stop())
  call.start()
  return call
}

function newRoom(): string {
  return `dev-${Math.random().toString(36).slice(2, 10)}`
}

function openDevice(options: { token?: string; deviceId?: string; storage: ReturnType<typeof memoryStorage>; onPaired?: (id: string) => void }) {
  const device = new DeviceSession({ url: `ws://${location.host}/ws`, label: 'Test phone', ...options })
  stops.push(() => device.stop())
  device.start()
  return device
}

/** The owner asks for a code and a device redeems it. */
async function pairDevice(owner: Call) {
  await expect.poll(() => owner.getSnapshot().connection.status, { timeout: 10_000 }).toBe('joined')
  owner.requestDevicePairing()
  await expect.poll(() => owner.getSnapshot().connection.deviceToken, { timeout: 5_000 }).not.toBeNull()
  const storage = memoryStorage()
  const paired: string[] = []
  const device = openDevice({ token: owner.getSnapshot().connection.deviceToken!.token, storage, onPaired: (id) => paired.push(id) })
  await expect.poll(() => device.getSnapshot().link, { timeout: 10_000 }).toBe('online')
  expect(paired).toHaveLength(1)
  return { device, deviceId: paired[0], storage }
}

/** The live stream a call receives from a device's camera, once it arrives. */
async function liveFeedOf(call: Call, deviceId: string): Promise<MediaStream> {
  const find = () =>
    call.getSnapshot().media.remoteFeeds.find(
      (feed) => feed.peerId === deviceId && feed.stream.getVideoTracks().some((t) => t.readyState === 'live'),
    )?.stream
  await expect.poll(find, { timeout: 15_000 }).toBeDefined()
  return find()!
}

test('a paired device reaches the room, and its owner can steer it', async () => {
  const room = newRoom()
  const ann = join('ann', room)
  const bob = join('bob', room)
  const { device, deviceId } = await pairDevice(ann)

  // Everyone else in the room receives its camera, as a feed of the device.
  await liveFeedOf(bob, deviceId)
  expect(bob.getSnapshot().connection.devices).toEqual([
    { id: deviceId, ownerId: 'ann', label: 'Test phone', online: true },
  ])

  // The owner sees what it is doing, and changes it.
  await expect.poll(() => ann.getSnapshot().deviceStatus.get(deviceId)?.settings.micOn, { timeout: 10_000 }).toBe(false)
  ann.controlDevice(deviceId, { micOn: true })
  await expect.poll(() => device.getSnapshot().settings.micOn, { timeout: 5_000 }).toBe(true)
  await expect.poll(() => ann.getSnapshot().deviceStatus.get(deviceId)?.settings.micOn, { timeout: 5_000 }).toBe(true)

  // Bob is not its owner: his instruction is ignored by the device.
  bob.controlDevice(deviceId, { camOn: false })
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(device.getSnapshot().settings.camOn).toBe(true)
}, 60_000)

test("a device's feed rides through people joining and leaving", async () => {
  // The room changing is not the device leaving: its connection, and the
  // stream on it, stay as they are.
  const room = newRoom()
  const ann = join('ann', room)
  const bob = join('bob', room)
  const { deviceId } = await pairDevice(ann)
  const before = await liveFeedOf(bob, deviceId)

  const carl = join('carl', room)
  await expect.poll(() => bob.getSnapshot().connection.peers.map((p) => p.id).sort(), { timeout: 10_000 }).toEqual(['ann', 'bob', 'carl'])
  await liveFeedOf(carl, deviceId)
  carl.leave()
  await expect.poll(() => bob.getSnapshot().connection.peers.length, { timeout: 10_000 }).toBe(2)

  expect(await liveFeedOf(bob, deviceId)).toBe(before)
}, 60_000)

test('a device opened in a second tab takes over, and the first stops its camera', async () => {
  const room = newRoom()
  const ann = join('ann', room)
  const bob = join('bob', room)
  const { device: first, deviceId, storage } = await pairDevice(ann)
  await liveFeedOf(bob, deviceId)

  // Same browser, same stored credential: a second tab on /device/d/<id>.
  const second = openDevice({ deviceId, storage })
  await expect.poll(() => second.getSnapshot().link, { timeout: 10_000 }).toBe('online')
  await expect.poll(() => first.getSnapshot().link, { timeout: 5_000 }).toBe('displaced')
  expect(first.getSnapshot().previewStream?.getTracks().every((t) => t.readyState === 'ended')).toBe(true)

  // And it stays that way: no taking turns.
  await new Promise((resolve) => setTimeout(resolve, 1500))
  expect(second.getSnapshot().link).toBe('online')
  expect(first.getSnapshot().link).toBe('displaced')
}, 60_000)
