/**
 * Why someone's picture is bad, and whose fault it is — in plain language.
 *
 * Deliberately not a second Lag panel. That one is developer-facing and exists
 * to locate delay (`latency.ts`); this exists to answer one question a person
 * actually asks, which is *is this me or them*. Same `getStats` tick, different
 * audience, different bar: if it is not glanceable it is not doing its job.
 *
 * Free of WebRTC and DOM objects, like `latency.ts`, so the judgement calls
 * below are testable without a browser or a peer.
 */

type StatEntry = Record<string, unknown>

/** What is arriving from one peer. */
export interface VideoDown {
  fps: number | null
  width: number | null
  height: number | null
  /** Packets lost as a share of those sent in this window, not since the call
   * began — a cumulative ratio hides a bad minute after a good hour. */
  lossPct: number | null
  /** Milliseconds this peer's picture spent frozen during the window. */
  freezeMs: number | null
  /** Audio loss on the same connection. The tie-breaker when there is only one
   * other person in the call: an encoder short of bandwidth sheds video and
   * protects audio, so clean audio beside broken video points at their upload
   * rather than at the path between you. */
  audioLossPct: number | null
}

/** What the far end reports about the stream we send it. */
export interface VideoUp {
  lossPct: number | null
  rttMs: number | null
}

export interface VideoHealth {
  down: VideoDown
  up: VideoUp
  /** Why our own encoder is holding back, straight from the browser:
   * 'bandwidth', 'cpu', 'none', or null when it does not say. */
  limitation: string | null
}

/**
 * What counts as bad.
 *
 * These are product choices about what a person notices on a video tile, not
 * measurements — nothing here is sourced, and they are meant to be argued with.
 * Loss and freezing are what make a picture visibly break up; framerate is what
 * makes it look like a slideshow.
 */
export const POOR_LOSS_PCT = 3
export const POOR_FPS = 8
export const POOR_FREEZE_MS = 400
/** Audio loss high enough that the whole connection, not just video, is hurting. */
export const AUDIO_TROUBLE_PCT = 3

function num(entry: StatEntry | undefined, key: string): number | null {
  const value = entry?.[key]
  return typeof value === 'number' ? value : null
}

function find(entries: StatEntry[], type: string, kind: string): StatEntry | undefined {
  return entries.find((entry) => entry.type === type && entry.kind === kind)
}

/** Loss over the window as a percentage of what was sent to us in it. */
function windowedLossPct(prev: StatEntry | undefined, curr: StatEntry | undefined): number | null {
  const received = (num(curr, 'packetsReceived') ?? NaN) - (num(prev, 'packetsReceived') ?? NaN)
  const lost = (num(curr, 'packetsLost') ?? NaN) - (num(prev, 'packetsLost') ?? NaN)
  if (!Number.isFinite(received) || !Number.isFinite(lost)) return null
  const total = received + lost
  if (total <= 0) return null
  return (lost / total) * 100
}

export function deriveVideoHealth(prev: StatEntry[], curr: StatEntry[]): VideoHealth {
  const inPrev = find(prev, 'inbound-rtp', 'video')
  const inCurr = find(curr, 'inbound-rtp', 'video')
  const audioPrev = find(prev, 'inbound-rtp', 'audio')
  const audioCurr = find(curr, 'inbound-rtp', 'audio')
  const outCurr = find(curr, 'outbound-rtp', 'video')
  const remotePrev = find(prev, 'remote-inbound-rtp', 'video')
  const remoteCurr = find(curr, 'remote-inbound-rtp', 'video')

  const freezePrev = num(inPrev, 'totalFreezesDuration')
  const freezeCurr = num(inCurr, 'totalFreezesDuration')
  const freezeMs =
    freezePrev === null || freezeCurr === null ? null : Math.max(0, (freezeCurr - freezePrev) * 1000)

  // fractionLost is already a share of the last report, not a counter, so it
  // needs no windowing — but a stale report is worse than none, so the newer
  // of the two snapshots wins and the older is only a fallback.
  const fraction = num(remoteCurr, 'fractionLost') ?? num(remotePrev, 'fractionLost')
  const rttSec = num(remoteCurr, 'roundTripTime') ?? num(remotePrev, 'roundTripTime')

  return {
    down: {
      fps: num(inCurr, 'framesPerSecond'),
      width: num(inCurr, 'frameWidth'),
      height: num(inCurr, 'frameHeight'),
      lossPct: windowedLossPct(inPrev, inCurr),
      freezeMs,
      audioLossPct: windowedLossPct(audioPrev, audioCurr),
    },
    up: {
      lossPct: fraction === null ? null : fraction * 100,
      rttMs: rttSec === null ? null : rttSec * 1000,
    },
    limitation: typeof outCurr?.qualityLimitationReason === 'string' ? outCurr.qualityLimitationReason : null,
  }
}

export type VideoFault =
  | 'ok'
  /** Our own encoder is cutting quality; everyone else sees us badly. */
  | 'your-upload'
  /** Everything we receive is bad at once. */
  | 'your-connection'
  /** One peer among several is bad. */
  | 'their-connection'
  /** Two people, and the evidence does not separate the two explanations. */
  | 'unknown'

export interface VideoVerdict {
  fault: VideoFault
  /** One line, in plain words. Empty when there is nothing to say — a
   * healthy call should show nothing at all rather than a green badge nobody
   * reads. */
  message: string
  /** Peer ids the message is about. */
  peers: string[]
}

/** Whether a peer's picture is bad enough for a person to notice. A peer with
 * no video at all (camera off, not yet negotiated) is not "bad". */
export function isPoorVideo(down: VideoDown): boolean {
  const arriving = down.fps !== null || down.lossPct !== null || down.freezeMs !== null
  if (!arriving) return false
  if (down.lossPct !== null && down.lossPct > POOR_LOSS_PCT) return true
  if (down.freezeMs !== null && down.freezeMs > POOR_FREEZE_MS) return true
  if (down.fps !== null && down.fps < POOR_FPS) return true
  return false
}

/**
 * How long trouble must last before a tile admits to it.
 *
 * dndtable's owner watched the badges fire in a real session (dndtable#93) and reported that
 * "all instances were very temporary". A warning that appears on one bad second
 * is the failure this feature exists to avoid: it teaches people that the
 * badge means nothing, and then it means nothing on the call where it matters.
 *
 * A product choice like the thresholds above, and argued with the same way.
 */
export const POOR_SUSTAIN_MS = 3000

/**
 * Peers whose picture has been poor continuously for `POOR_SUSTAIN_MS`.
 *
 * `since` is the caller's state — peer id to when it first went bad — updated
 * in place. A peer that recovers is deleted rather than left behind, so a
 * flapping connection restarts its clock instead of banking progress toward a
 * warning it never sustained. That is the difference between "bad for three
 * seconds" and "bad three times", and only the first is worth interrupting
 * someone for.
 */
export function sustainedPoor(
  since: Map<string, number>,
  poorNow: ReadonlySet<string>,
  now: number,
  settleMs: number = POOR_SUSTAIN_MS,
): Set<string> {
  for (const id of since.keys()) {
    if (!poorNow.has(id)) since.delete(id)
  }
  const settled = new Set<string>()
  for (const id of poorNow) {
    // First sighting starts the clock at `now`, and is then judged like any
    // other: with a settle of zero it qualifies immediately, which is what a
    // caller asking for no delay means. Skipping the check on first sight
    // instead would make zero mean "one sample late", a difference no reader
    // of the call site would expect.
    const first = since.get(id) ?? now
    since.set(id, first)
    if (now - first >= settleMs) settled.add(id)
  }
  return settled
}

function nameList(ids: string[], nameOf: (id: string) => string): string {
  const names = ids.map(nameOf)
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/**
 * Turn everyone's health into one line.
 *
 * The order matters and is the whole design. Our own upload comes first,
 * because it is the only fault the person can do something about and the only
 * one that makes *them* the problem for everyone else. Then the two cases the
 * mesh answers for free: all bad is ours, one bad among several is theirs. What
 * is left is two people in a call, where the same broken stream is explained
 * equally well by their upload and by our download — there we lean on audio,
 * and where that does not separate them either, we say we cannot tell instead
 * of picking. A confident wrong answer here is worse than none: the person acts
 * on it, and reboots the wrong router.
 */
export function classifyVideo(
  health: Map<string, VideoHealth>,
  nameOf: (id: string) => string,
): VideoVerdict {
  const entries = [...health.entries()]
  if (entries.length === 0) return { fault: 'ok', message: '', peers: [] }

  const limitation = entries.map(([, h]) => h.limitation).find((l) => l === 'cpu' || l === 'bandwidth')
  if (limitation !== undefined) {
    return {
      fault: 'your-upload',
      peers: [],
      message:
        limitation === 'cpu'
          ? 'Your video is being cut back because this device is busy — others see you at reduced quality.'
          : 'Your video is being cut back to fit your upload — others see you at reduced quality.',
    }
  }

  const poor = entries.filter(([, h]) => isPoorVideo(h.down))
  if (poor.length === 0) return { fault: 'ok', message: '', peers: [] }

  const receiving = entries.filter(
    ([, h]) => h.down.fps !== null || h.down.lossPct !== null || h.down.freezeMs !== null,
  )
  const poorIds = poor.map(([id]) => id)

  if (receiving.length > 1 && poor.length === receiving.length) {
    return {
      fault: 'your-connection',
      peers: poorIds,
      message: 'Everyone looks bad to you at once, which usually means your connection, not theirs.',
    }
  }

  if (receiving.length > 1) {
    return {
      fault: 'their-connection',
      peers: poorIds,
      message: `${nameList(poorIds, nameOf)} is coming through badly. Everyone else looks fine, so it is not yours.`,
    }
  }

  // One other person. Their audio is the only independent evidence there is.
  const [onlyId, only] = poor[0]
  const audio = only.down.audioLossPct
  if (audio !== null && audio <= AUDIO_TROUBLE_PCT) {
    return {
      fault: 'their-connection',
      peers: [onlyId],
      message: `${nameOf(onlyId)}'s video is struggling while their audio is clean, so it is most likely their connection.`,
    }
  }
  return {
    fault: 'unknown',
    peers: [onlyId],
    message: `${nameOf(onlyId)}'s picture is breaking up. With only the two of you connected, the app cannot tell whose connection it is.`,
  }
}
