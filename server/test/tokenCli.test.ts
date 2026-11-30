import { describe, expect, test } from 'vitest'
import { tokenCommand } from '../src/tokenCli.js'
import { createTokenVerifier, MIN_SECRET_LENGTH } from '../src/tokens.js'

// `screen-sharing-token`: for a server with no host site in front of it, the
// operator mints the tokens — one per person, pinned to a room — and hands
// out links. Starting a room and joining one are the same thing: the first
// valid join creates it.

const SECRET = 'q'.repeat(MIN_SECRET_LENGTH)
const env = { TOKEN_SECRET: SECRET }

describe('screen-sharing-token', () => {
  test('mints a token for one person in one room that the server accepts', async () => {
    const out = await tokenCommand(['--sub', 'ann', '--room', 'standup', '--name', 'Ann'], env)
    const claims = await createTokenVerifier(SECRET)(out)
    expect(claims).toMatchObject({ sub: 'ann', room: 'standup', name: 'Ann' })
  })

  test('without --room the token leaves the room open: its holder starts or picks one', async () => {
    const claims = await createTokenVerifier(SECRET)(await tokenCommand(['--sub', 'ann'], env))
    expect(claims).toEqual({ sub: 'ann' })
  })

  test('with --url it prints the link to open instead: the token, and nothing else', async () => {
    const out = await tokenCommand(['--sub', 'ann', '--room', 'standup', '--url', 'https://192.168.1.2:5173'], env)
    const link = new URL(out)
    expect(link.origin + link.pathname + link.search).toBe('https://192.168.1.2:5173/')
    const token = new URLSearchParams(link.hash.slice(1)).get('token')!
    expect(await createTokenVerifier(SECRET)(token)).toMatchObject({ sub: 'ann', room: 'standup' })
  })

  test('lives for --hours, 12 by default: a link token is all a reconnect has', async () => {
    const now = 1_700_000_000_000
    const decode = async (args: string[]) => {
      const token = await tokenCommand(['--sub', 'ann', '--room', 'r', ...args], env, () => now)
      return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as { exp: number }
    }
    expect((await decode([])).exp).toBe(now / 1000 + 12 * 3600)
    expect((await decode(['--hours', '2'])).exp).toBe(now / 1000 + 2 * 3600)
  })

  test('refuses what the server would refuse, rather than printing a dead token', async () => {
    await expect(tokenCommand(['--room', 'r'], env)).rejects.toThrow(/--sub/)
    await expect(tokenCommand(['--sub', 'device:x', '--room', 'r'], env)).rejects.toThrow(/sub/)
    await expect(tokenCommand(['--sub', 'ann', '--room', '../x'], env)).rejects.toThrow(/room/)
    await expect(tokenCommand(['--sub', 'ann', '--room', 'r', '--hours', '0'], env)).rejects.toThrow(/--hours/)
    await expect(tokenCommand(['--sub', 'ann', '--room', 'r'], {})).rejects.toThrow(/TOKEN_SECRET/)
  })
})
