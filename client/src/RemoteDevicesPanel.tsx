import { useMemo } from 'react'
import { renderSVG } from 'uqr'
import type { Call, CallSnapshot, DeviceSettings, DeviceStatus } from '@screen-sharing/lib'
import type { RemoteDevice } from '@screen-sharing/protocol'
import { DeviceSettingsControls } from './DeviceSettingsControls.js'
import { displayName } from './feedViews.js'

/** Owner-side pairing and remote control for extra camera/mic devices. The
    state behind it — which devices are ours, what each last reported — is the
    call's; this only draws it. */
export function RemoteDevicesPanel({ call, snapshot }: { call: Call; snapshot: CallSnapshot }) {
  const { connection } = snapshot
  const mine = connection.devices.filter((d) => d.ownerId === connection.selfId)
  const others = connection.devices.filter((d) => d.ownerId !== connection.selfId)
  const ownerName = (device: RemoteDevice) => {
    const owner = connection.peers.find((p) => p.id === device.ownerId)
    return owner ? displayName(owner) : 'Unknown'
  }

  return (
    <>
      <h4>Phones and other cameras</h4>
      {connection.devices.length === 0 && (
        <p className="hint">Use Add camera to add a phone or tablet&rsquo;s camera to the room.</p>
      )}
      <ul className="remote-devices">
        {mine.map((device) => (
          <DeviceRow
            key={device.id}
            device={device}
            status={snapshot.deviceStatus.get(device.id)}
            rtt={snapshot.media.latency.get(device.id)?.networkRttMs ?? null}
            call={call}
          />
        ))}
        {others.map((device) => (
          <li key={device.id} className="remote-device">
            <span className={`dot ${device.online ? 'online' : 'offline'}`} />
            {ownerName(device)} · {device.label}
            {!device.online && <span className="hint"> (offline)</span>}
          </li>
        ))}
      </ul>
    </>
  )
}

/** The pairing code, while one is out: a QR code for the phone's camera app
 *  and the link it encodes. */
export function PairingDialog({ call, pairing }: { call: Call; pairing: { token: string; expiresAt: number } | null }) {
  const url = pairing ? `${location.origin}/device/${pairing.token}` : null
  const qr = useMemo(() => (url ? renderSVG(url) : null), [url])
  if (!url || !qr) return null
  return (
    <div className="qr-overlay" onClick={call.clearDeviceToken}>
      <div className="qr-card" role="dialog" aria-label="Add a camera" onClick={(e) => e.stopPropagation()}>
        <h3>Add a camera</h3>
        <p className="hint">Scan with the phone&rsquo;s camera. Its camera and microphone join the room as yours.</p>
        {/* uqr output is self-generated SVG markup, not remote content. */}
        <div className="qr-svg" dangerouslySetInnerHTML={{ __html: qr }} />
        <p className="hint">
          Or open <code>{url}</code>
        </p>
        <p className="hint">The code works once and expires in 5 minutes.</p>
        <button onClick={call.clearDeviceToken}>Done</button>
      </div>
    </div>
  )
}

function DeviceRow({
  device,
  status,
  rtt,
  call,
}: {
  device: RemoteDevice
  status: DeviceStatus | undefined
  rtt: number | null
  call: Call
}) {
  const send = (patch: Partial<DeviceSettings>) => call.controlDevice(device.id, patch)
  const settings = status?.settings
  return (
    <li className="remote-device">
      <div className="remote-device-head">
        <span className={`dot ${device.online ? 'online' : 'offline'}`} />
        {device.label}
        {!device.online && <span className="hint"> (offline)</span>}
        {device.online && rtt !== null && <span className="hint"> {Math.round(rtt)} ms</span>}
        <button className="ghost" title="Unpair this device" onClick={() => call.revokeDevice(device.id)}>
          Unpair
        </button>
      </div>
      {device.online && settings && status && (
        <>
          <div className="remote-device-controls">
            <button className={settings.micOn ? '' : 'device-toggled-off'} onClick={() => send({ micOn: !settings.micOn })}>
              {settings.micOn ? 'Mute' : 'Unmute'}
            </button>
            <button className={settings.camOn ? '' : 'device-toggled-off'} onClick={() => send({ camOn: !settings.camOn })}>
              {settings.camOn ? 'Hide video' : 'Show video'}
            </button>
          </div>
          <DeviceSettingsControls settings={settings} caps={status.caps} onPatch={send} />
        </>
      )}
    </li>
  )
}
