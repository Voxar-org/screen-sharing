import { describe, expect, test } from 'vitest'
import { WIRE_VERSION, isWireCompatible, parseWireVersion } from '../src/wireVersion.js'

// The wire had no version at all, so a client that outlived a deploy failed
// per-message — late, confusingly, and repeatedly — instead of at the handshake
// where a refusal can say what is wrong (dndtable#80). The owner's decision (dndtable#26) is
// semver-shaped and, importantly, that the client checks *compatibility* rather
// than equality: "so client doesn't have to update even if a change was
// backwards compatible."
//
// What counts as which is the part worth getting right. A version that bumps
// major for every change means a reload every deploy; one that never bumps
// major means the version is decoration.

describe('what the version means', () => {
  test('the shipped version is semver-shaped', () => {
    expect(WIRE_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
  })

  test('a version that is not semver is refused rather than guessed at', () => {
    // An unparseable version arriving from the wire is not an invitation to
    // assume the best: a server that cannot say what it speaks is one this
    // client cannot check itself against.
    for (const bad of ['', '1', '1.2', 'v1.2.3', '1.2.x', 'latest', '1.2.3.4']) {
      expect(parseWireVersion(bad), bad).toBeNull()
    }
    expect(parseWireVersion('2.10.3')).toEqual({ major: 2, minor: 10, patch: 3 })
  })
})

describe('who can talk to whom', () => {
  const compatible = (server: string | undefined, client: string) =>
    isWireCompatible(server, client)

  test('the same version is compatible, obviously', () => {
    expect(compatible('1.4.2', '1.4.2')).toBe(true)
  })

  test('a patch difference either way is nothing to the wire', () => {
    // Patch is reserved for changes the wire cannot observe. If a patch bump
    // ever breaks a client, the bump was wrong, not the rule.
    expect(compatible('1.4.9', '1.4.0')).toBe(true)
    expect(compatible('1.4.0', '1.4.9')).toBe(true)
  })

  test('a client older by a minor is fine — that is the point of the decision', () => {
    // The server added something optional. A client that does not know about it
    // ignores it and keeps working, and must not be told to reload for that.
    expect(compatible('1.5.0', '1.4.0')).toBe(true)
  })

  test('a client NEWER by a minor is not fine', () => {
    // The direction people forget. This client was compiled against a field the
    // server does not send, so it will read undefined and behave as though the
    // table said something it did not. It happens on every rollback.
    expect(compatible('1.4.0', '1.5.0')).toBe(false)
  })

  test('a major difference is incompatible in both directions', () => {
    expect(compatible('2.0.0', '1.9.9')).toBe(false)
    expect(compatible('1.9.9', '2.0.0')).toBe(false)
  })

  test('an unreadable version on either side is incompatible, not assumed-fine', () => {
    expect(compatible('nonsense', WIRE_VERSION)).toBe(false)
    expect(compatible(WIRE_VERSION, 'nonsense')).toBe(false)
  })

  test('a missing version is incompatible: it is a server from before versioning', () => {
    // Absent is not "compatible by default". A server that sends no version is
    // older than this rule, and the client cannot know what it speaks.
    expect(compatible(undefined, WIRE_VERSION)).toBe(false)
  })
})
