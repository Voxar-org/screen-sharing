import { parseArgs } from 'node:util'
import { isPeerId, isRoomId, type TokenClaims } from '@screen-sharing/protocol'
import { checkClaims, mintToken } from './tokens.js'

/**
 * `screen-sharing-token`: mint a join token, or the link that carries one.
 *
 * For a server with no host site in front of it. There, nobody signs people in,
 * so the operator vouches for them by hand: one token per person, pinned to a
 * room or leaving it open. Starting a room and joining one are the same act —
 * the first valid join creates the room.
 *
 * A link token is all the client has for every reconnect in that tab, so it
 * lives for hours, not the minutes a host site's endpoint would use. That is
 * the trade of handing out links: whoever holds one is that person until it
 * expires, and nothing revokes it sooner.
 */

export const USAGE = `usage: screen-sharing-token --sub <id> [--room <room>] [--name <display name>] [--hours <n>] [--url <app url>]

  --sub    who this is: their id in the room, 1-128 of A-Z a-z 0-9 . _ : @ -
  --room   pin it to one room, created by whoever joins it first; without it,
           the holder starts a new room or joins one by name
  --name   display name
  --hours  how long the token lives (default 12)
  --url    the client app's address; prints <url>/#token=... instead of the bare token

TOKEN_SECRET must be the server's.`

const DEFAULT_HOURS = 12

export async function tokenCommand(
  argv: string[],
  env: Record<string, string | undefined>,
  now: () => number = Date.now,
): Promise<string> {
  const { values } = parseArgs({
    args: argv,
    options: {
      sub: { type: 'string' },
      room: { type: 'string' },
      name: { type: 'string' },
      hours: { type: 'string' },
      url: { type: 'string' },
    },
    strict: true,
  })
  const secret = env.TOKEN_SECRET
  if (!secret) throw new Error('TOKEN_SECRET is required: the same secret the server runs with')
  if (values.sub === undefined) throw new Error('--sub is required')
  if (!isPeerId(values.sub)) throw new Error(`not a valid sub: ${values.sub}`)
  if (values.room !== undefined && !isRoomId(values.room)) throw new Error(`not a valid room: ${values.room}`)
  const hours = values.hours === undefined ? DEFAULT_HOURS : Number(values.hours)
  if (!(hours > 0)) throw new Error('--hours must be a positive number')

  const claims: TokenClaims = { sub: values.sub }
  if (values.room !== undefined) claims.room = values.room
  if (values.name !== undefined) claims.name = values.name
  // The server's own rules, so a token it would refuse is never printed.
  if (checkClaims({ ...claims }) === null) throw new Error(`the server would refuse these claims: ${JSON.stringify(claims)}`)

  const token = await mintToken(claims, secret, { ttlSeconds: Math.round(hours * 3600), now })
  if (values.url === undefined) return token
  // The token is the whole link: it names the room, so the address does not.
  const link = new URL(values.url.endsWith('/') ? values.url : `${values.url}/`)
  link.hash = new URLSearchParams({ token }).toString()
  return link.toString()
}
