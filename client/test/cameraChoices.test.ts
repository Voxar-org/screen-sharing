import { describe, expect, test } from 'vitest'
import { cameraPicker, phoneCameras, startCamera } from '../src/cameraChoices.js'

// A phone lists every lens and every lens combination as a camera of its own.
// A person picks front or back; the phone's own virtual cameras switch lenses
// by themselves as they zoom.

const cam = (label: string) => ({ deviceId: label.toLowerCase().replace(/ /g, '-'), label })

const iphone = [
  'Front Ultra Wide Camera',
  'Back Triple Camera',
  'Back Dual Wide Camera',
  'Back Ultra Wide Camera',
  'Back Dual Camera',
  'Back Camera',
  'Front Camera',
  'Back Telephoto Camera',
].map(cam)

describe("a phone's cameras, as a person picks them", () => {
  test('front and back, each the camera that does the most', () => {
    expect(phoneCameras(iphone)).toEqual([
      { label: 'Front', deviceId: 'front-camera' },
      { label: 'Back', deviceId: 'back-triple-camera' },
    ])
  })

  test('an older iPhone: the best back camera it has', () => {
    expect(phoneCameras(['Front Camera', 'Back Camera', 'Back Dual Camera'].map(cam))).toEqual([
      { label: 'Front', deviceId: 'front-camera' },
      { label: 'Back', deviceId: 'back-dual-camera' },
    ])
  })

  test('Android names its cameras by where they face', () => {
    expect(phoneCameras(['camera2 1, facing front', 'camera2 0, facing back', 'camera2 2, facing back'].map(cam))).toEqual([
      { label: 'Front', deviceId: 'camera2-1,-facing-front' },
      { label: 'Back', deviceId: 'camera2-0,-facing-back' },
    ])
  })

  test('CONTROL: a computer keeps its cameras as they are — they are different devices', () => {
    expect(phoneCameras(['FaceTime HD Camera', 'Logitech BRIO'].map(cam))).toBeNull()
    expect(phoneCameras(['Front Camera', 'OBS Virtual Camera'].map(cam))).toBeNull()
  })
})

describe('the camera Start video turns on', () => {
  test("a phone's front camera: you see yourself first", () => {
    expect(startCamera(iphone)).toBe('front-camera')
  })

  test("a computer's first camera; any camera before the list is known", () => {
    expect(startCamera(['FaceTime HD Camera', 'Logitech BRIO'].map(cam))).toBe('facetime-hd-camera')
    expect(startCamera([])).toBe('')
  })
})

describe('a camera picker', () => {
  test("offers a phone's sides, and shows the camera on as its side, whichever lens it is", () => {
    expect(cameraPicker(iphone, 'back-ultra-wide-camera')).toEqual({
      options: [
        { label: 'Front', deviceId: 'front-camera' },
        { label: 'Back', deviceId: 'back-triple-camera' },
      ],
      selected: 'back-triple-camera',
    })
    expect(cameraPicker(iphone, null).selected).toBe('')
  })

  test("offers a computer's cameras by name, unnamed ones numbered", () => {
    const cams = [cam('FaceTime HD Camera'), { deviceId: 'x', label: '' }]
    expect(cameraPicker(cams, 'x')).toEqual({
      options: [
        { label: 'FaceTime HD Camera', deviceId: 'facetime-hd-camera' },
        { label: 'Camera 2', deviceId: 'x' },
      ],
      selected: 'x',
    })
  })
})
