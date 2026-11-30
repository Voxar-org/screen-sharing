import type { KeyValueStorage } from './storage.js'

/**
 * The remote-control vocabulary between a peer and their paired device,
 * carried inside rtc payloads:
 *   owner  → device: { kind: 'dev-ctl', patch: Partial<DeviceSettings> }
 *   owner  → device: { kind: 'dev-status-req' }
 *   device → owner:  { kind: 'dev-status', settings, caps }
 * The device validates everything here — the sender id is server-stamped,
 * but the payload itself is hostile input.
 */

export const RESOLUTIONS = {
  '360p': { width: 640, height: 360 },
  '540p': { width: 960, height: 540 },
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
} as const

export type ResolutionKey = keyof typeof RESOLUTIONS

export interface DeviceSettings {
  camOn: boolean
  micOn: boolean
  /** Send-side mic gain, 0..2 (1 = unity). */
  gain: number
  resolution: ResolutionKey
  /** null = camera default / zoom unsupported. */
  zoom: number | null
  /** Which camera to capture; null = whatever the device offers by default. */
  cameraId: string | null
}

export interface ZoomRange {
  min: number
  max: number
  step: number
}

export interface CameraOption {
  deviceId: string
  label: string
}

/** What the device reports it can do, alongside its current settings. */
export interface DeviceCaps {
  zoom: ZoomRange | null
  camLabel: string
  /** Every camera on the device, for the owner's picker. */
  cameras: CameraOption[]
}

export const DEFAULT_DEVICE_SETTINGS: DeviceSettings = {
  camOn: true,
  // A device is often placed somewhere away from its owner; it must never
  // start streaming room audio on its own. Someone unmutes it deliberately.
  micOn: false,
  gain: 1,
  resolution: '720p',
  zoom: null,
  cameraId: null,
}

const GAIN_MAX = 2
/** Device ids are opaque hashes (~44 chars in Chromium); this only rejects junk. */
const MAX_DEVICE_ID = 512

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function isResolutionKey(value: unknown): value is ResolutionKey {
  return typeof value === 'string' && value in RESOLUTIONS
}

/** Keep only well-typed, in-range fields of an untrusted settings patch. */
export function sanitizePatch(raw: unknown, zoomRange: ZoomRange | null): Partial<DeviceSettings> {
  if (typeof raw !== 'object' || raw === null) return {}
  const source = raw as Record<string, unknown>
  const patch: Partial<DeviceSettings> = {}
  if (typeof source.camOn === 'boolean') patch.camOn = source.camOn
  if (typeof source.micOn === 'boolean') patch.micOn = source.micOn
  if (typeof source.gain === 'number' && Number.isFinite(source.gain)) {
    patch.gain = clamp(source.gain, 0, GAIN_MAX)
  }
  if (isResolutionKey(source.resolution)) patch.resolution = source.resolution
  if (
    typeof source.zoom === 'number' &&
    Number.isFinite(source.zoom) &&
    zoomRange !== null
  ) {
    patch.zoom = clamp(source.zoom, zoomRange.min, zoomRange.max)
  }
  // Existence isn't checked here — cameras come and go (a USB cam unplugged
  // between the owner's click and the device applying it). Capture falls back
  // to the current camera if the id no longer resolves.
  if (source.cameraId === null) patch.cameraId = null
  else if (
    typeof source.cameraId === 'string' &&
    source.cameraId !== '' &&
    source.cameraId.length <= MAX_DEVICE_ID
  ) {
    patch.cameraId = source.cameraId
  }
  return patch
}

/** The selectable cameras out of an enumerateDevices() list. Labels are empty
    until a capture permission is granted, so unnamed ones get a position.
    Takes the plain shape rather than MediaDeviceInfo so it stays testable
    without a browser. */
export function describeCameras(
  devices: readonly { kind: string; deviceId: string; label: string }[],
): CameraOption[] {
  return devices
    .filter((device) => device.kind === 'videoinput' && device.deviceId !== '')
    .map((device, index) => ({
      deviceId: device.deviceId,
      label: device.label || `Camera ${index + 1}`,
    }))
}

/** Device-side gate for incoming control: only the owner (as stamped by the
    server) may steer the device; everything else is silently dropped. */
export function controlPatch(
  from: string,
  ownerId: string,
  data: unknown,
  zoomRange: ZoomRange | null,
): Partial<DeviceSettings> | null {
  if (from !== ownerId) return null
  if (typeof data !== 'object' || data === null) return null
  const payload = data as { kind?: unknown; patch?: unknown }
  if (payload.kind !== 'dev-ctl') return null
  return sanitizePatch(payload.patch, zoomRange)
}

/** What a device reports to its owner. */
export interface DeviceStatus {
  settings: DeviceSettings
  caps: DeviceCaps
}

const MAX_CAMERAS = 32

function isZoomRange(value: unknown): value is ZoomRange {
  const z = value as Record<string, unknown> | null
  return (
    typeof z === 'object' && z !== null &&
    Number.isFinite(z.min) && Number.isFinite(z.max) && Number.isFinite(z.step)
  )
}

/** Owner-side gate for a device's status report. The sender is a device the
    server stamped as ours, but its payload is still input from another
    machine: every field must have its type, or the report is not used. */
export function parseDeviceStatus(data: unknown): DeviceStatus | null {
  const payload = data as { kind?: unknown; settings?: unknown; caps?: unknown } | null
  if (typeof payload !== 'object' || payload === null || payload.kind !== 'dev-status') return null
  const caps = payload.caps as Record<string, unknown> | null
  if (typeof caps !== 'object' || caps === null) return null
  if (caps.zoom !== null && !isZoomRange(caps.zoom)) return null
  if (typeof caps.camLabel !== 'string') return null
  if (!Array.isArray(caps.cameras) || caps.cameras.length > MAX_CAMERAS) return null
  const cameras: CameraOption[] = []
  for (const camera of caps.cameras as unknown[]) {
    const c = camera as Record<string, unknown> | null
    if (typeof c !== 'object' || c === null || typeof c.deviceId !== 'string' || typeof c.label !== 'string') {
      return null
    }
    cameras.push({ deviceId: c.deviceId, label: c.label })
  }
  const s = payload.settings as Record<string, unknown> | null
  if (typeof s !== 'object' || s === null) return null
  if (typeof s.camOn !== 'boolean' || typeof s.micOn !== 'boolean') return null
  if (typeof s.gain !== 'number' || !Number.isFinite(s.gain)) return null
  if (!isResolutionKey(s.resolution)) return null
  if (s.zoom !== null && !(typeof s.zoom === 'number' && Number.isFinite(s.zoom))) return null
  if (s.cameraId !== null && typeof s.cameraId !== 'string') return null
  return {
    settings: {
      camOn: s.camOn,
      micOn: s.micOn,
      gain: s.gain,
      resolution: s.resolution,
      zoom: s.zoom as number | null,
      cameraId: s.cameraId as string | null,
    },
    caps: { zoom: (caps.zoom as ZoomRange | null) ?? null, camLabel: caps.camLabel, cameras },
  }
}

const SETTINGS_KEY = 'screen-sharing:device-settings'

export function loadDeviceSettings(storage: KeyValueStorage): DeviceSettings {
  let raw: unknown
  try {
    raw = JSON.parse(storage.getItem(SETTINGS_KEY) ?? '{}')
  } catch {
    return { ...DEFAULT_DEVICE_SETTINGS }
  }
  // Stored settings are our own, but a downgrade/edit could corrupt them;
  // sanitizing keeps startup deterministic. Zoom is re-clamped against the
  // real camera once capture starts, so accept any finite value here.
  const patch = sanitizePatch(raw, { min: 0, max: Number.MAX_SAFE_INTEGER, step: 1 })
  // Mute survives nothing: a page load (phone rebooted, browser restored the
  // tab) must not put a live mic in the room on its own.
  return { ...DEFAULT_DEVICE_SETTINGS, ...patch, micOn: false }
}

export function saveDeviceSettings(storage: KeyValueStorage, settings: DeviceSettings): void {
  storage.setItem(SETTINGS_KEY, JSON.stringify(settings))
}
