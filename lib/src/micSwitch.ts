/**
 * What to do when the microphone somebody picked fails to open.
 *
 * dndtable#233. Two questions get confused here, and only one of them was being asked:
 *
 *   does the user need to be told?    always yes — they just chose a device
 *   is the OLD microphone still live? sometimes no, and that is the severe half
 *
 * `docs/media-lessons.md`: "A second getUserMedia call ends the first stream's
 * tracks... After any temporary capture — diagnostics, a device probe — check
 * the voice track's readyState and re-acquire if it died."
 *
 * A failed switch IS a second capture. On Safari the attempt can end the live
 * track on its way to failing, so `return // keep the current mic` keeps a
 * microphone that is no longer running — voice dead, picker unchanged, nothing
 * said. That is worse than the missing message this issue was filed for.
 */

/** `readyState` of the voice track that was live before the attempt. */
export type PreviousTrack = 'live' | 'ended' | 'missing'

export interface MicSwitchPlan {
  /** Shown beside the picker: the chosen device did not open. */
  report: 'mic-failed'
  /** Re-open the PREVIOUS device, because the attempt ended it. */
  reacquire: boolean
}

export function planAfterFailedMicSwitch(previous: PreviousTrack): MicSwitchPlan {
  // Reporting is unconditional: the user made a choice and it did not happen.
  // Recovery is conditional, and re-acquiring a track that is still live would
  // itself be the second capture the rule above warns about.
  return { report: 'mic-failed', reacquire: previous !== 'live' }
}
