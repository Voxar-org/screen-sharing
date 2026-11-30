import { useState } from 'react'
import { createRoom, linkFromInput, newRoomName } from './tokenSource.js'

const NAME_KEY = 'screen-sharing:name'

/** A name input that remembers the last name used on this browser. */
function useName(): [string, (name: string) => void, () => string] {
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) ?? '')
  const commit = () => {
    const trimmed = name.trim()
    localStorage.setItem(NAME_KEY, trimmed)
    return trimmed
  }
  return [name, setName, commit]
}

/**
 * Nothing in this tab yet: create a room — the demo's server makes one of
 * your own, and its share link brings in your friends — or join with a link.
 */
export function TokenPage({
  onToken,
  onShare,
}: {
  onToken: (token: string) => void
  onShare: (share: string) => void
}) {
  const [name, setName, commitName] = useName()
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [text, setText] = useState('')
  const link = linkFromInput(text)
  return (
    <div className="center-note">
      <div className="card">
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            if (!name.trim() || creating) return
            setCreating(true)
            setCreateError(null)
            createRoom((url, init) => fetch(url, init), commitName()).then(
              (created) => onToken(created.token),
              (error: unknown) => {
                setCreating(false)
                setCreateError(error instanceof Error ? error.message : String(error))
              },
            )
          }}
        >
          <h2>Create a room</h2>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" aria-label="Your name" maxLength={64} autoFocus />
          <button type="submit" disabled={!name.trim() || creating}>
            {creating ? 'Creating…' : 'Create a room'}
          </button>
          {createError && <p className="error">{createError}</p>}
        </form>
        <div className="divider">or join one</div>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            if (!link) return
            if ('share' in link) onShare(link.share)
            else onToken(link.token)
          }}
        >
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste the link you were sent" aria-label="Room link" />
          {text.trim() !== '' && !link && <p className="error">That is not a room link.</p>}
          <button type="submit" className="ghost" disabled={!link}>
            Join
          </button>
        </form>
      </div>
    </div>
  )
}

/** Opened a room's share link: say who you are, and you are in. */
export function NamePage({ onName, error }: { onName: (name: string) => void; error: string | null }) {
  const [name, setName, commitName] = useName()
  const [joining, setJoining] = useState(false)
  return (
    <div className="center-note">
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault()
          if (!name.trim() || joining) return
          setJoining(true)
          onName(commitName())
        }}
      >
        <h2>Join the room</h2>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" aria-label="Your name" maxLength={64} autoFocus />
        <button type="submit" disabled={!name.trim() || (joining && !error)}>
          {joining && !error ? 'Joining…' : 'Join'}
        </button>
        {error && <p className="error">{error}</p>}
      </form>
    </div>
  )
}

/**
 * The token leaves the room open: create one. Only the development setup,
 * which mints its own tokens, asks for a name here.
 */
export function StartPage({
  dev,
  onStart,
  onOtherToken,
}: {
  dev: boolean
  onStart: (room: string, devName: string) => void
  onOtherToken: (() => void) | null
}) {
  const [name, setName] = useState(() => localStorage.getItem('screen-sharing:dev-name') ?? '')
  return (
    <div className="center-note">
      <div className="card">
        <h2>Create a room</h2>
        {dev && (
          <label>
            Your name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ann" maxLength={64} />
          </label>
        )}
        <button onClick={() => onStart(newRoomName(), name.trim())}>Create a room</button>
        <p className="hint">Inside, Share link gives you a link for your friends.</p>
        {dev && <p className="hint">Development sign-in: the server must run with DEV_INSECURE_TOKENS=1.</p>}
        {onOtherToken && (
          <button className="link" onClick={onOtherToken}>
            Use a different link
          </button>
        )}
      </div>
    </div>
  )
}
