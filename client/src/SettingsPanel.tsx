import { useEffect } from 'react'
import type { Call, CallSnapshot, MediaSnapshot } from '@screen-sharing/lib'
import type { Peer } from '@screen-sharing/protocol'
import { colorFor, displayName } from './feedViews.js'
import { cameraPicker, phoneCameras } from './cameraChoices.js'
import { RemoteDevicesPanel } from './RemoteDevicesPanel.js'

function DevicePicker({
  label,
  devices,
  value,
  onChange,
}: {
  label: string
  devices: MediaDeviceInfo[]
  value: string
  onChange: (deviceId: string) => void
}) {
  return (
    <label className="device-picker">
      {label}
      {/* Present even before the device list arrives, disabled, so the panel
          keeps its shape instead of growing rows as permissions settle. */}
      <select
        value={value}
        disabled={devices.length === 0}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">System default</option>
        {devices.map((d, i) => (
          <option key={d.deviceId || i} value={d.deviceId}>
            {d.label || `${label} ${i + 1}`}
          </option>
        ))}
      </select>
    </label>
  )
}

/** One camera at a time on this device (iOS, every browser there), or a
 *  phone: a choice, not a set. Picking one switches to it. A phone's dozen
 *  lenses are offered as Front and Back. */
function OneCameraPicker({ call, media }: { call: Call; media: MediaSnapshot }) {
  const on = media.localFeeds[0]
  const { options, selected } = cameraPicker(media.cameras, on?.deviceId ?? null)
  return (
    <label className="device-picker">
      Camera
      <select
        aria-label="Camera"
        value={selected}
        onChange={(e) => {
          if (e.target.value) call.enableCamera(e.target.value)
          else if (on) call.disableCamera(on.deviceId)
        }}
      >
        <option value="">Off</option>
        {options.map((option) => (
          <option key={option.deviceId} value={option.deviceId}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  )
}

function LagPanel({ peer, media, measureLag }: { peer: Peer; media: MediaSnapshot; measureLag: (id: string) => void }) {
  const stats = media.latency.get(peer.id)
  const measured = media.lagResults.get(peer.id)
  const busy = media.measuring !== null
  const fmt = (v: number | null | undefined, suffix = ' ms') =>
    v === null || v === undefined ? '—' : `${Math.round(v)}${suffix}`
  return (
    <div className="lag-panel">
      <div className="lag-head">
        <span className="dot" style={{ background: colorFor(peer.id) }} />
        {displayName(peer)}
        <button
          className="ghost"
          disabled={busy}
          onClick={() => measureLag(peer.id)}
          title="Send a tone through the media path and time the echo"
        >
          {media.measuring === peer.id ? 'Measuring…' : 'Measure'}
        </button>
      </div>
      <dl className="lag-stats">
        {measured !== undefined && (
          <>
            <dt>measured one-way</dt>
            <dd className={measured === null ? 'error' : ''}>
              {measured === null ? 'timeout' : `~${measured} ms`}
            </dd>
          </>
        )}
        <dt>network RTT</dt>
        <dd>{fmt(stats?.networkRttMs)}</dd>
        <dt>jitter buffer</dt>
        <dd>{fmt(stats?.jitterBufferMs)}</dd>
        <dt>output buffer</dt>
        <dd>{fmt(stats?.playoutMs)}</dd>
      </dl>
    </div>
  )
}

/**
 * Everything adjustable about this call, in one place and grouped by what it
 * affects. Mute and leave stay outside — they are the controls needed
 * mid-sentence.
 */
export function SettingsPanel({ call, snapshot, onClose }: { call: Call; snapshot: CallSnapshot; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const { media, connection } = snapshot
  const others = connection.peers.filter((p) => p.id !== connection.selfId)

  return (
    <div className="settings-scrim" onPointerDown={onClose}>
      <aside
        className="settings-panel"
        role="dialog"
        aria-label="Call settings"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <header className="settings-panel-head">
          <h2>Settings</h2>
          <button className="ghost" onClick={onClose}>
            Close
          </button>
        </header>

        <div className="settings-body">
          <section className="settings-group">
            <h4>Audio</h4>
            {media.status === 'error' && media.mediaError === 'insecure-origin' && (
              <p className="error">
                This page origin can&rsquo;t use the camera or microphone. Open it over https (or on this
                machine via localhost).
              </p>
            )}
            {media.status === 'error' && media.mediaError !== 'insecure-origin' && (
              <p className="error">Microphone unavailable — check permission and device.</p>
            )}
            {media.status === 'off' && <p className="hint">Starting…</p>}
            {/* dndtable#233. The device you PICKED failed. Not status 'error':
                the session is fine and the previous microphone is still
                running, so this sits beside the picker rather than claiming all
                of media is down. It also explains why the picker snapped back. */}
            {media.deviceError?.kind === 'mic' && (
              <p className="error">
                {media.deviceError.recovered
                  ? 'That microphone would not open — your previous one is back on.'
                  : 'That microphone would not open — still using the previous one.'}
              </p>
            )}
            <DevicePicker label="Microphone" devices={media.mics} value={media.micId} onChange={call.setMic} />
            <DevicePicker label="Output" devices={media.outputs} value={media.outputId} onChange={call.setOutput} />
            {media.deviceError?.kind === 'camera' && (
              <p className="error">That camera would not open — it has been removed from your list.</p>
            )}
          </section>

          <section className="settings-group">
            <h4>Video</h4>
            {media.cameras.length === 0 ? (
              <p className="hint">
                {media.status === 'on'
                  ? 'No cameras found on this computer.'
                  : 'Cameras appear once the browser grants access.'}
              </p>
            ) : (
              media.oneCameraAtATime || phoneCameras(media.cameras) ? (
                <OneCameraPicker call={call} media={media} />
              ) : (
                <ul className="camera-list">
                  {media.cameras.map((cam, i) => {
                    const active = media.localFeeds.some((f) => f.deviceId === cam.deviceId)
                    return (
                      <li key={cam.deviceId || i}>
                        <label className="camera-toggle">
                          <input
                            type="checkbox"
                            checked={active}
                            onChange={(e) =>
                              e.target.checked ? call.enableCamera(cam.deviceId) : call.disableCamera(cam.deviceId)
                            }
                          />
                          {cam.label || `Camera ${i + 1}`}
                        </label>
                      </li>
                    )
                  })}
                </ul>
              )
            )}
          </section>

          <section className="settings-group">
            <RemoteDevicesPanel call={call} snapshot={snapshot} />
          </section>

          {/* For finding out why a call sounds late; closed by default because
              nobody needs it to talk. */}
          <details className="settings-group diagnostics">
            <summary>Diagnostics</summary>
            <div className="loop-test">
              <button
                className="ghost"
                disabled={media.loopTesting || media.status !== 'on'}
                onClick={call.testLoopback}
                title="Beep the speakers and time until the microphone hears it"
              >
                {media.loopTesting ? 'Listening…' : 'Test audio loop'}
              </button>
              {media.loopResult && (
                <span className={media.loopResult.ms === null ? 'error' : ''}>
                  {media.loopResult.ms === null
                    ? 'no beep detected'
                    : `speaker→mic ~${media.loopResult.ms} ms${media.loopResult.raw ? ' (raw mic)' : ''}`}
                </span>
              )}
            </div>
            {others.length === 0 ? (
              <p className="hint">Per-person latency appears once someone else is here.</p>
            ) : (
              others.map((p) => <LagPanel key={p.id} peer={p} media={media} measureLag={call.measureLag} />)
            )}
          </details>
        </div>
      </aside>
    </div>
  )
}
