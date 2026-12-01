import { cleanup, render } from 'vitest-browser-react'
import { afterEach, describe, expect, test } from 'vitest'
import { userEvent } from 'vitest/browser'
import type { Call, CallSnapshot, MediaSnapshot } from '@screen-sharing/lib'
import { IDLE_MEDIA } from '@screen-sharing/lib'
import { SettingsPanel } from '../../src/SettingsPanel.js'

// Picking cameras in settings: a set of them where the device runs several,
// one at a time where it cannot (iOS) — so the picker is a choice, not a set.

afterEach(() => cleanup())

const cameras = [
  { deviceId: 'front', label: 'Front Camera', kind: 'videoinput', groupId: '' },
  { deviceId: 'back', label: 'Back Camera', kind: 'videoinput', groupId: '' },
] as unknown as MediaDeviceInfo[]

function mount(media: Partial<MediaSnapshot>) {
  const calls: string[] = []
  const call = {
    enableCamera: (id: string) => void calls.push(`on:${id}`),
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
  test('one camera at a time: a dropdown, and picking one turns it on', async () => {
    const { calls, screen } = mount({ oneCameraAtATime: true })
    const picker = (await screen).getByRole('combobox', { name: 'Camera' })
    await expect.element(picker).toHaveValue('')
    await userEvent.selectOptions(picker, 'Back Camera')
    expect(calls).toEqual(['on:back'])
  })

  test('picking Off turns the camera that is on off', async () => {
    const stream = new MediaStream()
    const { calls, screen } = mount({
      oneCameraAtATime: true,
      localFeeds: [{ feedId: 'f', deviceId: 'front', label: 'Front Camera', stream, zoom: null, facing: null }],
    })
    const picker = (await screen).getByRole('combobox', { name: 'Camera' })
    await expect.element(picker).toHaveValue('front')
    await userEvent.selectOptions(picker, 'Off')
    expect(calls).toEqual(['off:front'])
  })

  test('CONTROL: a device that runs several gets one switch per camera', async () => {
    const { screen } = mount({ oneCameraAtATime: false })
    await expect.element((await screen).getByRole('checkbox', { name: 'Back Camera' })).toBeInTheDocument()
    expect((await screen).container.querySelector('select[aria-label="Camera"]')).toBeNull()
  })
})
