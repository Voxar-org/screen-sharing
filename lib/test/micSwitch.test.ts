import { describe, expect, test } from 'vitest'
import { planAfterFailedMicSwitch } from '../src/micSwitch.js'

/* dndtable#233. The settings panel says "Microphone unavailable" when capture fails at
 * STARTUP and says nothing at all when the microphone you PICK fails — same
 * API, same failure, opposite treatment, and picking a different device is
 * exactly what someone does when the first one is wrong.
 *
 * There is a second half the issue does not name, and it is the severe one.
 * `docs/media-lessons.md`:
 *
 *   "A second getUserMedia call ends the first stream's tracks, which breaks
 *    the active voice send. Never hold two capture streams. After any temporary
 *    capture — diagnostics, a device probe — check the voice track's
 *    readyState and re-acquire if it died."
 *
 * A failed switch IS a second capture. On Safari the attempt can end the live
 * track on its way to failing, so `return // keep the current mic` keeps a mic
 * that is no longer running: voice dead, picker unchanged, nothing said.
 *
 * The decision lives here rather than inside the class so it can be tested
 * without a browser, which is the architecture rule these media modules already
 * follow (mediaLifecycle.ts, mediaSettings.ts). */

describe('what to do after a microphone switch fails', () => {
  test('the voice track survived, so keep it and just say so', () => {
    // Chromium's usual behaviour: the failed request never touched the live
    // capture. Re-acquiring here would be a second capture for no reason.
    expect(planAfterFailedMicSwitch('live')).toEqual({ report: 'mic-failed', reacquire: false })
  })

  test('THE SAFARI CASE: the attempt ended the live track, so re-acquire it', () => {
    // Without this the picker "has no effect" — and voice is gone.
    expect(planAfterFailedMicSwitch('ended')).toEqual({ report: 'mic-failed', reacquire: true })
  })

  test('no track at all is also a re-acquire', () => {
    // Nothing to preserve, and the session is supposed to have a microphone.
    expect(planAfterFailedMicSwitch('missing')).toEqual({ report: 'mic-failed', reacquire: true })
  })

  test('it always reports, whatever it decides about the track', () => {
    // The original defect: the recovery question and the telling-the-user
    // question are separate, and only one of them was being asked.
    for (const state of ['live', 'ended', 'missing'] as const) {
      expect(planAfterFailedMicSwitch(state).report).toBe('mic-failed')
    }
  })
})
