# Media: hard-won lessons

Carried over from dndtable, where this media stack was built and run with real
people on real devices. Each section is a rule the code here keeps, and what it
cost to learn — the measurements, the browser bugs, and the approaches that
were tried and reverted. Issue numbers refer to dndtable's tracker.

Read this before changing voice, video, signaling or latency code. Every one of
these was arrived at by someone who first tried the obvious thing.

## WebRTC voice playback goes through `<audio>` elements, never WebAudio

Media elements compensate for clock drift between the stream and the output
device. A `MediaStreamAudioSourceNode` does not, so its buffer — and the latency
— grows without bound. **Measured: 700–1000 ms of perceived lag.**

WebKit additionally has a confirmed bug making WebAudio playback of remote
streams delayed and glitchy (bugs.webkit.org/221334). That matters here and not
in the abstract: an iPhone was one of the four devices at dndtable's table.

WebAudio remains right for **analysis** — the speaking indicator, the
measurement tone. Output-device selection happens via
`HTMLMediaElement.setSinkId`, which is Chromium-only; Safari plays on the system
default and there is nothing to be done about it.

## Safari allows one live microphone capture at a time

A second `getUserMedia` call ends the first stream's tracks, which breaks the
active voice send. Never hold two capture streams. After any temporary capture —
diagnostics, a device probe — check the voice track's `readyState` and
re-acquire if it died.

**Tried and reverted:** disabling `echoCancellation` on Safari to reduce capture
latency. It does not, and the "no processing" mic mode was removed again
(`0eaa8d6`).

## WebRTC signaling must be processed strictly in order

The rtc message handler awaits mid-processing. Dispatching messages concurrently
lets a re-offer be judged against half-applied state and get wrongly discarded,
which wedges negotiation. All signaling flows through one serialized promise
chain — keep it that way.

`peerMesh`'s tests characterize this deliberately, including the rejection that
nobody catches.

## A Chromium pc whose ICE gatherer wedges is unrecoverable

After an implicit rollback — perfect-negotiation glare — the gatherer can
permanently emit zero candidates, and `restartIce` does **not** fix it. There is
no repair; the connection has to be replaced.

The ICE watchdog escalates accordingly: roughly 3s unconnected → `restartIce`
once → still stuck → drop the `RTCPeerConnection` and re-establish through the
hello handshake.

## A view-size report is sent once, so anything that drops it is permanent

A receiver reports how large it renders a feed when its tile mounts, and after
that only when the element resizes. The sending side suppresses a repeat of a
width it already sent. **So there is no "next report" to rely on.**

`setParameters` also *rejects* rather than no-ops once its parameters are stale
— measured in the Chromium the e2e suite drives:
`InvalidStateError: getParameters() needs to be called before setParameters()`.
A swallowed rejection leaves the stream at capture width for the life of the
tile: 1280 px going to a 240 px tile, on calls that run on phones.

Requests are now held in `ViewRequests` and retried until a sender takes them,
and a retune that could not be applied returns false rather than vanishing
(dndtable#164).

## Latency work is measurement-driven

Use the client app's latency diagnostics (Settings → Diagnostics) — getStats-derived network RTT, jitter buffer, output
buffer — and the tone probe behind the "measure" button to locate delay before
changing anything, and to prove any change helped.

Research browser behaviour against the WebKit and Chromium trackers and MDN
rather than asserting from memory, and verify against the browsers players
actually use. Headless Chromium is not one of them.

## A connection made before capture finished still needs the microphone

The mesh makes a connection the moment a peer greets us, and a greeting can
arrive while `getUserMedia` is still pending — the permission prompt is a
human, and can take seconds. That connection is populated with no microphone,
and nothing used to add it later: the other side heard nothing from us for the
rest of the call, while we heard them. Found here by two calls joining one room
at the same moment; in dndtable it happens whenever someone joins during
another person's permission prompt.

When capture succeeds, `MediaSession` adds the track to every existing
non-device connection, renegotiating in place — what `enableCamera` already did
for cameras. `lib/test/browser/mediaSession.test.ts` holds the reproduction.

## Signaling shares an HTTP server politely

`attachSignaling` runs on a server the host site already owns, which may carry
its own WebSockets. Given `server` and `path`, the `ws` library answers every
upgrade for another path with a 400 — breaking the host's sockets, and Vite's
hot reload in the demo. The endpoint therefore listens for upgrades itself and
leaves other paths alone.
