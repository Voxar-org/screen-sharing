import { afterEach, describe, expect, test, vi } from 'vitest'
import { facingOf, isMirrored } from '../src/videoElements.js'
import { startedSession } from './fakeSession.js'

// Your own camera is shown as a mirror only when it faces you: a back camera
// shown mirrored has every sign and every street reading backwards.

afterEach(() => vi.unstubAllGlobals())

describe('which way a camera faces', () => {
  test('as the browser says, or else as its name says', () => {
    expect(facingOf('environment', 'Camera')).toBe('environment')
    expect(facingOf('user', 'Back Camera')).toBe('user')
    expect(facingOf(undefined, 'Back Camera')).toBe('environment')
    expect(facingOf(undefined, 'Rear Camera 2')).toBe('environment')
    expect(facingOf(undefined, 'Front Camera')).toBe('user')
    expect(facingOf(undefined, 'FaceTime HD Camera')).toBe(null)
  })

  test('a camera session reports it for each of our cameras', async () => {
    const { session } = startedSession()
    await session.enableCamera('back-wide')
    await session.enableCamera('front-1')
    await session.enableCamera('cam-1')
    expect(session.getSnapshot().localFeeds.map((f) => f.facing)).toEqual(['environment', 'user', null])
    session.stop()
  })
})

describe('mirroring', () => {
  test('our own camera, unless it faces away; never anyone else', () => {
    expect(isMirrored(null, 'user')).toBe(true)
    // A webcam that does not say which way it faces is facing us.
    expect(isMirrored(null, null)).toBe(true)
    expect(isMirrored(null, 'environment')).toBe(false)
    expect(isMirrored('bob', null)).toBe(false)
  })
})
