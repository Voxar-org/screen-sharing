import { useEffect, useState, useSyncExternalStore } from 'react'
import { DEFAULT_DEVICE_SETTINGS, DeviceSession, type DeviceSnapshot } from '@screen-sharing/lib'
import { DeviceSettingsControls } from './DeviceSettingsControls.js'

const EMPTY: DeviceSnapshot = {
  link: 'connecting',
  deviceId: null,
  settings: DEFAULT_DEVICE_SETTINGS,
  caps: { zoom: null, camLabel: '', cameras: [] },
  previewStream: null,
  peerCount: 0,
  insecureOrigin: false,
  camFailed: false,
  micFailed: false,
}

const emptySubscribe = () => () => {}
const getEmpty = () => EMPTY

/** Keep the screen awake while sending; camera capture dies with the screen.
 *
 * Reports whether the screen is actually being held awake. Unsupported,
 * refused (battery saver is the common one — a phone propped up somewhere
 * is nobody's foreground app) and released-by-the-system are one answer as far as
 * the room is concerned: this phone will sleep and its tile will freeze. The
 * page says so, which it cannot do from `'wakeLock' in navigator`. */
function useWakeLock(): boolean {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    let lock: WakeLockSentinel | null = null
    let disposed = false
    const acquire = async () => {
      if (lock !== null) return
      try {
        const next = (await navigator.wakeLock?.request('screen')) ?? null
        if (disposed) {
          void next?.release()
          return
        }
        lock = next
        setHeld(next !== null)
        next?.addEventListener('release', () => {
          lock = null
          setHeld(false)
        })
      } catch {
        // Refused. Not an error to surface as one — the hint is the whole
        // response, and it is showing precisely because this failed.
        setHeld(false)
      }
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') void acquire()
    }
    void acquire()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', onVisible)
      void lock?.release()
    }
  }, [])
  return held
}

const STATUS_TEXT = {
  connecting: 'Connecting…',
  online: 'Sending to the room',
  reconnecting: 'Connection lost — reconnecting…',
  rejected: 'This pairing is no longer valid. Ask the person you are with for a fresh code.',
  incompatible: 'The call server was updated. Reload this page; if that does not help, try again in a minute.',
  displaced: 'This camera was opened in another tab or window, which is sending now. Reload here to take it back.',
} as const

export function DevicePage({
  url,
  token,
  deviceId,
}: {
  url: string
  token: string | null
  deviceId: string | null
}) {
  const [session, setSession] = useState<DeviceSession | null>(null)
  const [showPreview, setShowPreview] = useState(true)
  /** Asked twice, because coming back needs a fresh pairing from the room and
   *  this button sits under a thumb on a phone. */
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [left, setLeft] = useState(false)
  const screenHeldAwake = useWakeLock()

  useEffect(() => {
    const next = new DeviceSession({
      url,
      token,
      deviceId,
      // The code is spent; reloads must come back through the credential URL.
      onPaired: (id) => history.replaceState(null, '', `/device/d/${encodeURIComponent(id)}`),
    })
    next.start()
    setSession(next)
    return () => {
      next.stop()
      setSession(null)
    }
  }, [url, token, deviceId])

  const snap = useSyncExternalStore(
    session?.subscribe ?? emptySubscribe,
    session?.getSnapshot ?? getEmpty,
  )
  const { settings, caps } = snap

  const patch = (p: Parameters<DeviceSession['applyLocal']>[0]) => session?.applyLocal(p)

  // Deliberately a terminal screen rather than a return to the pairing prompt:
  // the pairing is revoked, so offering to reconnect here would offer something
  // that cannot work. dndtable's owner asked for a disconnect button from the
  // playtest; this is what it leaves behind (dndtable#209).
  if (left) {
    return (
      <div className="device-page">
        <header className="device-status device-status-offline">
          <span className="dot" />
          Disconnected
        </header>
        <p className="hint">
          This phone has stopped being a camera and the room has been told. Scan a new code to
          pair it again.
        </p>
      </div>
    )
  }

  return (
    <div className="device-page">
      <header className={`device-status device-status-${snap.link}`}>
        <span className="dot" />
        {STATUS_TEXT[snap.link]}
        {snap.link === 'online' && (
          <span className="hint">
            {' '}
            · {snap.peerCount} listener{snap.peerCount === 1 ? '' : 's'}
          </span>
        )}
      </header>

      {snap.insecureOrigin && (
        <p className="error">
          This page origin can't use the camera or microphone — open the QR link over https.
        </p>
      )}
      {!snap.insecureOrigin && snap.camFailed && (
        <p className="error">Camera unavailable — check the browser permission.</p>
      )}
      {!snap.insecureOrigin && snap.micFailed && (
        <p className="error">Microphone unavailable — check the browser permission.</p>
      )}

      {snap.link !== 'rejected' && snap.link !== 'displaced' && (
        <>
          <div className="device-preview">
            {showPreview && snap.previewStream && settings.camOn ? (
              <video
                autoPlay
                playsInline
                muted
                ref={(el) => {
                  if (el && el.srcObject !== snap.previewStream) el.srcObject = snap.previewStream
                }}
              />
            ) : (
              <div className="device-preview-off">
                {settings.camOn ? 'Preview hidden' : 'Camera off'}
              </div>
            )}
          </div>

          <div className="device-controls">
            <button
              className={settings.micOn ? '' : 'device-toggled-off'}
              onClick={() => patch({ micOn: !settings.micOn })}
            >
              {settings.micOn ? 'Mute mic' : 'Unmute mic'}
            </button>
            <button
              className={settings.camOn ? '' : 'device-toggled-off'}
              onClick={() => patch({ camOn: !settings.camOn })}
            >
              {settings.camOn ? 'Hide video' : 'Show video'}
            </button>
          </div>

          <div className="device-controls">
            {confirmLeave ? (
              <>
                <button
                  onClick={() => {
                    session?.leave()
                    setLeft(true)
                  }}
                >
                  Yes, disconnect
                </button>
                <button className="ghost" onClick={() => setConfirmLeave(false)}>
                  Stay connected
                </button>
              </>
            ) : (
              <button className="ghost" onClick={() => setConfirmLeave(true)}>
                Disconnect
              </button>
            )}
          </div>
          {confirmLeave && (
            <p className="hint">
              The room stops seeing this phone, and pairing it again needs a new code. To
              pause instead, use the mic and video buttons above.
            </p>
          )}

          <DeviceSettingsControls
            settings={settings}
            caps={caps}
            onPatch={patch}
            extra={
              <section className="settings-group">
                <h4>This screen</h4>
                <button className="ghost" onClick={() => setShowPreview((v) => !v)}>
                  {showPreview ? 'Hide preview' : 'Show preview'}
                </button>
                <p className="hint">Hiding the preview saves battery; sending continues.</p>
              </section>
            }
          />

          {!screenHeldAwake && (
            <p className="hint">Keep this screen on — the camera stops when the phone sleeps.</p>
          )}
        </>
      )}
    </div>
  )
}
