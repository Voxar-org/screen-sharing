import { SignJWT, UnsecuredJWT } from 'jose'
import { describe, expect, test } from 'vitest'
import { createTokenVerifier, mintToken, MIN_SECRET_LENGTH } from '../src/tokens.js'

// The host site owns user auth; this server only checks that the host vouched
// for someone. The token is a JWT signed with a secret the two share, so a
// host can mint one in any language with any JWT library. These tests are the
// contract that host code is written against.

const SECRET = 'x'.repeat(MIN_SECRET_LENGTH)
const key = new TextEncoder().encode(SECRET)
const NOW = 1_800_000_000_000
const verify = createTokenVerifier(SECRET, { now: () => NOW })

/** A token signed the way any JWT library would, not through our helper —
 * the helper must not be the only thing that produces acceptable tokens. */
function foreign(claims: Record<string, unknown>, expSeconds = NOW / 1000 + 60) {
  return new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setExpirationTime(expSeconds).sign(key)
}

describe('what a host must put in a token', () => {
  test('a subject and an expiry are enough', async () => {
    expect(await verify(await foreign({ sub: 'user-1' }))).toEqual({ sub: 'user-1' })
  })

  test('room, name and meta come through when present', async () => {
    const token = await foreign({ sub: 'u', room: 'standup', name: 'Ann', meta: { avatar: 'a.png' } })
    expect(await verify(token)).toEqual({ sub: 'u', room: 'standup', name: 'Ann', meta: { avatar: 'a.png' } })
  })

  test('claims this server does not know are ignored, not echoed', async () => {
    // Hosts put iss/aud/iat in by habit; none of them is anyone else's business.
    const token = await foreign({ sub: 'u', iss: 'host', aud: 'x', role: 'admin' })
    expect(await verify(token)).toEqual({ sub: 'u' })
  })

  test('a token with no expiry is refused: it would be a password', async () => {
    const token = await new SignJWT({ sub: 'u' }).setProtectedHeader({ alg: 'HS256' }).sign(key)
    expect(await verify(token)).toBeNull()
  })

  test('a token with no subject is refused: there is nobody to seat', async () => {
    expect(await verify(await foreign({ room: 'r' }))).toBeNull()
  })
})

describe('what is refused', () => {
  test('an expired token', async () => {
    expect(await verify(await foreign({ sub: 'u' }, NOW / 1000 - 1))).toBeNull()
  })

  test('a token signed with another secret', async () => {
    const other = new TextEncoder().encode('y'.repeat(MIN_SECRET_LENGTH))
    const token = await new SignJWT({ sub: 'u' })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime(NOW / 1000 + 60)
      .sign(other)
    expect(await verify(token)).toBeNull()
  })

  test('an unsigned token, whatever it claims', async () => {
    // alg "none" is the classic JWT hole: a verifier that trusts the header's
    // algorithm accepts a token anyone can write.
    const token = new UnsecuredJWT({ sub: 'u' }).setExpirationTime(NOW / 1000 + 60).encode()
    expect(await verify(token)).toBeNull()
  })

  test('garbage, without throwing', async () => {
    for (const bad of ['', 'a.b.c', 'not a token', '{}']) expect(await verify(bad)).toBeNull()
  })

  test('a subject that cannot be a peer id', async () => {
    for (const sub of ['', 'a b', 'device:1', 'x'.repeat(129)]) {
      expect(await verify(await foreign({ sub })), sub).toBeNull()
    }
  })

  test('a room that cannot be a room id', async () => {
    expect(await verify(await foreign({ sub: 'u', room: '../etc' }))).toBeNull()
  })

  test('a name or meta of the wrong shape or size', async () => {
    expect(await verify(await foreign({ sub: 'u', name: 42 }))).toBeNull()
    expect(await verify(await foreign({ sub: 'u', name: 'n'.repeat(129) }))).toBeNull()
    expect(await verify(await foreign({ sub: 'u', meta: ['a'] }))).toBeNull()
    // Meta is relayed to every peer on every join; it is a label, not a store.
    expect(await verify(await foreign({ sub: 'u', meta: { blob: 'x'.repeat(4096) } }))).toBeNull()
  })
})

describe('mintToken', () => {
  test('mints what the verifier accepts, for hosts running on Node', async () => {
    const token = await mintToken({ sub: 'u', room: 'r', name: 'Ann' }, SECRET, {
      ttlSeconds: 60,
      now: () => NOW,
    })
    expect(await verify(token)).toEqual({ sub: 'u', room: 'r', name: 'Ann' })
  })

  test('the expiry it sets is the one asked for', async () => {
    const token = await mintToken({ sub: 'u' }, SECRET, { ttlSeconds: 60, now: () => NOW })
    const later = createTokenVerifier(SECRET, { now: () => NOW + 61_000 })
    expect(await later(token)).toBeNull()
  })
})

describe('the secret', () => {
  test('a short secret is refused at startup, not discovered by an attacker', () => {
    expect(() => createTokenVerifier('short')).toThrow(/at least/)
  })
})
