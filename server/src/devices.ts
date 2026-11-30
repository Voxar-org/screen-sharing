import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { DEVICE_ID_PREFIX } from '@screen-sharing/protocol'

/**
 * How long a pairing TOKEN is offerable before it must be minted again. It is
 * the QR code's life, not the device's: it covers walking a phone over and
 * scanning, and a token that outlives that is a spare key on a screen.
 *
 * Five minutes is dndtable's number, carried over unchanged; it was an agent's
 * choice there too (dndtable#132), not anyone's ruling.
 */
export const TOKEN_TTL_MS = 5 * 60_000

/**
 * The fixed life of a pairing, after which a device must be paired again even if
 * the room has been busy throughout. dndtable's spec (dndtable#29): a device
 * "expires on its own — both after a fixed life and shortly after the table
 * empties". This is the first half; ABSENCE_GRACE_MS below is the second. The
 * 12 hours itself is unattributed there (dndtable#132).
 */
export const DEVICE_TTL_MS = 12 * 3_600_000

/**
 * How long a pairing survives with no peer connected to its room — the
 * "shortly after the table empties" half of the rule. A phone taped to a shelf
 * should stop being a camera once the call is over, without anyone having to
 * remember it. Ten minutes was the dndtable owner's ruling (dndtable#132).
 */
export const ABSENCE_GRACE_MS = 10 * 60_000

export interface DeviceRecord {
  deviceId: string
  roomId: string
  ownerId: string
  label: string
  pairedAt: number
}

interface PairingToken {
  roomId: string
  ownerId: string
  expiresAt: number
}

export interface StoredDevice extends DeviceRecord {
  salt: string
  secretHash: Buffer
}

/** What durable storage owes the registry. `SqliteDeviceStore` satisfies it; keeping it an
 * interface is what lets pairing logic stay testable without SQLite. */
export interface DevicePersistence {
  listDevices(): StoredDevice[]
  saveDevice(device: StoredDevice): void
  deleteDevice(deviceId: string): void
}

export interface DeviceRegistryOptions {
  /** Absent in unit tests and in any caller that does not want pairings to
   * outlive the process; present, every pairing survives a restart
   * (dndtable#87). */
  persistence?: DevicePersistence
  /** When the stored pairings were loaded — the moment every stored room
   * became empty as far as this process knows. Defaults to Date.now(). */
  loadedAt?: number
}

function hashSecret(secret: string, salt: string): Buffer {
  return createHash('sha256').update(`${salt}:${secret}`).digest()
}

/**
 * Pairing credentials for remote camera/mic devices. Pure bookkeeping — every
 * method takes `now` so expiry is testable without timers; the caller owns
 * the sweep cadence (call expire() periodically) and all side effects.
 */
export class DeviceRegistry {
  private tokens = new Map<string, PairingToken>()
  private devices = new Map<string, StoredDevice>()
  /** roomId -> when its last peer socket closed. */
  private absentSince = new Map<string, number>()
  private readonly persistence?: DevicePersistence

  /**
   * Pairings are read once, here, and served from memory afterwards: a room
   * has a handful of devices and every lookup is on the socket path.
   *
   * Pairing *tokens* are deliberately not durable. A token is a five-minute QR
   * code held by a person standing next to the device, who can tap the button again;
   * the phone propped against a monitor holds a credential, not a token, and
   * that is the case a restart must not break.
   *
   * `absentSince` is not durable, and is not needed to be: a process that has
   * just started has nobody connected, so every stored room is empty as of
   * `loadedAt` and its ten-minute clock starts there. Starting it only when a
   * peer next leaves — dndtable's reading — failed open: a room nobody rejoins
   * after a restart never had a peer leave, and kept its devices for the full
   * twelve hours. A peer arriving stops the clock as usual (`peersBack`).
   */
  constructor(options: DeviceRegistryOptions = {}) {
    this.persistence = options.persistence
    const loadedAt = options.loadedAt ?? Date.now()
    for (const device of options.persistence?.listDevices() ?? []) {
      this.devices.set(device.deviceId, device)
      this.absentSince.set(device.roomId, loadedAt)
    }
  }

  /** Mint a pairing code. An owner holds one pending code per room: asking
   *  again replaces the earlier one, so a client asking in a loop cannot grow
   *  this map between sweeps, and only the code on screen works. */
  createToken(roomId: string, ownerId: string, now: number): string {
    for (const [token, pending] of this.tokens) {
      if (pending.roomId === roomId && pending.ownerId === ownerId) this.tokens.delete(token)
    }
    const token = randomBytes(16).toString('hex')
    this.tokens.set(token, { roomId, ownerId, expiresAt: now + TOKEN_TTL_MS })
    return token
  }

  /** The room a pending code would pair into, without spending it. */
  tokenRoom(token: string): string | undefined {
    return this.tokens.get(token)?.roomId
  }

  claim(token: string, label: string, now: number): (DeviceRecord & { secret: string }) | null {
    const pending = this.tokens.get(token)
    if (!pending) return null
    this.tokens.delete(token) // single-use, spent even when expired
    if (now > pending.expiresAt) return null
    const secret = randomBytes(24).toString('hex')
    const salt = randomBytes(8).toString('hex')
    const record: DeviceRecord = {
      // Under the reserved prefix, so no token subject can collide with it.
      deviceId: `${DEVICE_ID_PREFIX}${randomUUID()}`,
      roomId: pending.roomId,
      ownerId: pending.ownerId,
      label: this.uniqueLabel(pending.roomId, label),
      pairedAt: now,
    }
    const stored: StoredDevice = { ...record, salt, secretHash: hashSecret(secret, salt) }
    this.devices.set(record.deviceId, stored)
    this.persistence?.saveDevice(stored)
    return { ...record, secret }
  }

  /** Phones name themselves by model ("iPhone"), so a room can easily end up
      with several of the same. Number the repeats so people can tell which
      feed is which. */
  private uniqueLabel(roomId: string, label: string): string {
    const taken = new Set(
      [...this.devices.values()]
        .filter((device) => device.roomId === roomId)
        .map((device) => device.label),
    )
    if (!taken.has(label)) return label
    for (let n = 2; ; n++) {
      const candidate = `${label} ${n}`
      if (!taken.has(candidate)) return candidate
    }
  }

  auth(deviceId: string, secret: string, now: number): DeviceRecord | null {
    const stored = this.devices.get(deviceId)
    if (!stored || now > stored.pairedAt + DEVICE_TTL_MS) return null
    if (!timingSafeEqual(stored.secretHash, hashSecret(secret, stored.salt))) return null
    const { salt: _salt, secretHash: _hash, ...record } = stored
    return record
  }

  revoke(deviceId: string): boolean {
    const existed = this.devices.delete(deviceId)
    // Deleted from the file too, or a revoked phone would authenticate again
    // the next time the server starts — the guarantee
    // dndtable#73 exists for.
    if (existed) this.persistence?.deleteDevice(deviceId)
    return existed
  }

  listRoom(roomId: string): DeviceRecord[] {
    const out: DeviceRecord[] = []
    for (const { salt: _salt, secretHash: _hash, ...record } of this.devices.values()) {
      if (record.roomId === roomId) out.push(record)
    }
    return out
  }

  peersGone(roomId: string, now: number): void {
    this.absentSince.set(roomId, now)
  }

  peersBack(roomId: string): void {
    this.absentSince.delete(roomId)
  }

  /**
   * Unpairs everything one peer owns in one room, and returns what went.
   *
   * dndtable's rule (dndtable#73) is that a deliberate removal takes that
   * person's cameras with it, while a pairing that merely runs out of clock
   * does not. Here the deliberate removal is a peer pressing "leave". That is
   * why this is a separate door from `expire()` rather than a flag on it: they
   * answer different questions and only one of them is somebody going.
   *
   * Pending tokens are spent as well. A token is a device that does not exist
   * yet, and leaving one live would let the departed peer's phone finish
   * pairing seconds after they left.
   */
  revokeForOwner(roomId: string, ownerId: string): DeviceRecord[] {
    const dropped: DeviceRecord[] = []
    for (const [deviceId, device] of this.devices) {
      if (device.roomId !== roomId || device.ownerId !== ownerId) continue
      this.devices.delete(deviceId)
      this.persistence?.deleteDevice(deviceId)
      const { salt: _salt, secretHash: _hash, ...record } = device
      dropped.push(record)
    }
    for (const [token, pending] of this.tokens) {
      if (pending.roomId === roomId && pending.ownerId === ownerId) this.tokens.delete(token)
    }
    return dropped
  }

  /** Deletes and returns pairings dead by the 12h or room-absence rules. */
  expire(now: number): DeviceRecord[] {
    const dead: DeviceRecord[] = []
    for (const [deviceId, device] of this.devices) {
      const absentSince = this.absentSince.get(device.roomId)
      const abandoned = absentSince !== undefined && now > absentSince + ABSENCE_GRACE_MS
      if (abandoned || now > device.pairedAt + DEVICE_TTL_MS) {
        this.devices.delete(deviceId)
        this.persistence?.deleteDevice(deviceId)
        const { salt: _salt, secretHash: _hash, ...record } = device
        dead.push(record)
      }
    }
    for (const [token, pending] of this.tokens) {
      if (now > pending.expiresAt) this.tokens.delete(token)
    }
    return dead
  }
}
