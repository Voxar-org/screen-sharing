import { expect, test } from 'vitest'
import { TileSettings } from '../src/tileSettings.js'

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}

test('window backdrop opacity defaults to subtle-but-visible and clamps into [0,1]', () => {
  const storage = memoryStorage()
  const s = new TileSettings(storage)
  expect(s.plateOpacity).toBe(0.3)
  s.plateOpacity = 0.4
  expect(new TileSettings(storage).plateOpacity).toBe(0.4)
  s.plateOpacity = 7
  expect(s.plateOpacity).toBe(1)
  s.plateOpacity = -2
  expect(s.plateOpacity).toBe(0)
  storage.setItem('screen-sharing:plate-opacity', 'junk')
  expect(new TileSettings(storage).plateOpacity).toBe(0.3)
})
