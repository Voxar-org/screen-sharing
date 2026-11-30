import { describe, expect, test } from 'vitest'
import {
  controlPatch,
  DEFAULT_DEVICE_SETTINGS,
  describeCameras,
  loadDeviceSettings,
  RESOLUTIONS,
  saveDeviceSettings,
  sanitizePatch,
} from '../src/deviceControl.js'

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

const zoom = { min: 1, max: 8, step: 0.1 }

describe('sanitizePatch', () => {
  test('valid fields pass through', () => {
    expect(
      sanitizePatch(
        { camOn: false, micOn: true, gain: 1.5, resolution: '1080p', zoom: 2, cameraId: 'cam-a' },
        zoom,
      ),
    ).toEqual({
      camOn: false,
      micOn: true,
      gain: 1.5,
      resolution: '1080p',
      zoom: 2,
      cameraId: 'cam-a',
    })
  })

  test('garbage is stripped, not thrown', () => {
    expect(sanitizePatch(null, zoom)).toEqual({})
    expect(sanitizePatch('wat', zoom)).toEqual({})
    expect(
      sanitizePatch(
        { camOn: 'yes', gain: 'loud', resolution: '8k', cameraId: 42, extra: true },
        zoom,
      ),
    ).toEqual({})
  })

  test('cameraId accepts an id or null (the system default) and rejects junk', () => {
    expect(sanitizePatch({ cameraId: null }, zoom)).toEqual({ cameraId: null })
    expect(sanitizePatch({ cameraId: '' }, zoom)).toEqual({})
    expect(sanitizePatch({ cameraId: 'x'.repeat(600) }, zoom)).toEqual({})
  })

  test('gain is clamped to 0..2', () => {
    expect(sanitizePatch({ gain: -3 }, zoom)).toEqual({ gain: 0 })
    expect(sanitizePatch({ gain: 99 }, zoom)).toEqual({ gain: 2 })
    expect(sanitizePatch({ gain: Number.NaN }, zoom)).toEqual({})
  })

  test('zoom is clamped to the camera range and dropped without one', () => {
    expect(sanitizePatch({ zoom: 100 }, zoom)).toEqual({ zoom: 8 })
    expect(sanitizePatch({ zoom: 0.5 }, zoom)).toEqual({ zoom: 1 })
    expect(sanitizePatch({ zoom: 2 }, null)).toEqual({})
  })

  test('every resolution preset is accepted', () => {
    for (const key of Object.keys(RESOLUTIONS)) {
      expect(sanitizePatch({ resolution: key }, zoom)).toEqual({ resolution: key })
    }
  })
})

describe('controlPatch (device-side gate)', () => {
  test('accepts dev-ctl only from the owner', () => {
    const data = { kind: 'dev-ctl', patch: { micOn: false } }
    expect(controlPatch('owner', 'owner', data, zoom)).toEqual({ micOn: false })
    expect(controlPatch('someone-else', 'owner', data, zoom)).toBeNull()
  })

  test('rejects non-control payloads', () => {
    expect(controlPatch('owner', 'owner', { kind: 'feeds' }, zoom)).toBeNull()
    expect(controlPatch('owner', 'owner', null, zoom)).toBeNull()
  })
})

describe('describeCameras', () => {
  test('keeps video inputs only, in order, with their labels', () => {
    expect(
      describeCameras([
        { kind: 'videoinput', deviceId: 'back', label: 'Back Camera' },
        { kind: 'audioinput', deviceId: 'mic', label: 'Mic' },
        { kind: 'videoinput', deviceId: 'front', label: 'Front Camera' },
        { kind: 'audiooutput', deviceId: 'spk', label: 'Speaker' },
      ]),
    ).toEqual([
      { deviceId: 'back', label: 'Back Camera' },
      { deviceId: 'front', label: 'Front Camera' },
    ])
  })

  test('unlabeled cameras get a positional name', () => {
    // Labels stay empty until a capture permission is granted (Safari).
    expect(
      describeCameras([
        { kind: 'videoinput', deviceId: 'a', label: '' },
        { kind: 'videoinput', deviceId: 'b', label: '' },
      ]),
    ).toEqual([
      { deviceId: 'a', label: 'Camera 1' },
      { deviceId: 'b', label: 'Camera 2' },
    ])
  })

  test('cameras without an id are dropped — they cannot be selected', () => {
    expect(describeCameras([{ kind: 'videoinput', deviceId: '', label: 'Ghost' }])).toEqual([])
  })
})

describe('settings persistence', () => {
  test('the microphone starts muted so a device never opens a hot mic', () => {
    expect(DEFAULT_DEVICE_SETTINGS.micOn).toBe(false)
    expect(loadDeviceSettings(new MemoryStorage()).micOn).toBe(false)
  })

  test('an unmuted mic does not survive a page load', () => {
    const storage = new MemoryStorage()
    saveDeviceSettings(storage, { ...DEFAULT_DEVICE_SETTINGS, micOn: true, gain: 1.4 })
    const loaded = loadDeviceSettings(storage)
    expect(loaded.micOn).toBe(false)
    expect(loaded.gain).toBe(1.4) // everything else is remembered
  })

  test('round-trips settings', () => {
    const storage = new MemoryStorage()
    const settings = { ...DEFAULT_DEVICE_SETTINGS, gain: 0.5, camOn: false }
    saveDeviceSettings(storage, settings)
    expect(loadDeviceSettings(storage)).toEqual(settings)
  })

  test('missing or corrupt storage falls back to defaults', () => {
    const storage = new MemoryStorage()
    expect(loadDeviceSettings(storage)).toEqual(DEFAULT_DEVICE_SETTINGS)
    storage.setItem('screen-sharing:device-settings', '{broken')
    expect(loadDeviceSettings(storage)).toEqual(DEFAULT_DEVICE_SETTINGS)
    storage.setItem('screen-sharing:device-settings', JSON.stringify({ gain: 'loud', camOn: false }))
    expect(loadDeviceSettings(storage)).toEqual({ ...DEFAULT_DEVICE_SETTINGS, camOn: false })
  })
})
