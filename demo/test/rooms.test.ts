import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, test } from 'vitest'
import { createTokenVerifier, MIN_SECRET_LENGTH } from '@screen-sharing/server'
import { roomsApi } from '../src/rooms.js'

// The demo's own rooms: create one, share its link, join with the link. This
// is the demo being a host site; the library itself knows nothing of it.

const SECRET = 'd'.repeat(MIN_SECRET_LENGTH)
const verify = createTokenVerifier(SECRET)
const closers: Array<() => void> = []
afterEach(() => {
  for (const close of closers.splice(0)) close()
})

async function serve() {
  const api = roomsApi({ secret: SECRET })
  const http = createServer((req, res) => {
    void api(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end()
    })
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  closers.push(() => http.close())
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
  const post = async (path: string, body: unknown, token?: string) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: token ? { authorization: `Bearer ${token}` } : {},
    })
    return { status: res.status, json: res.ok ? ((await res.json()) as Record<string, string>) : null }
  }
  return { post }
}

describe('a room', () => {
  test('is created by giving a name: a token for you, in a room of your own, and its share code', async () => {
    const { post } = await serve()
    const { json } = await post('/api/rooms', { name: ' Ann ' })
    const claims = (await verify(json!.token))!
    expect(claims.name).toBe('Ann')
    expect(claims.room).toMatch(/^room-[\w-]{22}$/)
    expect(json!.share).toMatch(/^[\w-]{22}$/)
    const other = (await verify((await post('/api/rooms', { name: 'Bo' })).json!.token))!
    expect(other.room).not.toBe(claims.room)
  })

  test('is joined with its share code and a name, as a person of your own', async () => {
    const { post } = await serve()
    const created = (await post('/api/rooms', { name: 'Ann' })).json!
    const room = (await verify(created.token))!.room
    const bob = (await verify((await post('/api/join', { share: created.share, name: 'Bob' })).json!.token))!
    const carl = (await verify((await post('/api/join', { share: created.share, name: 'Carl' })).json!.token))!
    expect(bob).toMatchObject({ room, name: 'Bob' })
    expect(carl.room).toBe(room)
    expect(new Set([bob.sub, carl.sub, (await verify(created.token))!.sub]).size).toBe(3)
  })

  test("anyone in it can get its link again, with the token they are in it with", async () => {
    const { post } = await serve()
    const created = (await post('/api/rooms', { name: 'Ann' })).json!
    const bob = (await post('/api/join', { share: created.share, name: 'Bob' })).json!
    expect((await post('/api/share', {}, bob.token)).json).toEqual({ share: created.share })
  })

  test('nothing without a name, a known code or a valid token', async () => {
    const { post } = await serve()
    const created = (await post('/api/rooms', { name: 'Ann' })).json!
    expect((await post('/api/rooms', { name: '  ' })).status).toBe(400)
    expect((await post('/api/join', { share: created.share, name: '' })).status).toBe(400)
    expect((await post('/api/join', { share: 'nope', name: 'Bob' })).status).toBe(404)
    expect((await post('/api/share', {}, 'not-a-token')).status).toBe(401)
    expect((await post('/api/share', {})).status).toBe(401)
  })

  test('creating and joining are throttled per address', async () => {
    const { post } = await serve()
    const statuses: number[] = []
    for (let i = 0; i < 40; i++) statuses.push((await post('/api/rooms', { name: 'Ann' })).status)
    expect(statuses).toContain(429)
  })
})
