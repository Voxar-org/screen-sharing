import { createHmac } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { iceServersFor, turnConfigFromEnv } from '../src/turn.js'

// TURN credentials follow the coturn REST convention
// (draft-uberti-behave-turn-rest-00): username is "<unix expiry>:<id>" and the
// credential is base64(HMAC-SHA1(secret, username)). coturn recomputes the same
// HMAC from its static-auth-secret, so nothing is stored or synchronised — but
// that also means a format mistake fails only at relay time, on someone else's
// network. Hence these tests.

const SECRET = 'test-secret'
const URIS = ['turn:relay.example:3478?transport=udp', 'turn:relay.example:3478?transport=tcp']

describe('turnConfigFromEnv', () => {
  test('is absent when no secret is configured, so dev needs no TURN', () => {
    expect(turnConfigFromEnv({})).toBeUndefined()
    expect(turnConfigFromEnv({ TURN_URIS: URIS.join(',') })).toBeUndefined()
  })

  test('needs both a secret and at least one uri', () => {
    expect(turnConfigFromEnv({ TURN_SECRET: SECRET })).toBeUndefined()
  })

  test('splits the uri list and trims blanks', () => {
    const config = turnConfigFromEnv({
      TURN_SECRET: SECRET,
      TURN_URIS: ` ${URIS[0]} , ${URIS[1]} ,`,
    })
    expect(config).toMatchObject({ secret: SECRET, uris: URIS })
  })

  test('credential lifetime defaults to hours, and is overridable', () => {
    const fallback = turnConfigFromEnv({ TURN_SECRET: SECRET, TURN_URIS: URIS[0] })
    expect(fallback?.ttlSeconds).toBeGreaterThanOrEqual(3600)
    const explicit = turnConfigFromEnv({
      TURN_SECRET: SECRET,
      TURN_URIS: URIS[0],
      TURN_TTL_SECONDS: '600',
    })
    expect(explicit?.ttlSeconds).toBe(600)
  })

  test('rejects a nonsense ttl rather than minting credentials that never expire', () => {
    expect(() =>
      turnConfigFromEnv({ TURN_SECRET: SECRET, TURN_URIS: URIS[0], TURN_TTL_SECONDS: 'soon' }),
    ).toThrow(/TURN_TTL_SECONDS/)
  })
})

describe('iceServersFor', () => {
  const config = { secret: SECRET, uris: URIS, ttlSeconds: 600 }
  const now = 1_700_000_000_000

  test('always offers STUN so direct paths are still discovered', () => {
    const servers = iceServersFor(undefined, 'peer-1', now)
    expect(servers.length).toBeGreaterThan(0)
    expect(servers.some((s) => s.urls.some((u) => u.startsWith('stun:')))).toBe(true)
    expect(servers.some((s) => s.urls.some((u) => u.startsWith('turn:')))).toBe(false)
  })

  test('mints a username of "<expiry>:<id>" with the expiry in unix seconds', () => {
    const [turn] = iceServersFor(config, 'peer-1', now).filter((s) =>
      s.urls.some((u) => u.startsWith('turn:')),
    )
    expect(turn.username).toBe(`${Math.floor(now / 1000) + 600}:peer-1`)
  })

  test('credential is base64 HMAC-SHA1 of the username, as coturn recomputes it', () => {
    const [turn] = iceServersFor(config, 'peer-1', now).filter((s) =>
      s.urls.some((u) => u.startsWith('turn:')),
    )
    const expected = createHmac('sha1', SECRET).update(turn.username as string).digest('base64')
    expect(turn.credential).toBe(expected)
  })

  test('offers every configured relay uri in one entry, as RTCConfiguration expects', () => {
    const [turn] = iceServersFor(config, 'peer-1', now).filter((s) =>
      s.urls.some((u) => u.startsWith('turn:')),
    )
    expect(turn.urls).toEqual(URIS)
  })

  test('different peers get different credentials, so one can be revoked in isolation', () => {
    const first = iceServersFor(config, 'peer-1', now)
    const second = iceServersFor(config, 'peer-2', now)
    expect(first).not.toEqual(second)
  })

  test('never leaks the shared secret itself', () => {
    const serialized = JSON.stringify(iceServersFor(config, 'peer-1', now))
    expect(serialized).not.toContain(SECRET)
  })
})
