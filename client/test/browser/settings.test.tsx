import { cleanup, render } from 'vitest-browser-react'
import { afterEach, describe, expect, test } from 'vitest'
import { userEvent } from 'vitest/browser'
import type { Call, CallSnapshot, MediaSnapshot } from '@screen-sharing/lib'
import { FULL_FRAME, IDLE_MEDIA } from '@screen-sharing/lib'
import { SettingsPanel } from '../../src/SettingsPanel.js'

// Picking cameras in settings: a set of them where the device runs several,
// one at a time where it cannot (iOS) — so the picker is a choice, not a set.

afterEach(() => cleanup())

// A computer's cameras: separate devices, offered by their own names.
const cameras = [
  { deviceId: 'front', label: 'FaceTime HD Camera', kind: 'videoinput', groupId: '' },
  { deviceId: 'back', label: 'Desk Camera', kind: 'videoinput', groupId: '' },
] as unknown as MediaDeviceInfo[]

function mount(media: Partial<MediaSnapshot>) {
  const calls: string[] = []
  const call = {
    enableCamera: (id: string) => void calls.push(`on:${id}`),
    switchCamera: (id: string) => void calls.push(`switch:${id}`),
    disableCamera: (id: string) => void calls.push(`off:${id}`),
    setMic: () => {},
    setOutput: () => {},
    testLoopback: () => {},
    measureLag: () => {},
    requestDevicePairing: () => {},
  } as unknown as Call
  const snapshot = {
    connection: { peers: [], devices: [], selfId: 'me', deviceToken: null },
    media: { ...IDLE_MEDIA, status: 'on', cameras, ...media },
    deviceStatus: new Map(),
    videos: [],
  } as unknown as CallSnapshot
  return { calls, screen: render(<SettingsPanel call={call} snapshot={snapshot} onClose={() => {}} />) }
}

describe('picking a camera', () => {
  test('one camera at a time: a dropdown, and picking one switches to it', async () => {
    const { calls, screen } = mount({ oneCameraAtATime: true })
    const picker = (await screen).getByRole('combobox', { name: 'Camera' })
    await expect.element(picker).toHaveValue('')
    await userEvent.selectOptions(picker, 'Desk Camera')
    expect(calls).toEqual(['switch:back'])
  })

  test('picking Off turns the camera that is on off', async () => {
    const stream = new MediaStream()
    const { calls, screen } = mount({
      oneCameraAtATime: true,
      localFeeds: [{ feedId: 'f', deviceId: 'front', label: 'FaceTime HD Camera', stream, camera: stream, crop: () => FULL_FRAME, framing: FULL_FRAME, maxFraming: 5, minFraming: 1, facing: null }],
    })
    const picker = (await screen).getByRole('combobox', { name: 'Camera' })
    await expect.element(picker).toHaveValue('front')
    await userEvent.selectOptions(picker, 'Off')
    expect(calls).toEqual(['off:front'])
  })

  test("a phone's many lenses are just Front and Back, each its plain camera", async () => {
    const iphone = ['Front Ultra Wide Camera', 'Back Triple Camera', 'Back Ultra Wide Camera', 'Back Camera', 'Front Camera', 'Back Telephoto Camera'].map(
      (label) => ({ deviceId: label, label, kind: 'videoinput', groupId: '' }),
    ) as unknown as MediaDeviceInfo[]
    const { calls, screen } = mount({ oneCameraAtATime: true, cameras: iphone })
    const picker = (await screen).getByRole('combobox', { name: 'Camera' })
    expect([...(picker.element() as HTMLSelectElement).options].map((o) => o.text)).toEqual(['Off', 'Front', 'Back'])
    await userEvent.selectOptions(picker, 'Back')
    expect(calls).toEqual(['switch:Back Camera'])
  })

  test('the back camera on shows as Back, whichever back lens it is', async () => {
    const iphone = ['Back Triple Camera', 'Back Ultra Wide Camera', 'Front Camera'].map((label) => ({ deviceId: label, label, kind: 'videoinput', groupId: '' })) as unknown as MediaDeviceInfo[]
    const { screen } = mount({
      oneCameraAtATime: true,
      cameras: iphone,
      localFeeds: [{ feedId: 'f', deviceId: 'Back Ultra Wide Camera', label: 'Back Ultra Wide Camera', stream: new MediaStream(), camera: new MediaStream(), crop: () => FULL_FRAME, framing: FULL_FRAME, maxFraming: 5, minFraming: 1, facing: null }],
    })
    await expect.element((await screen).getByRole('combobox', { name: 'Camera' })).toHaveValue('Back Triple Camera')
  })

  test('CONTROL: a device that runs several gets one switch per camera', async () => {
    const { screen } = mount({ oneCameraAtATime: false })
    await expect.element((await screen).getByRole('checkbox', { name: 'Desk Camera' })).toBeInTheDocument()
    expect((await screen).container.querySelector('select[aria-label="Camera"]')).toBeNull()
  })
})
