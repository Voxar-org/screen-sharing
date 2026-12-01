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

/** iOS's virtual cameras first: they switch lenses by themselves as they zoom,
 *  so the camera that combines the most lenses does the most. Then the plain
 *  camera, then single special lenses. */
const PREFERENCE = [/triple/i, /dual wide/i, /dual/i, /^(front|back) camera$/i, /ultra wide/i, /telephoto/i]
const rank = (label: string) => {
  const at = PREFERENCE.findIndex((re) => re.test(label))
  return at === -1 ? PREFERENCE.length : at
}

/**
 * A phone's cameras as a person picks them: Front and Back, each the camera
 * that does the most. A phone lists every lens and lens combination as a
 * camera of its own, which nobody wants to choose between. Null when the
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
