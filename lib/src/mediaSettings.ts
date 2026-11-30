import type { KeyValueStorage } from './storage.js'

/** Single owner of persisted media preferences. '' means system default.
 *  Keys are prefixed so a host page's own storage is never touched; a host
 *  running two independent calls on one origin gives each its own prefix. */
export class MediaSettings {
  constructor(
    private storage: KeyValueStorage,
    private prefix = 'screen-sharing:',
  ) {}

  private key(name: string): string {
    return this.prefix + name
  }

  get micId(): string {
    return this.storage.getItem(this.key('mic')) ?? ''
  }

  set micId(deviceId: string) {
    this.storage.setItem(this.key('mic'), deviceId)
  }

  get outputId(): string {
    return this.storage.getItem(this.key('out')) ?? ''
  }

  set outputId(deviceId: string) {
    this.storage.setItem(this.key('out'), deviceId)
  }

  get muted(): boolean {
    return this.storage.getItem(this.key('muted')) === '1'
  }

  set muted(value: boolean) {
    this.storage.setItem(this.key('muted'), value ? '1' : '0')
  }

  /**
   * Cameras the user had enabled, restored on rejoin. `id` is the runtime
   * deviceId (a first guess only — browsers rotate these between sessions,
   * Safari by design), `label` is the durable device identity used to
   * re-resolve it, and `key` is the camera's stable feed identity announced
   * to peers and used in tile layouts, so arrangements survive id rotation.
   */
  get savedCameras(): Array<{ id: string; label: string; key: string }> {
    try {
      const parsed: unknown = JSON.parse(this.storage.getItem(this.key('cams')) ?? '[]')
      if (!Array.isArray(parsed)) return []
      return parsed
        .map((entry) => {
          const record = entry as Record<string, unknown>
          if (typeof record?.id === 'string') {
            return {
              id: record.id,
              label: typeof record.label === 'string' ? record.label : '',
              key: typeof record.key === 'string' ? record.key : record.id,
            }
          }
          return null
        })
        .filter((entry): entry is { id: string; label: string; key: string } => entry !== null)
    } catch {
      return []
    }
  }

  set savedCameras(cameras: Array<{ id: string; label: string; key: string }>) {
    this.storage.setItem(this.key('cams'), JSON.stringify(cameras))
  }
}
