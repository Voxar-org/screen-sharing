# screen-sharing

Audio and video calls in the browser, peer to peer over WebRTC, with phones and
tablets attachable as extra cameras. Extracted from dndtable, where it was built
and run with real people; [docs/media-lessons.md](docs/media-lessons.md) is what
that taught.

| Package | What it is |
|---|---|
| `protocol/` | The wire between server and clients: messages, error codes, wire versioning. |
| `server/` | The signaling server: rooms, presence, the WebRTC signaling relay, device pairing, TURN credentials. Runs standalone or on your own Node HTTP server. |
| `lib/` | The drop-in client library: `Call` for a person, `DeviceSession` for a paired device. Framework-free, with an optional React hook. |
| `client/` | The call app (React): everyone on an auto-fitting stage, call controls, settings, phones as cameras, the device page. |
| `demo/` | A server and client to use it with friends: create a room, share its link. One process: the client app, a small rooms API, and the library's signaling. |

Media never touches the server: it only introduces peers and relays their
signaling. Every person sends to every other person directly (a full mesh), via
a TURN relay when their networks need one.

## Quick start

```sh
npm install
npx playwright install chromium        # only for the browser tests

# The demo: one process, http://localhost:5180 (HTTPS=1 for phones on the LAN)
npm run dev --workspace=demo

# Or the client app against the standalone server:
TOKEN_SECRET=$(openssl rand -hex 32) DEV_INSECURE_TOKENS=1 npm run dev   # server on :8080
VITE_DEV_TOKENS=1 npm run dev --workspace=client                         # app on :5173
```

Open two browser windows (the client app gives each tab its own development
identity). Camera and microphone need a secure context: `localhost` is one; to
test with a phone on the LAN, run the client with `HTTPS=1`.

## Auth: tokens from the host site

The site you embed calls into owns accounts and sign-in. It vouches for a user
by minting a short-lived **join token**: a JWT signed with HS256 and a secret
the site shares with the signaling server.

| Claim | | |
|---|---|---|
| `sub` | required | The user. Becomes their peer id, which everyone in the room sees. 1–128 of `A-Z a-z 0-9 . _ : @ -`; `device:` is reserved. |
| `exp` | required | Expiry. Keep it short — minutes. |
| `room` | optional | Pins the token to one room. Without it, the client names the room. |
| `name` | optional | Display name, up to 128 characters. |
| `meta` | optional | Any JSON object up to 1 KiB, relayed to the room (avatar, role…). |

From Node, `mintToken` does it; anything else uses its own JWT library:

```ts
import { mintToken } from '@screen-sharing/server'
const token = await mintToken({ sub: user.id, name: user.name, room }, process.env.TOKEN_SECRET, { ttlSeconds: 300 })
```

With no host site in front of the server, mint them by hand — one per person,
pinned to a room, or without `--room` to let its holder start a new room (the
first valid join creates a room):

```sh
TOKEN_SECRET=... npm run token --workspace=server -- --sub ann --name Ann --room standup --url https://calls.example.com
# https://calls.example.com/#token=eyJ…   (screen-sharing-token once built)
```

Such a link is a bearer credential for its whole life (12 hours by default,
`--hours` to change): it is what every reconnect in that tab uses, and nothing
revokes it sooner.

Give the client a **function** that fetches a token, not a token: it is called
before every connection attempt, so a reconnect after the token expired gets a
fresh one. A user you revoke stops getting tokens and is out at their next
reconnect; a socket already open stays open, like a session cookie checked only
at sign-in.

If that is not enough, replace verification wholesale: `attachSignaling` takes
any `verifyToken(token) => Promise<claims | null>`, so an opaque session id can
be checked against your own session store for instant revocation. Whatever it
returns is held to the same rules as a JWT's claims.

Paired devices need nothing from the host: a signed-in person asks the server
for a single-use pairing code (5 minutes), and the device redeems it for a
credential of its own.

## The server

`screen-sharing-server` (or `npm run dev`) reads its configuration from the
environment:

| Variable | Default | |
|---|---|---|
| `TOKEN_SECRET` | — (required) | The shared HS256 secret, at least 32 characters: `openssl rand -hex 32`. |
| `PORT`, `HOST` | `8080`, `0.0.0.0` | |
| `ALLOWED_ORIGINS` | any | Comma-separated page origins allowed to open a socket. The token is the credential, so any origin is the right default for an embeddable server. |
| `TURN_SECRET`, `TURN_URIS`, `TURN_TTL_SECONDS` | no relay | coturn REST credentials minted per peer (`use-auth-secret` in coturn). Without a relay, people behind symmetric NAT or CGNAT cannot connect at all. |
| `DEVICE_DB` | in memory | SQLite file for device pairings, so a restart does not unpair every phone. |
| `STATIC_DIR` | none | Serve a built client (e.g. `client/dist`) from the same origin. |
| `DEV_INSECURE_TOKENS` | off | `1` enables `GET /dev-token`, which mints a token for anyone. Development only. |

To embed it in your own Node server instead:

```ts
import { attachSignaling, createTokenVerifier, DeviceRegistry, SqliteDeviceStore } from '@screen-sharing/server'

attachSignaling(httpServer, {
  verifyToken: createTokenVerifier(process.env.TOKEN_SECRET),
  devices: new DeviceRegistry({ persistence: new SqliteDeviceStore('devices.sqlite') }),
  // turn, path ('/ws'), allowedOrigins, maxPeersPerRoom (16), seatGraceMs (30 000)
})
```

It handles WebSocket upgrades on its own path only, so your other sockets keep
working.

What it does, each rule for a reason recorded in the code: a dropped socket
keeps its place for 30 seconds before the room is told (so a Wi-Fi blip does not
tear down everyone's connections), while an explicit leave is immediate and
takes that person's devices along; one live socket per user, the newest wins;
signaling is relayed with the sender stamped by the server, objects only, within
a room; devices learn peer ids and nothing else, and a device opened in a
second tab takes over from the first; dead sockets are found by ping, sockets
that have not joined within 10 seconds are closed, slow ones cut at a 1 MiB
backlog, frames capped at 64 KiB, and failed joins throttled per address.

## The client library

Connect, and put the video in your page:

```ts
import { Call } from '@screen-sharing/lib'

const call = new Call({ url: 'wss://example.com/ws', token })
call.subscribe(() => {
  for (const { key, name, video } of call.getSnapshot().videos) {
    // A ready <video> per camera, yours included: append it where you like.
    if (!video.isConnected) document.querySelector('#videos')!.append(video)
  }
})
call.start()
call.enableCamera('')   // '' is any camera; call.toggleMute() for the mic
```

`videos` holds one element per camera in the room, ours first (`peerId: null`),
each with `name` for a caption ("Ann", or "Ann · iPhone" for a paired phone).
The elements play muted and inline; each reports how wide it is drawn so the
sender encodes no larger; a camera that goes is taken out of the page with its
element. The library never styles them — iOS Safari draws a CSS-transformed
video wrongly — so mirror the container of one whose `mirrored` is true (our
own camera facing us), and for our own framed camera show the region `crop()`
returns by laying the element out. Voices play by themselves, through hidden `<audio>` elements the call
manages (never WebAudio — see the lessons).

The rest of the snapshot is there when you want more: `connection` (status,
the people and devices in the room) and `media` (who is speaking, mute state,
devices to pick from, per-peer video health). Actions are methods: `toggleMute`,
`enableCamera`, `disableCamera`, `setMic`, `setOutput`, `requestDevicePairing`,
`controlDevice`, `leave`.

- **With a bundler**: depend on `@screen-sharing/lib` (and `@screen-sharing/protocol`) —
  as a workspace, or from `npm pack` of each after `npm run build`; nothing is
  published to a registry yet — and import as above.
- **Without one**: `npm run build --workspace=lib` produces
  `lib/dist/screen-sharing.js`, one self-contained ES module (49 kB minified):
  `<script type="module">import { Call } from './screen-sharing.js'</script>`.
- **React**: `import { useCall } from '@screen-sharing/lib/react'` holds a call for
  as long as a component is mounted.

A paired device is a page running `DeviceSession`:

```ts
new DeviceSession({ url, token: codeFromTheLink, onPaired: (id) => history.replaceState(null, '', `/device/d/${id}`) }).start()
```

and, after pairing, `new DeviceSession({ url, deviceId })` on every reload. The
client app's `/device/...` routes are exactly that.

## The demo

`npm run dev --workspace=demo` (add `HTTPS=1` for phones on the LAN) serves
everything from one process: the client app, the library's signaling, and a
small rooms API (`demo/src/rooms.ts`) that is the demo being a host site.
**Create a room** with your name, and **Share link** gives the link for your
friends; they open it, type a name, and are in. Anyone who reaches the demo
can create a room, and anyone with a room's link can join it — that is the
demo's whole access model. Tokens live 12 hours; set `TOKEN_SECRET` to keep
them valid across a restart.

## The client app

The app is `/`, and the token is all it goes by: one that names a room goes
straight into it; one that leaves the room open creates one. Nobody types a
room name. Served by the demo, it also creates rooms and gives each a **Share
link** (`/#join=<code>`): whoever opens it types their name and is in. `/device/<code>` and
`/device/d/<id>` are the device page. It finds tokens, in order: an endpoint on
your site set at build time as `VITE_TOKEN_URL` (called with the user's
cookies, answering `{ "token": "…" }`); a link `/#token=<jwt>` (taken out of
the address bar and kept for the tab); the server's `/dev-token` when built
with `VITE_DEV_TOKENS=1`; otherwise it offers to create a room or paste a link.
`VITE_SIGNAL_URL` points it at a signaling server on another origin.

## Tests

`npm test` runs two projects. **node**: everything that can be tested without a
browser — the server through real sockets, the mesh's negotiation state machine,
the signaling client, the media helpers. **browser** (Chromium, with a fake
camera and microphone): two calls carrying real media through the real server,
a paired device end to end, the React hook, audio playback, and the call stage
(who is shown, how big, and what a bad connection looks like). `npm run typecheck` checks every package.

## Known limitations

- **Full mesh.** Every sender encodes once per receiver (measured in dndtable:
  nine peers, nine encodes), so rooms are capped at 16 people and devices, and
  are comfortable at around ten. Larger rooms need an SFU.
- **One server process.** Rooms live in memory, so two server instances do not
  share them. Scaling out needs rooms routed to one instance (sticky by room) or
  a shared bus between instances.
- **Revocation is by expiry** with the default verifier; see above for instant.
- **Browser coverage is Chromium.** WebKit has no fake media devices, so Safari
  and iOS (and real cameras, NATs and TURN) are verified on hardware, not here.
- **No screen capture.** dndtable shares cameras and microphones;
  `getDisplayMedia` is not part of what was extracted.
- **dndtable itself is unchanged**: switching it to this library is its own
  change.
