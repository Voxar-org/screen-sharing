import { expect, test } from 'vitest'
import { route } from '../src/navigation.js'

test('paths name the pages; a call is wherever the token says, not a path', () => {
  expect(route('/')).toEqual({ page: 'call' })
  expect(route('/device/abc123')).toEqual({ page: 'device', token: 'abc123', deviceId: null })
  expect(route('/device/d/device%3A42')).toEqual({ page: 'device', token: null, deviceId: 'device:42' })
})

test('anything else is missing, not a guess', () => {
  for (const path of ['/r/standup', '/device', '/device/d', '/x', '/device/%E0%A4%A']) {
    expect(route(path), path).toEqual({ page: 'missing' })
  }
})
