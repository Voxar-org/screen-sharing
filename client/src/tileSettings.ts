import type { KeyValueStorage } from '@screen-sharing/lib'

const PLATE_OPACITY_KEY = 'screen-sharing:plate-opacity'

/** How the video windows look on this screen; a viewer preference, not media. */
export class TileSettings {
  constructor(private storage: KeyValueStorage) {}

  /** Idle opacity of the video-window backdrops (dragging is always solid).
      Defaults subtle-but-visible so grouping is perceivable at rest. */
  get plateOpacity(): number {
    const raw = this.storage.getItem(PLATE_OPACITY_KEY)
    if (raw === null) return 0.3
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? Math.min(1, Math.max(0, parsed)) : 0.3
  }

  set plateOpacity(value: number) {
    this.storage.setItem(PLATE_OPACITY_KEY, String(Math.min(1, Math.max(0, value))))
  }
}
