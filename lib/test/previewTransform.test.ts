import { describe, expect, test } from 'vitest'
import { FULL_FRAME } from '../src/framing.js'
import { previewTransform } from '../src/videoElements.js'

// Your own tile plays the camera itself, moved and clipped by CSS to the
// region you framed: nothing drawn in between, so it follows your fingers at
// once and nothing in the crop pipeline can blank it.

describe('the CSS that shows a framed region of your own camera', () => {
  test('the whole picture: nothing, or only the mirror', () => {
    expect(previewTransform(FULL_FRAME, false)).toBe('')
    expect(previewTransform(FULL_FRAME, true)).toBe('scaleX(-1)')
  })

  test('a region: moved to the middle, then enlarged', () => {
    expect(previewTransform({ scale: 2, cx: 0.25, cy: 0.25 }, false)).toBe('scale(2) translate(25%, 25%)')
    expect(previewTransform({ scale: 4, cx: 0.5, cy: 0.75 }, false)).toBe('scale(4) translate(0%, -25%)')
  })

  test('mirrored last, so the region is the camera’s, shown as a mirror', () => {
    expect(previewTransform({ scale: 2, cx: 0.25, cy: 0.25 }, true)).toBe('scaleX(-1) scale(2) translate(25%, 25%)')
  })
})
