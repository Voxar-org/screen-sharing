export interface CameraChoice {
  label: 'Front' | 'Back'
  deviceId: string
}

/** Which way a camera faces, from its name: iOS starts it with Front/Back,
 *  Android ends it with "facing front/back". Null for anything else. */
function sideOf(label: string): 'Front' | 'Back' | null {
  if (/^front\b|facing front/i.test(label)) return 'Front'
  if (/^back\b|facing back/i.test(label)) return 'Back'
  return null
}

/** The plain camera of a side first: the lens buttons switch to the others.
 *  Then, on a phone without one, whatever it has. */
const PREFERENCE = [/^(front|back) camera$/i, /dual wide/i, /dual/i, /triple/i, /ultra wide/i, /telephoto/i]
const rank = (label: string) => {
  const at = PREFERENCE.findIndex((re) => re.test(label))
  return at === -1 ? PREFERENCE.length : at
}

/**
 * A phone's cameras as a person picks them: Front and Back, each its plain
 * camera. A phone lists every lens and lens combination as a camera of its
 * own; the lenses are the buttons on your own tile (`lensButtons`). Null when the
 * cameras are not a phone's (any of them faces neither way): a computer's
 * cameras are different devices, and stay as they are.
 */
export function phoneCameras(cameras: readonly { deviceId: string; label: string }[]): CameraChoice[] | null {
  if (cameras.length === 0 || cameras.some((camera) => sideOf(camera.label) === null)) return null
  const choices: CameraChoice[] = []
  for (const side of ['Front', 'Back'] as const) {
    const best = cameras
      .filter((camera) => sideOf(camera.label) === side)
      .sort((a, b) => rank(a.label) - rank(b.label))[0]
    if (best) choices.push({ label: side, deviceId: best.deviceId })
  }
  return choices
}

/** The camera Start video turns on: a phone's front camera, so you see
 *  yourself first; otherwise the first camera; '' (any camera) before the
 *  browser has listed them. */
export function startCamera(cameras: readonly { deviceId: string; label: string }[]): string {
  return phoneCameras(cameras)?.find((choice) => choice.label === 'Front')?.deviceId ?? cameras[0]?.deviceId ?? ''
}

/** What a camera picker offers, and which option shows the camera now on: a
 *  phone's Front and Back, or else every camera by name. A phone's camera on
 *  through a lens not offered by name still shows as its side. */
export function cameraPicker(
  cameras: readonly { deviceId: string; label: string }[],
  onDeviceId: string | null,
): { options: { label: string; deviceId: string }[]; selected: string } {
  const sides = phoneCameras(cameras)
  const options = sides ?? cameras.map((camera, i) => ({ label: camera.label || `Camera ${i + 1}`, deviceId: camera.deviceId }))
  if (onDeviceId === null) return { options, selected: '' }
  if (options.some((option) => option.deviceId === onDeviceId)) return { options, selected: onDeviceId }
  const side = sideOf(cameras.find((camera) => camera.deviceId === onDeviceId)?.label ?? '')
  return { options, selected: sides?.find((choice) => choice.label === side)?.deviceId ?? onDeviceId }
}

/** A phone's single lenses, as its camera app labels them: widest first. Its
 *  combined cameras (Dual, Triple) are several lenses, not one. */
const LENSES: Array<{ match: RegExp; label: string }> = [
  { match: /ultra wide/i, label: '0.5×' },
  { match: /^(front|back) camera$/i, label: '1×' },
  { match: /telephoto/i, label: 'Tele' },
]

/**
 * The lens buttons on your own tile: one per camera on the side in use —
 * each lens of a phone is a camera of its own — widest first. None on a
 * computer, with the camera off, or with only one lens on that side.
 */
export function lensButtons(cameras: readonly { deviceId: string; label: string }[], onDeviceId: string | null): LensButton[] {
  if (onDeviceId === null || phoneCameras(cameras) === null) return []
  const side = sideOf(cameras.find((camera) => camera.deviceId === onDeviceId)?.label ?? '')
  if (side === null) return []
  const buttons = LENSES.flatMap(({ match, label }) => {
    const camera = cameras.find((c) => sideOf(c.label) === side && !/dual|triple/i.test(c.label) && match.test(c.label))
    return camera ? [{ label, deviceId: camera.deviceId }] : []
  })
  return buttons.length >= 2 ? buttons : []
}

export interface LensButton {
  label: string
  deviceId: string
}
