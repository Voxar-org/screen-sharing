/**
 * Turns a noisy per-tick loudness reading into a stable "is speaking" flag.
 *
 * Raw thresholding flickers: normal speech dips below any threshold between
 * words, so indicators driven straight off it blink several times a sentence.
 * The gate rises instantly (an indicator that lags speech is useless) and
 * falls only after a hold with no further speech, which bridges those gaps.
 */

export const SPEAKING_HOLD_MS = 900

export class SpeakingGate {
  /** id -> the time its indicator may drop, if nothing else is heard. */
  private until = new Map<string, number>()

  /** Feed one measurement for one participant. */
  observe(id: string, loud: boolean, now: number): void {
    if (loud) this.until.set(id, now + SPEAKING_HOLD_MS)
  }

  /** Who counts as speaking at this instant; expired entries are released. */
  speaking(now: number): Set<string> {
    const active = new Set<string>()
    for (const [id, until] of this.until) {
      if (until > now) active.add(id)
      else this.until.delete(id)
    }
    return active
  }

  forget(id: string): void {
    this.until.delete(id)
  }

  /** Tracked speakers; a peer that stops talking leaves no residue. */
  get size(): number {
    return this.until.size
  }
}
