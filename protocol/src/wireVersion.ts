/**
 * The version of the wire protocol this build speaks.
 *
 * Bumped by hand, as part of the change that alters the wire — never
 * automatically, because the number is a claim about compatibility and only the
 * person making the change knows which kind it is:
 *
 * - **major** — a client that does not know about the change breaks. A field
 *   removed or renamed, a type changed, the meaning of an existing field
 *   changed. Every player reloads.
 * - **minor** — additive and ignorable. A new optional field, a new event kind
 *   an old client can drop on the floor, a widened enum whose unknown values
 *   already degrade. An old client keeps working; a client *newer* than the
 *   server does not (see `isWireCompatible`).
 * - **patch** — no observable change to the wire at all.
 *
 * Getting this wrong in one direction makes the version decoration; in the
 * other it means a forced reload on every deploy (dndtable#80, from the
 * owner's decision in dndtable#26).
 */
// 1.0.0: the protocol as extracted from dndtable (wire 3.0.0 there), reduced
// to signaling: join by token, presence, the rtc relay and device pairing.
export const WIRE_VERSION = '1.0.0'

export interface WireVersion {
  major: number
  minor: number
  patch: number
}

/** Strict on purpose: a version this code cannot read is not a version it may
 * guess at. Returns null rather than throwing — it parses input that arrived
 * over a socket, and one malformed packet must never take the room down. */
export function parseWireVersion(raw: string | undefined): WireVersion | null {
  if (raw === undefined) return null
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(raw)
  if (!match) return null
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) }
}

/**
 * Whether a client compiled against `client` can talk to a server speaking
 * `server`.
 *
 * Compatibility rather than equality, which is the whole of the owner's
 * decision: *"so client doesn't have to update even if a change was backwards
 * compatible"* (dndtable#26).
 *
 * Two rules, and the second is the one people forget:
 *
 * 1. **Majors must match.** A major bump is defined as the kind of change an
 *    unaware client cannot survive.
 * 2. **The client's minor may not be ahead of the server's.** A client built
 *    against a newer minor expects a field this server does not send, so it
 *    reads `undefined` and behaves as though the table said something it did
 *    not. This is the ordinary state of affairs during a rollback, which is
 *    exactly when nobody is in the mood to debug it.
 *
 * Anything unreadable or absent is incompatible. A server that sends no version
 * predates versioning, and "absent" is not a synonym for "fine".
 */
export function isWireCompatible(
  server: string | undefined,
  client: string | undefined,
): boolean {
  const s = parseWireVersion(server)
  const c = parseWireVersion(client)
  if (!s || !c) return false
  if (s.major !== c.major) return false
  return c.minor <= s.minor
}
