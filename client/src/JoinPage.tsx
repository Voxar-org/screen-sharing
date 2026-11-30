import { useState } from 'react'
import { isRoomId } from '@screen-sharing/protocol'
import { newRoomName, tokenFromInput } from './tokenSource.js'

/** No token in this tab yet: everything starts from one. */
export function TokenPage({ onToken }: { onToken: (token: string) => void }) {
  const [text, setText] = useState('')
  const token = tokenFromInput(text)
  return (
    <div className="center-note">
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault()
          if (token) onToken(token)
        }}
      >
        <h2>Start or join a call</h2>
        <p className="hint">Paste the token or link you were given.</p>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="eyJhbGciOi… or https://…#token=…" autoFocus />
        {text.trim() !== '' && !token && <p className="error">That is not a token or a link with one.</p>}
        <button type="submit" disabled={!token}>
          Continue
        </button>
      </form>
    </div>
  )
}

/**
 * The token leaves the room open: start a new one, or join one by name. Only
 * the development setup, which mints its own tokens, asks for a name here.
 */
export function JoinPage({
  dev,
  onJoin,
  onOtherToken,
}: {
  dev: boolean
  onJoin: (room: string, devName: string) => void
  onOtherToken: (() => void) | null
}) {
  const [room, setRoom] = useState('')
  const [name, setName] = useState(() => localStorage.getItem('screen-sharing:dev-name') ?? '')
  const valid = isRoomId(room)

  return (
    <div className="center-note">
      <div className="card">
        <h2>Start or join a call</h2>
        {dev && (
          <label>
            Your name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ann" maxLength={64} />
          </label>
        )}
        <button onClick={() => onJoin(newRoomName(), name.trim())}>Start a new room</button>
        <div className="divider">or join one</div>
        <form
          className="join-row"
          onSubmit={(e) => {
            e.preventDefault()
            if (valid) onJoin(room, name.trim())
          }}
        >
          <input value={room} onChange={(e) => setRoom(e.target.value)} placeholder="Room name" aria-label="Room name" />
          <button type="submit" className="ghost" disabled={!valid}>
            Join
          </button>
        </form>
        {room !== '' && !valid && <p className="error">Letters, digits, dot, dash and underscore; up to 64.</p>}
        {dev && <p className="hint">Development sign-in: the server must run with DEV_INSECURE_TOKENS=1.</p>}
        {onOtherToken && (
          <button className="link" onClick={onOtherToken}>
            Use a different token
          </button>
        )}
      </div>
    </div>
  )
}
