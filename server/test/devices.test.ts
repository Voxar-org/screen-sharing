import { describe, expect, test } from 'vitest'
import { DEVICE_ID_PREFIX } from '@screen-sharing/protocol'
import {
  ABSENCE_GRACE_MS,
  DEVICE_TTL_MS,
  DeviceRegistry,
  TOKEN_TTL_MS,
} from '../src/devices.js'

const T0 = 1_000_000

function paired(registry = new DeviceRegistry()) {
  const token = registry.createToken('cave', 'p1', T0)
  const record = registry.claim(token, 'iPhone', T0)!
  return { registry, token, record }
}

describe('DeviceRegistry pairing', () => {
  test('claim turns a token into a device credential', () => {
    const { record } = paired()
    expect(record.roomId).toBe('cave')
    expect(record.ownerId).toBe('p1')
    expect(record.label).toBe('iPhone')
    expect(record.deviceId).toBeTruthy()
    expect(record.secret.length).toBeGreaterThanOrEqual(32)
  })

  test('a second device with the same name is numbered, per room', () => {
    const registry = new DeviceRegistry()
    const claim = (room: string) =>
      registry.claim(registry.createToken(room, 'p1', T0), 'iPhone', T0)!
    expect(claim('cave').label).toBe('iPhone')
    expect(claim('cave').label).toBe('iPhone 2')
    expect(claim('cave').label).toBe('iPhone 3')
    // Another room starts counting fresh.
    expect(claim('keep').label).toBe('iPhone')
  })

  test('a freed name is reusable after the device is revoked', () => {
    const registry = new DeviceRegistry()
    const first = registry.claim(registry.createToken('cave', 'p1', T0), 'iPhone', T0)!
    registry.revoke(first.deviceId)
    expect(registry.claim(registry.createToken('cave', 'p1', T0), 'iPhone', T0)!.label).toBe(
      'iPhone',
    )
  })

  test('tokens are single-use', () => {
    const { registry, token } = paired()
    expect(registry.claim(token, 'again', T0)).toBeNull()
  })

  test('tokens expire', () => {
    const registry = new DeviceRegistry()
    const token = registry.createToken('cave', 'p1', T0)
    expect(registry.claim(token, 'late', T0 + TOKEN_TTL_MS + 1)).toBeNull()
  })

  test('garbage tokens are rejected', () => {
    const registry = new DeviceRegistry()
    expect(registry.claim('nonsense', 'x', T0)).toBeNull()
  })

  test('auth accepts the issued secret and nothing else', () => {
    const { registry, record } = paired()
    const authed = registry.auth(record.deviceId, record.secret, T0 + 1000)
    expect(authed?.roomId).toBe('cave')
    expect(authed?.ownerId).toBe('p1')
    expect(registry.auth(record.deviceId, 'wrong-secret', T0)).toBeNull()
    expect(registry.auth('unknown-id', record.secret, T0)).toBeNull()
  })

  test('revoke kills the credential', () => {
    const { registry, record } = paired()
    expect(registry.revoke(record.deviceId)).toBe(true)
    expect(registry.auth(record.deviceId, record.secret, T0)).toBeNull()
    expect(registry.revoke(record.deviceId)).toBe(false)
  })

  test('listRoom lists a room devices without secrets', () => {
    const { registry, record } = paired()
    const listed = registry.listRoom('cave')
    expect(listed.map((d) => d.deviceId)).toEqual([record.deviceId])
    expect(listed[0]).not.toHaveProperty('secret')
    expect(registry.listRoom('other')).toEqual([])
  })
})

/** dndtable#29 §devices
 *
 * A pairing expires on its own, both ways: after a fixed life whatever it is
 * doing, and shortly after the room empties — with a return inside the grace
 * period cancelling the countdown. This is the half that needs nobody to act;
 * the deliberate-act half is the tests on DeviceRegistry.revokeForOwner
 * below, and neither states the other.
 */
describe('DeviceRegistry expiry', () => {
  test('pairings die 12h after creation, even while in use', () => {
    const { registry, record } = paired()
    expect(registry.expire(T0 + DEVICE_TTL_MS - 1)).toEqual([])
    expect(registry.expire(T0 + DEVICE_TTL_MS + 1).map((d) => d.deviceId)).toEqual([record.deviceId])
    expect(registry.auth(record.deviceId, record.secret, T0 + DEVICE_TTL_MS + 2)).toBeNull()
    // Already expired: not reported twice.
    expect(registry.expire(T0 + DEVICE_TTL_MS + 3)).toEqual([])
  })

  test('auth itself refuses a pairing past its 12h even before a sweep', () => {
    const { registry, record } = paired()
    expect(registry.auth(record.deviceId, record.secret, T0 + DEVICE_TTL_MS + 1)).toBeNull()
  })

  test('pairings die after peers have been gone for the grace period', () => {
    const { registry, record } = paired()
    registry.peersGone('cave', T0)
    expect(registry.expire(T0 + ABSENCE_GRACE_MS - 1)).toEqual([])
    expect(registry.expire(T0 + ABSENCE_GRACE_MS + 1).map((d) => d.deviceId)).toEqual([record.deviceId])
  })

  test('peers returning within the grace period cancels the countdown', () => {
    const { registry, record } = paired()
    registry.peersGone('cave', T0)
    registry.peersBack('cave')
    expect(registry.expire(T0 + ABSENCE_GRACE_MS + 1)).toEqual([])
    expect(registry.auth(record.deviceId, record.secret, T0 + ABSENCE_GRACE_MS + 2)).not.toBeNull()
  })

  test('absence in one room leaves other rooms alone', () => {
    const registry = new DeviceRegistry()
    const { record: caveCam } = paired(registry)
    const otherToken = registry.createToken('keep', 'p9', T0)
    const keepCam = registry.claim(otherToken, 'S Pen tab', T0)!
    registry.peersGone('cave', T0)
    expect(registry.expire(T0 + ABSENCE_GRACE_MS + 1).map((d) => d.deviceId)).toEqual([caveCam.deviceId])
    expect(registry.auth(keepCam.deviceId, keepCam.secret, T0 + ABSENCE_GRACE_MS + 2)).not.toBeNull()
  })
})

/**
 * Leaving on purpose takes your paired cameras with you — dndtable's ruling on
 * dndtable#73, where the deliberate act was a removal. Expiry does not: a
 * pairing that runs out of clock is not somebody going.
 */
describe('DeviceRegistry.revokeForOwner', () => {
  test('drops the devices that peer paired in that room, and returns them', () => {
    const registry = new DeviceRegistry()
    const mine = registry.claim(registry.createToken('cave', 'peer-a', T0), 'iPhone', T0)!
    const alsoMine = registry.claim(registry.createToken('cave', 'peer-a', T0), 'iPad', T0)!
    const theirs = registry.claim(registry.createToken('cave', 'peer-b', T0), 'Pixel', T0)!

    const dropped = registry.revokeForOwner('cave', 'peer-a')

    expect(dropped.map((d) => d.deviceId).sort()).toEqual(
      [mine.deviceId, alsoMine.deviceId].sort(),
    )
    expect(registry.listRoom('cave').map((d) => d.deviceId)).toEqual([theirs.deviceId])
    // Gone for good: the stored credential no longer authenticates.
    expect(registry.auth(mine.deviceId, mine.secret, T0)).toBeNull()
  })

  test('the same person in another room keeps their devices there', () => {
    // One user may be in two rooms at once, each with its own phone; leaving
    // one call is not leaving the other.
    const registry = new DeviceRegistry()
    const here = registry.claim(registry.createToken('cave', 'peer-a', T0), 'iPhone', T0)!
    const elsewhere = registry.claim(registry.createToken('keep', 'peer-a', T0), 'iPhone', T0)!

    expect(registry.revokeForOwner('cave', 'peer-a').map((d) => d.deviceId)).toEqual([
      here.deviceId,
    ])
    expect(registry.listRoom('keep').map((d) => d.deviceId)).toEqual([elsewhere.deviceId])
  })

  test('an owner with nothing paired drops nothing', () => {
    const { registry } = paired()
    expect(registry.revokeForOwner('cave', 'nobody')).toEqual([])
    expect(registry.listRoom('cave')).toHaveLength(1)
  })

  /** A pairing token is a device that does not exist yet. Left un-spent it
   * would let a departed peer's phone finish pairing seconds later. */
  test('pending pairing tokens of that peer in that room are spent too', () => {
    const registry = new DeviceRegistry()
    const token = registry.createToken('cave', 'peer-a', T0)
    const other = registry.createToken('keep', 'peer-a', T0)
    registry.revokeForOwner('cave', 'peer-a')
    expect(registry.claim(token, 'iPhone', T0)).toBeNull()
    expect(registry.claim(other, 'iPhone', T0)).not.toBeNull()
  })
})

describe('device ids', () => {
  test('are minted under the prefix no token subject may claim', () => {
    const { record } = paired()
    expect(record.deviceId.startsWith(DEVICE_ID_PREFIX)).toBe(true)
  })
})

describe('pending pairing codes', () => {
  test('asking again replaces the earlier code: one pending code per owner per room', () => {
    // Without this a peer could mint codes in a loop and grow the map until the
    // five-minute sweep. A person needs one code on screen at a time.
    const registry = new DeviceRegistry()
    const first = registry.createToken('cave', 'peer-a', T0)
    const second = registry.createToken('cave', 'peer-a', T0)
    expect(registry.claim(first, 'iPhone', T0)).toBeNull()
    expect(registry.claim(second, 'iPhone', T0)).not.toBeNull()
  })

  test("another owner's code, or the same owner's in another room, is untouched", () => {
    const registry = new DeviceRegistry()
    const theirs = registry.createToken('cave', 'peer-b', T0)
    const elsewhere = registry.createToken('keep', 'peer-a', T0)
    registry.createToken('cave', 'peer-a', T0)
    expect(registry.claim(theirs, 'Pixel', T0)).not.toBeNull()
    expect(registry.claim(elsewhere, 'iPad', T0)).not.toBeNull()
  })
})
