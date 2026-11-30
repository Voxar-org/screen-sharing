/** Which pointers get the chrome that only a precise device can use.
 *
 * The video tiles hide their resize handles from a finger — a fingertip covers
 * the handle it is aiming at — and show them to a pen or mouse. Deciding that
 * is one predicate, so it lives here rather than inside a hover handler where
 * it cannot be tested.
 */

/**
 * True for every pointer that is not a finger.
 *
 * Deliberately *not* an enumeration of `'pen' | 'mouse'`. Pointer Events Level 3
 * does not define `pointerType` as a closed union: it is the empty string when
 * the device cannot be determined, and may be a vendor-prefixed value. Code that
 * listed the precise types left anything else matching no branch at all, so the
 * mode kept whatever the previous pointer had set — a finger hid the handles and
 * an unrecognised stylus never brought them back.
 *
 * The asymmetry is the point. Offering handles to a finger costs a little
 * clutter and the finger can still use them; hiding them from a pen makes
 * resizing undiscoverable, with no affordance anywhere saying it exists. So an
 * unknown pointer fails toward being treated as precise.
 *
 * https://www.w3.org/TR/pointerevents3/#dom-pointerevent-pointertype
 */
export function isPrecisePointer(pointerType: string): boolean {
  return pointerType !== 'touch'
}

/** Which kind of input the person last actually used.
 *
 * dndtable's owner on dndtable#355: "Touch screen controls are shown even for non-touch devices.
 * Show them if touch is used. Hide them if keyboard is used." **That is a rule
 * about behaviour, not about hardware**, and the difference decides the
 * implementation. A capability probe — `maxTouchPoints`, `ontouchstart`, a
 * `pointer: coarse` query — answers "could this device touch", and every tablet
 * at this table also has a keyboard while a touchscreen laptop has both. A
 * static answer is wrong for the same device at different moments.
 *
 * Both halves of his sentence are here, and the second is the one a naive
 * implementation drops: a key press flips it back. */
export type InputKind = 'touch' | 'precise'

export function inputAfterPointer(pointerType: string): InputKind {
  return isPrecisePointer(pointerType) ? 'precise' : 'touch'
}

/** A key press means hands are on a keyboard, whatever the screen can do. */
export function inputAfterKey(): InputKind {
  return 'precise'
}
