import { describe, expect, test } from 'vitest'
import { newRoomName, roomOf, signalUrl, takeLinkToken, tokenFromInput, tokenSource } from '../src/tokenSource.js'
import { isRoomId } from '@screen-sharing/protocol'

// How the client app gets a join token. The host site owns auth, so the app
// never decides who someone is; it only carries what the host gave it, in one
// of three ways: a link with the token in its fragment, an endpoint on the
// host that mints one for the signed-in user, or — in development only — the
// server's /dev-token. Which room is the token's business too.

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}

/** An unsigned stand-in with the payload a real token would carry. */
function tokenWith(payload: Record<string, unknown>): string {
  return `h.${btoa(JSON.stringify(payload)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.s`
}

describe('a link carrying a token', () => {
  test('the token is taken out of the address bar, and kept for this tab', () => {
    // Out of the address bar so it is not bookmarked, shared or left in
    // history; kept so a reload still works until it expires.
    const storage = memoryStorage()
    const replaced: string[] = []
    const token = takeLinkToken({ hash: '#token=abc.def.ghi', pathname: '/', search: '' }, (url) => replaced.push(url), storage)
    expect(token).toBe('abc.def.ghi')
    expect(replaced).toEqual(['/'])
    expect(takeLinkToken({ hash: '', pathname: '/', search: '' }, () => {}, storage)).toBe('abc.def.ghi')
  })

  test('a new link replaces the token kept from an earlier one', () => {
    const storage = memoryStorage()
    takeLinkToken({ hash: '#token=t1', pathname: '/', search: '' }, () => {}, storage)
    expect(takeLinkToken({ hash: '#token=t2', pathname: '/', search: '' }, () => {}, storage)).toBe('t2')
  })
})

describe('the room a token names', () => {
  test('is read from its claims: the token decides, not the address', () => {
    expect(roomOf(tokenWith({ sub: 'ann', room: 'standup' }))).toBe('standup')
  })

  test('is none when the token leaves the room open, or is not a token at all', () => {
    expect(roomOf(tokenWith({ sub: 'ann' }))).toBeNull()
    expect(roomOf(tokenWith({ sub: 'ann', room: '../x' }))).toBeNull()
    expect(roomOf('garbage')).toBeNull()
    expect(roomOf('a.%%%.c')).toBeNull()
  })
})

describe('a token pasted by hand', () => {
  test('is taken whole, or out of the link it came in', () => {
    expect(tokenFromInput('  aaa.bbb.ccc \n')).toBe('aaa.bbb.ccc')
    expect(tokenFromInput('https://calls.example/#token=aaa.bbb.ccc')).toBe('aaa.bbb.ccc')
  })

  test('anything that is not a token is not one', () => {
    expect(tokenFromInput('')).toBeNull()
    expect(tokenFromInput('standup')).toBeNull()
    expect(tokenFromInput('https://calls.example/')).toBeNull()
  })
})

describe('a new room', () => {
  test('gets a name the server accepts, and a different one each time', () => {
    const a = newRoomName()
    expect(isRoomId(a)).toBe(true)
    expect(newRoomName()).not.toBe(a)
  })
})

describe('choosing a source', () => {
  const fetched: string[] = []
  const fakeFetch = async (url: string, init?: RequestInit) => {
    fetched.push(`${url} ${init?.credentials ?? ''}`.trim())
    return new Response(JSON.stringify({ token: `from:${url}` }))
  }

  test("a host token endpoint wins, called with the user's cookies, every time", async () => {
    // Nothing about a room is sent: what the token allows is the host's call.
    fetched.length = 0
    const get = tokenSource({ tokenUrl: 'https://host.example/call-token', linkToken: 'ignored', dev: null, fetch: fakeFetch })
    expect(await get()).toBe('from:https://host.example/call-token')
    await get()
    expect(fetched).toEqual(['https://host.example/call-token include', 'https://host.example/call-token include'])
  })

  test('without an endpoint, the link token', async () => {
    const get = tokenSource({ linkToken: 'tok', dev: null, fetch: fakeFetch })
    expect(await get()).toBe('tok')
  })

  test('without either, the dev endpoint, as a stable development identity', async () => {
    fetched.length = 0
    const get = tokenSource({ dev: { sub: 'dev-1', name: 'Ann' }, fetch: fakeFetch })
    expect(await get()).toBe('from:/dev-token?sub=dev-1&name=Ann')
  })

  test('with nothing at all, a clear refusal rather than a guess', async () => {
    const get = tokenSource({ dev: null, fetch: fakeFetch })
    await expect(get()).rejects.toThrow(/no token/i)
  })

  test('an endpoint that answers with an error is an error, not an empty token', async () => {
    const get = tokenSource({ tokenUrl: '/t', dev: null, fetch: async () => new Response('nope', { status: 401 }) })
    await expect(get()).rejects.toThrow(/401/)
  })
})

describe('the signaling URL', () => {
  test('defaults to this origin, with the scheme matching the page', () => {
    expect(signalUrl({ protocol: 'https:', host: 'call.example' }, undefined)).toBe('wss://call.example/ws')
    expect(signalUrl({ protocol: 'http:', host: 'localhost:5173' }, undefined)).toBe('ws://localhost:5173/ws')
  })

  test('a configured URL is used as given', () => {
    expect(signalUrl({ protocol: 'https:', host: 'x' }, 'wss://signal.example/ws')).toBe('wss://signal.example/ws')
  })
})
