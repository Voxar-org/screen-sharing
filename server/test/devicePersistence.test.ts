import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { DeviceRegistry, DEVICE_TTL_MS, ABSENCE_GRACE_MS } from '../src/devices.js'
import { SqliteDeviceStore } from '../src/deviceStore.js'

/** dndtable#87: a phone propped against a monitor cannot re-scan a QR code, so what
 * has to survive a restart is the server's half of the pairing. These tests
 * stop and reopen the store the way a deploy does, rather than reusing one
 * registry, because a registry that never went away proves nothing. */

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.()
})

function dbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ss-devices-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'devices.sqlite')
}

/** A registry as a fresh process would build it: same file, new everything. */
function restart(path: string) {
  const store = new SqliteDeviceStore(path)
  cleanups.push(() => store.close())
  return { store, registry: new DeviceRegistry({ persistence: store }) }
}

const T0 = 1_000_000

describe('a pairing outlives the process that issued it', () => {
  test('the phone authenticates after a restart with the credential it already had', () => {
    const path = dbPath()
    const first = restart(path)
    const token = first.registry.createToken('cave', 'user-1', T0)
    const claimed = first.registry.claim(token, 'iPhone', T0)
    expect(claimed).not.toBeNull()
    first.store.close()
    cleanups.pop()

    const second = restart(path)
    const authed = second.registry.auth(claimed!.deviceId, claimed!.secret, T0 + 60_000)
    expect(authed).not.toBeNull()
    expect(authed!.roomId).toBe('cave')
    expect(authed!.ownerId).toBe('user-1')
    expect(authed!.label).toBe('iPhone')
    // pairedAt decides the 12h expiry, so it has to be the original moment and
    // not the moment the server came back.
    expect(authed!.pairedAt).toBe(T0)
  })

  test('a wrong secret is still refused after a restart', () => {
    const path = dbPath()
    const first = restart(path)
    const claimed = first.registry.claim(first.registry.createToken('cave', 'user-1', T0), 'iPhone', T0)!
    first.store.close()
    cleanups.pop()

    const second = restart(path)
    expect(second.registry.auth(claimed.deviceId, 'not-the-secret', T0 + 1000)).toBeNull()
    expect(second.registry.auth('no-such-device', claimed.secret, T0 + 1000)).toBeNull()
  })

  test('a revoked pairing does not come back when the server does', () => {
    const path = dbPath()
    const first = restart(path)
    const claimed = first.registry.claim(first.registry.createToken('cave', 'user-1', T0), 'iPhone', T0)!
    expect(first.registry.revoke(claimed.deviceId)).toBe(true)
    first.store.close()
    cleanups.pop()

    // The whole reason the pairing is stored rather than self-signed: a phone
    // holding a valid-looking credential must not outlive the revocation.
    const second = restart(path)
    expect(second.registry.auth(claimed.deviceId, claimed.secret, T0 + 1000)).toBeNull()
    expect(second.registry.listRoom('cave')).toEqual([])
  })

  test('unpairing a departed owner survives too', () => {
    const path = dbPath()
    const first = restart(path)
    const mine = first.registry.claim(first.registry.createToken('cave', 'user-1', T0), 'iPhone', T0)!
    const theirs = first.registry.claim(first.registry.createToken('cave', 'user-2', T0), 'Pixel', T0)!
    expect(first.registry.revokeForOwner('cave', 'user-1').map((d) => d.deviceId)).toEqual([
      mine.deviceId,
    ])
    first.store.close()
    cleanups.pop()

    const second = restart(path)
    expect(second.registry.auth(mine.deviceId, mine.secret, T0 + 1000)).toBeNull()
    expect(second.registry.auth(theirs.deviceId, theirs.secret, T0 + 1000)).not.toBeNull()
  })

  test('the 12-hour clock is not reset by a restart', () => {
    const path = dbPath()
    const first = restart(path)
    const claimed = first.registry.claim(first.registry.createToken('cave', 'user-1', T0), 'iPhone', T0)!
    first.store.close()
    cleanups.pop()

    const second = restart(path)
    const justInside = T0 + DEVICE_TTL_MS - 1
    expect(second.registry.auth(claimed.deviceId, claimed.secret, justInside)).not.toBeNull()
    expect(second.registry.auth(claimed.deviceId, claimed.secret, T0 + DEVICE_TTL_MS + 1)).toBeNull()
  })

  test('an expiry sweep after a restart forgets the pairing for good', () => {
    const path = dbPath()
    const first = restart(path)
    const claimed = first.registry.claim(first.registry.createToken('cave', 'user-1', T0), 'iPhone', T0)!
    first.store.close()
    cleanups.pop()

    const second = restart(path)
    const dead = second.registry.expire(T0 + DEVICE_TTL_MS + 1)
    expect(dead.map((d) => d.deviceId)).toEqual([claimed.deviceId])
    second.store.close()
    cleanups.pop()

    // Gone from the file, not merely from the map that swept it.
    const third = restart(path)
    expect(third.registry.auth(claimed.deviceId, claimed.secret, T0 + 1000)).toBeNull()
  })

  test('a room left empty long enough still loses its devices', () => {
    const path = dbPath()
    const { registry } = restart(path)
    const claimed = registry.claim(registry.createToken('cave', 'user-1', T0), 'iPhone', T0)!
    registry.peersGone('cave', T0)
    expect(registry.expire(T0 + ABSENCE_GRACE_MS + 1).map((d) => d.deviceId)).toEqual([
      claimed.deviceId,
    ])
  })

  test('a room nobody returns to after a restart still loses its devices', () => {
    // A process that just started has nobody connected, so every stored room
    // is empty as of now. Without starting the clock here, a room that no peer
    // ever rejoins keeps its phones paired for the full 12 hours: the absence
    // rule only ran when a peer left, and after a restart none ever will.
    const path = dbPath()
    const first = restart(path)
    const claimed = first.registry.claim(first.registry.createToken('cave', 'user-1', T0), 'iPhone', T0)!
    first.store.close()
    cleanups.pop()

    const store = new SqliteDeviceStore(path)
    cleanups.push(() => store.close())
    const reloaded = new DeviceRegistry({ persistence: store, loadedAt: T0 + 1000 })
    expect(reloaded.expire(T0 + 1000 + ABSENCE_GRACE_MS + 1).map((d) => d.deviceId)).toEqual([
      claimed.deviceId,
    ])
  })

  test('a peer back after the restart stops that clock', () => {
    const path = dbPath()
    const first = restart(path)
    const claimed = first.registry.claim(first.registry.createToken('cave', 'user-1', T0), 'iPhone', T0)!
    first.store.close()
    cleanups.pop()

    const store = new SqliteDeviceStore(path)
    cleanups.push(() => store.close())
    const reloaded = new DeviceRegistry({ persistence: store, loadedAt: T0 })
    reloaded.peersBack('cave')
    expect(reloaded.expire(T0 + ABSENCE_GRACE_MS + 1)).toEqual([])
    expect(reloaded.auth(claimed.deviceId, claimed.secret, T0 + ABSENCE_GRACE_MS + 2)).not.toBeNull()
  })

  test('labels stay unique across a restart', () => {
    const path = dbPath()
    const first = restart(path)
    first.registry.claim(first.registry.createToken('cave', 'user-1', T0), 'iPhone', T0)
    first.store.close()
    cleanups.pop()

    // Two phones of the same model, one paired either side of a deploy: the
    // room still has to be able to tell the feeds apart.
    const second = restart(path)
    const later = second.registry.claim(second.registry.createToken('cave', 'user-1', T0), 'iPhone', T0)!
    expect(later.label).toBe('iPhone 2')
  })

  test('without a store it behaves exactly as it did before', () => {
    const registry = new DeviceRegistry()
    const claimed = registry.claim(registry.createToken('cave', 'user-1', T0), 'iPhone', T0)!
    expect(registry.auth(claimed.deviceId, claimed.secret, T0 + 1000)).not.toBeNull()
    expect(registry.listRoom('cave').map((d) => d.label)).toEqual(['iPhone'])
  })
})
