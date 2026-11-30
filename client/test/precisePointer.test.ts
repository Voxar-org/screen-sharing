import { describe, expect, test } from 'vitest'
import { inputAfterKey, inputAfterPointer, isPrecisePointer } from '../src/precisePointer.js'

describe('isPrecisePointer: who gets the handles', () => {
  test('a pen and a mouse do, a finger does not', () => {
    expect(isPrecisePointer('pen')).toBe(true)
    expect(isPrecisePointer('mouse')).toBe(true)
    expect(isPrecisePointer('touch')).toBe(false)
  })

  test('a pointerType the spec permits but we do not recognise counts as precise', () => {
    // Pointer Events L3 allows the empty string when the device cannot be
    // determined, and vendor-prefixed values. An enumeration of the precise
    // types matched neither branch for these and left the mode stale, so a
    // stylus reporting one of them got a finger's chrome and no way to resize.
    expect(isPrecisePointer('')).toBe(true)
    expect(isPrecisePointer('moz-stylus')).toBe(true)
    expect(isPrecisePointer('unknown-future-device')).toBe(true)
  })

  test("it is the finger that is special, not the list of devices we thought of", () => {
    // The property that must survive a rewrite: exactly one input is excluded.
    // Anyone reintroducing an allow-list breaks this.
    const excluded = ['pen', 'mouse', 'touch', '', 'vendor-x'].filter((t) => !isPrecisePointer(t))
    expect(excluded).toEqual(['touch'])
  })
})

describe('the last input actually used', () => {
  test('a touch says touch; a pen or mouse says precise', () => {
    expect(inputAfterPointer('touch')).toBe('touch')
    expect(inputAfterPointer('pen')).toBe('precise')
    expect(inputAfterPointer('mouse')).toBe('precise')
  })

  test('a key press says precise — the half a naive implementation drops', () => {
    // dndtable#364, dndtable's owner: "Show them if touch is used. HIDE THEM IF KEYBOARD IS
    // USED." Both tablets at this table have keyboards, so this is not a
    // hypothetical: it is the same device, minutes apart.
    expect(inputAfterKey()).toBe('precise')
  })

  test('it is a rule about behaviour, not about hardware', () => {
    // The capability probe this deliberately is NOT. maxTouchPoints answers
    // "could this device touch", which is true of every device at this table
    // and answers a different question. The same device says touch and then
    // precise as the person picks up a pen.
    expect(['touch', 'pen', 'touch', 'mouse'].map(inputAfterPointer)).toEqual([
      'touch',
      'precise',
      'touch',
      'precise',
    ])
  })
})
