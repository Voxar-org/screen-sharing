import { describe, expect, test } from 'vitest'
import { drawnWidth } from '../src/videoElements.js'

// How wide a video's picture is drawn — what the sender should send, no more
// and no less. Not the element's box: the picture can overflow it (filling a
// box of another shape, `cover`) or sit inside it (`contain`).

describe('how wide the picture is drawn', () => {
  test('filling a box of its own shape: the box', () => {
    expect(drawnWidth({ width: 320, height: 180 }, 1280, 720, 'cover')).toBe(320)
  })

  test('an upright phone picture filling a wide box: as wide as it is stretched, overflow and all', () => {
    // 9:16 filling 320×180 is scaled to 320 wide (and cropped top and bottom).
    expect(drawnWidth({ width: 320, height: 180 }, 720, 1280, 'cover')).toBe(320)
    // A wide picture filling a tall box is scaled to its height: wider than the box.
    expect(drawnWidth({ width: 180, height: 320 }, 1280, 720, 'cover')).toBeCloseTo(568.9, 1)
  })

  test('fitted inside a box of another shape: only as wide as it shows', () => {
    expect(drawnWidth({ width: 320, height: 180 }, 720, 1280, 'contain')).toBeCloseTo(101.25, 2)
    expect(drawnWidth({ width: 320, height: 180 }, 1280, 720, 'contain')).toBe(320)
  })

  test('before the picture has a size: the box', () => {
    expect(drawnWidth({ width: 320, height: 180 }, 0, 0, 'cover')).toBe(320)
  })
})

test('a picture stretched to its box is drawn as wide as the box', () => {
  expect(drawnWidth({ width: 300, height: 300 }, 1280, 720, 'fill')).toBe(300)
})
