import { cameraPicker } from './cameraChoices.js'
import { RESOLUTIONS, type DeviceCaps, type DeviceSettings, type ResolutionKey } from '@screen-sharing/lib'

/**
 * The tunable (non-urgent) device settings, grouped and folded away behind a
 * disclosure so the panel leads with the two controls people actually reach
 * for mid-game: mute and hide. Shared verbatim by the device's own page and
 * the owner's remote panel — same controls, one implementation, whether the
 * patch travels through memory or over the rtc relay.
 */
export function DeviceSettingsControls({
  settings,
  caps,
  onPatch,
  extra,
}: {
  settings: DeviceSettings
  caps: DeviceCaps
  onPatch: (patch: Partial<DeviceSettings>) => void
  /** Controls that only make sense on one of the two surfaces. */
  extra?: React.ReactNode
}) {
  const picker = cameraPicker(caps.cameras, settings.cameraId)
  return (
    <details className="settings-disclosure">
      <summary>Settings</summary>
      <div className="settings-body">
        <section className="settings-group">
          <h4>Camera</h4>
          <label className="device-picker">
            Source
            <select
              value={picker.selected}
              disabled={caps.cameras.length === 0}
              onChange={(e) => onPatch({ cameraId: e.target.value || null })}
            >
              {/* A device whose camera list is unknown still shows what it uses. */}
              {caps.cameras.length === 0 && <option value="">{caps.camLabel || 'Default camera'}</option>}
              {/* A phone's dozen lenses, as Front and Back. */}
              {picker.options.map((option) => (
                <option key={option.deviceId} value={option.deviceId}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="device-picker">
            Resolution
            <select
              value={settings.resolution}
              onChange={(e) => onPatch({ resolution: e.target.value as ResolutionKey })}
            >
              {Object.keys(RESOLUTIONS).map((key) => (
                <option key={key} value={key}>
                  {key}
                </option>
              ))}
            </select>
          </label>
          {caps.zoom && (
            <label className="device-slider">
              Zoom ({(settings.zoom ?? caps.zoom.min).toFixed(1)}×)
              <input
                type="range"
                min={caps.zoom.min}
                max={caps.zoom.max}
                step={caps.zoom.step}
                value={settings.zoom ?? caps.zoom.min}
                onChange={(e) => onPatch({ zoom: Number(e.target.value) })}
              />
            </label>
          )}
        </section>
        <section className="settings-group">
          <h4>Microphone</h4>
          <label className="device-slider">
            Level ({Math.round(settings.gain * 100)}%)
            <input
              type="range"
              min={0}
              max={200}
              value={Math.round(settings.gain * 100)}
              onChange={(e) => onPatch({ gain: Number(e.target.value) / 100 })}
            />
          </label>
        </section>
        {extra}
      </div>
    </details>
  )
}
