import { describe, expect, test } from 'vitest'
import type { Peer, RemoteDevice } from '@screen-sharing/protocol'
import { colorFor, displayName, feedOwner } from '../src/feedViews.js'

const peers: Peer[] = [{ id: 'p1', name: 'Bob' }, { id: 'p2' }]
const devices: RemoteDevice[] = [
  { id: 'device:1', ownerId: 'p1', label: 'iPhone', online: true },
  { id: 'device:2', ownerId: 'gone', label: 'Tab S9', online: true },
]

describe('feedOwner', () => {
  test('a peer feed carries their name and colour', () => {
    expect(feedOwner('p1', peers, devices)).toEqual({ title: 'Bob', color: colorFor('p1'), speakingId: 'p1' })
  })

  test('a device feed is attributed to its owner with the device label', () => {
    expect(feedOwner('device:1', peers, devices)).toEqual({
      title: 'Bob · iPhone',
      color: colorFor('p1'),
      speakingId: 'device:1',
    })
  })

  test('a device whose owner left keeps a readable identity', () => {
    expect(feedOwner('device:2', peers, devices)).toEqual({
      title: 'Tab S9',
      color: '#888888',
      speakingId: 'device:2',
    })
  })

  test('an unknown peer resolves to nothing', () => {
    expect(feedOwner('ghost', peers, devices)).toBeNull()
  })
})

describe('names and colours', () => {
  test('a peer without a name is shown by id', () => {
    expect(displayName({ id: 'p2' })).toBe('p2')
  })

  test('a colour is stable for an id and differs between ids', () => {
    // The protocol carries no colour: it is derived, so everyone sees the
    // same person in the same colour without anyone choosing one.
    expect(colorFor('ann')).toBe(colorFor('ann'))
    expect(colorFor('ann')).not.toBe(colorFor('bob'))
    expect(colorFor('ann')).toMatch(/^hsl\(\d+ \d+% \d+%\)$/)
  })
})
