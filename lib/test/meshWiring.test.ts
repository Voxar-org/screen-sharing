import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

// dndtable#308: which sessions drive their own ICE watchdog. Split from
// peerMesh.test.ts because it reads the two sessions' source.
describe('who ticks the watchdog (dndtable#308)', () => {
  // The wiring, not the capability. The tests in peerMesh.test.ts prove a mesh
  // CAN drive its own watchdog; this proves the paired device's session asks
  // it to.
  //
  // It reads the source, which is weaker than driving the code and is chosen
  // deliberately: `DeviceSession` builds its mesh inside a welcome handler with
  // a live RTCPeerConnection factory, so there is no seam to reach it through. A structural check is what is available, and the
  // fault it guards against is exactly the one that produced dndtable#308 — a capability
  // that exists, a caller that exists, and nothing asserting they are connected.
  // It proves the request is made; it does not prove the timer fires.
  test('the paired device session asks its mesh to drive the watchdog (dndtable#308)', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/deviceSession.ts', import.meta.url)),
      'utf8',
    )
    expect(source).toMatch(/startWatchdog:/)
    // And that MediaSession still does NOT, or every mesh it owns would
    // tick twice and the escalation thresholds would halve.
    const media = readFileSync(
      fileURLToPath(new URL('../src/mediaSession.ts', import.meta.url)),
      'utf8',
    )
    expect(media).not.toMatch(/startWatchdog:/)
    expect(media).toMatch(/watchdogTick\(\)/)
  })
})
