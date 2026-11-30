import { DatabaseSync } from 'node:sqlite'
import type { DevicePersistence, StoredDevice } from './devices.js'

interface DeviceRow {
  device_id: string
  room_id: string
  owner_id: string
  label: string
  paired_at: number
  salt: string
  secret_hash: Uint8Array
}

/**
 * Device pairings on disk, so a restart does not unpair a phone propped up
 * somewhere it cannot re-scan a code from (dndtable#87).
 *
 * SQLite rather than a JSON file: every pairing and revocation is one row
 * written in its own transaction, so a crash mid-write cannot lose the other
 * pairings or resurrect a revoked one. The secret is stored only as a salted
 * hash, as in memory.
 */
export class SqliteDeviceStore implements DevicePersistence {
  private db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS devices (
        device_id   TEXT PRIMARY KEY,
        room_id     TEXT NOT NULL,
        owner_id    TEXT NOT NULL,
        label       TEXT NOT NULL,
        paired_at   INTEGER NOT NULL,
        salt        TEXT NOT NULL,
        secret_hash BLOB NOT NULL
      ) STRICT;
    `)
  }

  listDevices(): StoredDevice[] {
    const rows = this.db.prepare('SELECT * FROM devices ORDER BY paired_at').all() as unknown as DeviceRow[]
    return rows.map((row) => ({
      deviceId: row.device_id,
      roomId: row.room_id,
      ownerId: row.owner_id,
      label: row.label,
      pairedAt: row.paired_at,
      salt: row.salt,
      secretHash: Buffer.from(row.secret_hash),
    }))
  }

  saveDevice(device: StoredDevice): void {
    this.db
      .prepare(
        `INSERT INTO devices (device_id, room_id, owner_id, label, paired_at, salt, secret_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET
           room_id = excluded.room_id, owner_id = excluded.owner_id,
           label = excluded.label, paired_at = excluded.paired_at,
           salt = excluded.salt, secret_hash = excluded.secret_hash`,
      )
      .run(
        device.deviceId,
        device.roomId,
        device.ownerId,
        device.label,
        device.pairedAt,
        device.salt,
        device.secretHash,
      )
  }

  deleteDevice(deviceId: string): void {
    this.db.prepare('DELETE FROM devices WHERE device_id = ?').run(deviceId)
  }

  close(): void {
    this.db.close()
  }
}
