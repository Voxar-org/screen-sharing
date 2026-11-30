import { describe, expect, test } from 'vitest'
import { createRoom, isStartedRoom, joinRoom, linkFromInput, newRoomName, roomOf, shareCodeFor, takeShareCode, signalUrl, takeLinkToken, tokenSource } from '../src/tokenSource.js'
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

describe("a room's share link", () => {
  test('is taken out of the address bar: it is for joining once, not for bookmarking', () => {
    const replaced: string[] = []
    expect(takeShareCode({ hash: '#join=abc_DEF-123', pathname: '/', search: '' }, (url) => replaced.push(url))).toBe('abc_DEF-123')
    expect(replaced).toEqual(['/'])
    expect(takeShareCode({ hash: '#token=x.y.z', pathname: '/', search: '' }, () => {})).toBeNull()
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

describe('a link pasted by hand', () => {
  test("is a room's share link, a link with a token, or a bare token", () => {
    expect(linkFromInput(' https://x.example/#join=abc_DEF-123 ')).toEqual({ share: 'abc_DEF-123' })
    expect(linkFromInput('https://calls.example/#token=aaa.bbb.ccc')).toEqual({ token: 'aaa.bbb.ccc' })
    expect(linkFromInput('  aaa.bbb.ccc \n')).toEqual({ token: 'aaa.bbb.ccc' })
  })

  test('anything else is not a link', () => {
    for (const text of ['', 'standup', 'https://calls.example/', 'https://x/#join=']) expect(linkFromInput(text), text).toBeNull()
  })
})

/** A fetch that records what it was asked and answers with `body`. */
function answering(body: unknown, status = 200) {
  const sent: Array<[string, RequestInit | undefined]> = []
  const fetch = async (url: string, init?: RequestInit) => {
    sent.push([url, init])
    return new Response(status === 200 ? JSON.stringify(body) : '', { status })
  }
  return { sent, fetch }
}

describe('the rooms the demo serves', () => {
  test("creating one asks for a room of one's own, by name", async () => {
    const { sent, fetch } = answering({ token: 'tok', share: 'code' })
    expect(await createRoom(fetch, 'Ann')).toEqual({ token: 'tok', share: 'code' })
    expect(sent).toEqual([['/api/rooms', { method: 'POST', body: JSON.stringify({ name: 'Ann' }) }]])
  })

  test('joining one gives its share code and a name', async () => {
    const { sent, fetch } = answering({ token: 'tok' })
    expect(await joinRoom(fetch, 'code', 'Bob')).toBe('tok')
    expect(sent).toEqual([['/api/join', { method: 'POST', body: JSON.stringify({ share: 'code', name: 'Bob' }) }]])
  })

  test("its share code is asked for with the token one is in it with", async () => {
    const { sent, fetch } = answering({ share: 'code' })
    expect(await shareCodeFor(fetch, 'tok')).toBe('code')
    expect(sent).toEqual([['/api/share', { method: 'POST', headers: { authorization: 'Bearer tok' } }]])
  })

  test('a refusal is said in words a person can act on', async () => {
    await expect(createRoom(answering(null, 404).fetch, 'Ann')).rejects.toThrow(/does not let anyone create a room/)
    await expect(createRoom(answering(null, 429).fetch, 'Ann')).rejects.toThrow(/too many/i)
    await expect(joinRoom(answering(null, 404).fetch, 'x', 'Bob')).rejects.toThrow(/no longer works/)
    await expect(shareCodeFor(answering(null, 401).fetch, 'tok')).resolves.toBeNull()
  })
})

describe('a new room', () => {
  test('gets a name the server accepts, and a different one each time', () => {
    const a = newRoomName()
    expect(isRoomId(a)).toBe(true)
    expect(newRoomName()).not.toBe(a)
  })

  test('is known for one, so the screen can leave its random name out', () => {
    expect(isStartedRoom(newRoomName())).toBe(true)
    expect(isStartedRoom('standup')).toBe(false)
  })

  test('that cannot be guessed: 128 random bits, since anyone holding a token without a room can join one they can name', () => {
    expect(newRoomName()).toMatch(/^room-[A-Za-z0-9_-]{22}$/)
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
