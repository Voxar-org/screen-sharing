import { useCallback, useEffect, useMemo, useState } from 'react'
import { useCall } from '@screen-sharing/lib/react'
import { Icon, type IconName } from './Icon.js'
import { PairingDialog } from './RemoteDevicesPanel.js'
import { SettingsPanel } from './SettingsPanel.js'
import { Stage } from './Stage.js'
import { isStartedRoom, shareCodeFor, signalUrl } from './tokenSource.js'

/** One round control: an icon with its word beneath. `off` is the state a
 *  person would want to notice — muted, camera off. */
function Control({
  icon,
  label,
  onClick,
  off = false,
  danger = false,
  disabled = false,
}: {
  icon: IconName
  label: string
  onClick: () => void
  off?: boolean
  danger?: boolean
  disabled?: boolean
}) {
  return (
    <button
      className={['control', off ? 'off' : '', danger ? 'danger' : ''].filter(Boolean).join(' ')}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={off || undefined}
    >
      <Icon name={icon} />
      <span>{label}</span>
    </button>
  )
}

/**
 * One room. `room` only when the token leaves the room open and one was
 * created; a token that names its room needs nothing more. Either way the
 * room shown is the one the server put us in.
 */
export function CallPage({
  room,
  token,
  onExit,
}: {
  room: string | undefined
  token: () => Promise<string>
  onExit: (room: string | null) => void
}) {
  const options = useMemo(
    () => ({ url: signalUrl(location, import.meta.env.VITE_SIGNAL_URL), token, ...(room ? { room } : {}) }),
    [room, token],
  )
  const { call, snapshot } = useCall(options)
  const { connection, media } = snapshot
  const roomName = connection.room ?? room ?? ''

  const [settingsOpen, setSettingsOpen] = useState(false)
  const [shared, setShared] = useState<'copied' | 'failed' | null>(null)
  // The room's share link, from the demo's server, asked for as soon as we
  // are in so the button can copy within the tap itself: a browser grants the
  // clipboard only to the gesture. None where the server keeps no links.
  const [shareCode, setShareCode] = useState<string | null>(null)
  const joined = connection.status === 'joined'
  useEffect(() => {
    if (!joined || shareCode !== null) return
    let live = true
    void token()
      .then((current) => shareCodeFor((url, init) => fetch(url, init), current))
      .then((code) => live && setShareCode(code), () => {})
    return () => {
      live = false
    }
  }, [joined, shareCode, token])
  const shareLink = shareCode ? `${location.origin}/#${new URLSearchParams({ join: shareCode })}` : null
  const share = () => {
    if (!shareLink) return
    // A phone's share sheet where there is one; the clipboard otherwise.
    if (navigator.share) {
      void navigator.share({ url: shareLink }).catch(() => {})
      return
    }
    navigator.clipboard.writeText(shareLink).then(
      () => setShared('copied'),
      () => setShared('failed'),
    )
    setTimeout(() => setShared(null), 2000)
  }
  const closeSettings = useCallback(() => setSettingsOpen(false), [])
  const reportViewSize = useCallback(
    (peerId: string, feedId: string, width: number) => call?.reportViewSize(peerId, feedId, width),
    [call],
  )

  if (connection.status === 'error') {
    return (
      <div className="center-note">
        <div className="card">
          <h2>Could not join{roomName && !isStartedRoom(roomName) ? ` ${roomName}` : ''}</h2>
          <p className="error">{connection.error}</p>
          <button onClick={() => onExit(connection.room)}>Back</button>
        </div>
      </div>
    )
  }

  const leave = () => {
    call?.leave()
    onExit(connection.room)
  }
  const cameraOn = media.localFeeds.length > 0
  const toggleCamera = () => {
    if (cameraOn) for (const feed of media.localFeeds) call?.disableCamera(feed.deviceId)
    // '' asks for any camera: the list is empty until the first permission.
    else call?.enableCamera(media.cameras[0]?.deviceId ?? '')
  }
  const people = connection.peers.length

  return (
    <div className="call-layout">
      <header className="topbar">
        {/* A room the host named is worth showing; a started room's name is
            128 random bits and says nothing. */}
        <strong className="room-name">{roomName && !isStartedRoom(roomName) ? roomName : 'Room'}</strong>
        <span className="hint">
          {people} {people === 1 ? 'person' : 'people'}
        </span>
        {shareLink && (
          // Always in reach: the room's link is how anyone else gets in.
          <button className="share-link" onClick={share} title={shareLink}>
            <Icon name="link" />
            {shared === 'copied' ? 'Link copied' : shared === 'failed' ? 'Could not copy' : 'Share link'}
          </button>
        )}
        {connection.status !== 'joined' && (
          <span className="status-chip" role="status">
            {connection.status === 'connecting' ? 'Connecting…' : 'Reconnecting…'}
          </span>
        )}
        {media.status === 'error' && (
          <span className="status-chip error" role="status">
            {media.mediaError === 'insecure-origin' ? 'Camera and mic need https' : 'Microphone unavailable'}
          </span>
        )}
      </header>
      <main className="stage-area">
        <Stage
          selfId={connection.selfId}
          peers={connection.peers}
          devices={connection.devices}
          media={media}
          reportViewSize={reportViewSize}
        />
      </main>
      <footer className="controls">
        <Control
          icon={media.muted ? 'micOff' : 'mic'}
          label={media.muted ? 'Unmute' : 'Mute'}
          off={media.muted}
          disabled={media.status !== 'on'}
          onClick={() => call?.toggleMute()}
        />
        <Control
          icon={cameraOn ? 'camera' : 'cameraOff'}
          label={cameraOn ? 'Stop video' : 'Start video'}
          off={!cameraOn}
          disabled={media.status !== 'on'}
          onClick={toggleCamera}
        />
        <Control icon="phone" label="Add camera" onClick={() => call?.requestDevicePairing()} disabled={!call} />
        <Control icon="settings" label="Settings" onClick={() => setSettingsOpen(true)} disabled={!call} />
        <Control icon="leave" label="Leave" danger onClick={leave} />
      </footer>
      {call && <PairingDialog call={call} pairing={connection.deviceToken} />}

      {settingsOpen && call && <SettingsPanel call={call} snapshot={snapshot} onClose={closeSettings} />}
    </div>
  )
}
