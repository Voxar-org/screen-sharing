import { useCallback, useMemo, useState } from 'react'
import { useCall } from '@screen-sharing/lib/react'
import { colorFor, displayName } from './feedViews.js'
import { SettingsPanel } from './SettingsPanel.js'
import { TileSettings } from './tileSettings.js'
import { signalUrl } from './tokenSource.js'
import { VideoTiles } from './VideoTiles.js'

/**
 * One call. `room` only when the token leaves the room open and the person
 * picked one; a token that names its room needs nothing more. Either way the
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

  const tileSettings = useMemo(() => new TileSettings(localStorage), [])
  const [plateOpacity, setPlateOpacity] = useState(() => tileSettings.plateOpacity)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const closeSettings = useCallback(() => setSettingsOpen(false), [])
  const reportViewSize = useCallback(
    (peerId: string, feedId: string, width: number) => call?.reportViewSize(peerId, feedId, width),
    [call],
  )

  if (connection.status === 'error') {
    return (
      <div className="center-note">
        <div className="card">
          <h2>Could not join{roomName ? ` ${roomName}` : ''}</h2>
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

  return (
    <div className="call-layout">
      <header className="topbar">
        <strong className="room-name">{roomName}</strong>
        <ul className="members" aria-label="In this room">
          {connection.peers.map((peer) => (
            <li key={peer.id} className={media.speaking.has(peer.id) ? 'speaking' : ''}>
              <span className="dot" style={{ background: colorFor(peer.id) }} />
              {displayName(peer)}
              {peer.id === connection.selfId && <span className="hint"> (you)</span>}
            </li>
          ))}
        </ul>
        <div className="topbar-right">
          {media.status === 'error' && (
            <span className="error" title="Open settings for details">
              {media.mediaError === 'insecure-origin' ? 'insecure origin' : 'mic unavailable'}
            </span>
          )}
          <button
            className={`mute-toggle ${media.muted ? 'muted' : ''}`}
            disabled={media.status !== 'on'}
            onClick={call?.toggleMute}
            title={media.muted ? 'Unmute your microphone' : 'Mute your microphone'}
          >
            {media.muted ? 'Unmute' : 'Mute'}
          </button>
          <button className="ghost" onClick={() => setSettingsOpen(true)}>
            Settings
          </button>
          <button className="ghost" onClick={leave}>
            Leave
          </button>
        </div>
      </header>
      {connection.status !== 'joined' && (
        <div className="reconnect-banner" role="status">
          {connection.status === 'connecting' ? 'Connecting…' : 'Connection lost — reconnecting…'}
        </div>
      )}
      <main className="stage">
        {media.localFeeds.length === 0 && media.remoteFeeds.length === 0 && (
          <p className="hint stage-hint">No cameras on yet. Turn yours on in Settings → Video.</p>
        )}
        <VideoTiles
          layoutKey={roomName}
          selfId={connection.selfId}
          peers={connection.peers}
          devices={connection.devices}
          media={media}
          reportViewSize={reportViewSize}
          plateOpacity={plateOpacity}
        />
      </main>
      {settingsOpen && call && (
        <SettingsPanel
          call={call}
          snapshot={snapshot}
          plateOpacity={plateOpacity}
          onPlateOpacity={(value) => {
            tileSettings.plateOpacity = value
            setPlateOpacity(value)
          }}
          onClose={closeSettings}
        />
      )}
    </div>
  )
}
