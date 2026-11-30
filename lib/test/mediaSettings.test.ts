import { describe, expect, test } from 'vitest'
import { MediaSettings } from '../src/mediaSettings.js'

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}

describe('MediaSettings', () => {
  test('defaults: system devices, unmuted, no cameras', () => {
    const s = new MediaSettings(memoryStorage())
    expect(s.micId).toBe('')
    expect(s.outputId).toBe('')
    expect(s.muted).toBe(false)
    expect(s.savedCameras).toEqual([])
  })

  test('persists values across instances sharing a storage', () => {
    const storage = memoryStorage()
    const a = new MediaSettings(storage)
    a.micId = 'mic-1'
    a.outputId = 'out-2'
    a.muted = true
    a.savedCameras = [{ id: 'cam-1', label: 'A', key: 'kA' }, { id: 'cam-2', label: 'B', key: 'kB' }]
    const b = new MediaSettings(storage)
    expect(b.micId).toBe('mic-1')
    expect(b.outputId).toBe('out-2')
    expect(b.muted).toBe(true)
    expect(b.savedCameras).toEqual([{ id: 'cam-1', label: 'A', key: 'kA' }, { id: 'cam-2', label: 'B', key: 'kB' }])
  })

  test('unmuting persists too', () => {
    const storage = memoryStorage()
    const a = new MediaSettings(storage)
    a.muted = true
    a.muted = false
    expect(new MediaSettings(storage).muted).toBe(false)
  })

  test('saved cameras carry id AND label — ids rotate between sessions', () => {
    const storage = memoryStorage()
    const a = new MediaSettings(storage)
    a.savedCameras = [{ id: 'abc', label: 'Front Camera', key: 'k1' }]
    expect(new MediaSettings(storage).savedCameras).toEqual([
      { id: 'abc', label: 'Front Camera', key: 'k1' },
    ])
  })

  test('saved cameras carry a stable feed key, independent of the rotating id', () => {
    const storage = memoryStorage()
    const a = new MediaSettings(storage)
    a.savedCameras = [{ id: 'runtime-1', label: 'Front', key: 'feed-uuid-1' }]
    expect(new MediaSettings(storage).savedCameras).toEqual([
      { id: 'runtime-1', label: 'Front', key: 'feed-uuid-1' },
    ])
  })

  test('entries of the wrong shape are dropped, the rest kept', () => {
    const storage = memoryStorage()
    storage.setItem('screen-sharing:cams', JSON.stringify(['bare-id', null, { id: 'ok', label: 'L', key: 'k' }]))
    expect(new MediaSettings(storage).savedCameras).toEqual([{ id: 'ok', label: 'L', key: 'k' }])
  })

  test('keys carry a prefix, so a host page\'s own storage is never touched', () => {
    const storage = memoryStorage()
    new MediaSettings(storage, 'call-a:').micId = 'm'
    expect(storage.getItem('call-a:mic')).toBe('m')
    expect(new MediaSettings(storage, 'call-b:').micId).toBe('')
  })

  test('corrupt camera list falls back to empty', () => {
    const storage = memoryStorage()
    storage.setItem('screen-sharing:cams', 'not json')
    expect(new MediaSettings(storage).savedCameras).toEqual([])
  })
})
