import { useState } from 'react'
import { isRoomId } from '@screen-sharing/protocol'

/**
 * Pick a room — shown only when the token leaves the room open. A token that
 * names one goes straight into it. Who you are is the token's business; only
 * the development setup, which mints its own, asks for a name here.
 */
export function JoinPage({ dev, onJoin }: { dev: boolean; onJoin: (room: string, devName: string) => void }) {
  const [room, setRoom] = useState('')
  const [name, setName] = useState(() => localStorage.getItem('screen-sharing:dev-name') ?? '')
  const valid = isRoomId(room)

  return (
    <div className="center-note">
      <form
        className="card join-card"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) onJoin(room, name.trim())
        }}
      >
        <h2>Join a room</h2>
        <p className="hint">Your token lets you choose the room.</p>
        <label>
          Room
          <input value={room} onChange={(e) => setRoom(e.target.value)} placeholder="team-standup" autoFocus />
        </label>
        {room !== '' && !valid && (
          <p className="error">Letters, digits, dot, dash and underscore; up to 64.</p>
        )}
        {dev && (
          <label>
            Your name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ann" maxLength={64} />
          </label>
        )}
        <button type="submit" disabled={!valid}>
          Join
        </button>
        {dev && <p className="hint">Development sign-in: the server must run with DEV_INSECURE_TOKENS=1.</p>}
      </form>
    </div>
  )
}
