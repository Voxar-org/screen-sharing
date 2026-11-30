import { describe, expect, test } from 'vitest'
import { SPEAKING_HOLD_MS, SpeakingGate } from '../src/speakingGate.js'

describe('SpeakingGate', () => {
  test('speech registers immediately', () => {
    const gate = new SpeakingGate()
    gate.observe('a', true, 0)
    expect([...gate.speaking(0)]).toEqual(['a'])
  })

  test('the gaps between words do not drop the indicator', () => {
    const gate = new SpeakingGate()
    gate.observe('a', true, 0)
    // Silence between syllables: a raw threshold would flicker here.
    for (let t = 150; t <= SPEAKING_HOLD_MS - 150; t += 150) {
      gate.observe('a', false, t)
      expect(gate.speaking(t).has('a')).toBe(true)
    }
  })

  test('the indicator releases once the hold expires', () => {
    const gate = new SpeakingGate()
    gate.observe('a', true, 0)
    gate.observe('a', false, SPEAKING_HOLD_MS + 1)
    expect(gate.speaking(SPEAKING_HOLD_MS + 1).has('a')).toBe(false)
  })

  test('each new word extends the hold', () => {
    const gate = new SpeakingGate()
    gate.observe('a', true, 0)
    gate.observe('a', true, 600)
    // Without the extension this would already have released.
    expect(gate.speaking(900).has('a')).toBe(true)
    expect(gate.speaking(600 + SPEAKING_HOLD_MS + 1).has('a')).toBe(false)
  })

  test('speakers are independent', () => {
    const gate = new SpeakingGate()
    gate.observe('a', true, 0)
    gate.observe('b', false, 0)
    expect([...gate.speaking(0)]).toEqual(['a'])
    gate.observe('b', true, 100)
    expect([...gate.speaking(100)].sort()).toEqual(['a', 'b'])
  })

  test('forgetting a peer clears it immediately', () => {
    const gate = new SpeakingGate()
    gate.observe('a', true, 0)
    gate.forget('a')
    expect(gate.speaking(0).has('a')).toBe(false)
  })

  test('a released speaker is dropped, not remembered forever', () => {
    const gate = new SpeakingGate()
    gate.observe('a', true, 0)
    gate.speaking(SPEAKING_HOLD_MS + 1)
    expect(gate.size).toBe(0)
  })
})
