import { useEffect, useMemo, useState } from 'react'
import { CallPage } from './CallPage.js'
import { JoinPage } from './JoinPage.js'
import { roomOf, takeLinkToken, tokenSource } from './tokenSource.js'

/** A per-tab development identity: two tabs are two people, and a reload is the
 *  same person coming back (so the room holds their place). */
function devSub(): string {
  let sub = sessionStorage.getItem('screen-sharing:dev-sub')
  if (!sub) {
    sub = `dev-${crypto.randomUUID().slice(0, 8)}`
    sessionStorage.setItem('screen-sharing:dev-sub', sub)
  }
  return sub
}

/** The room picked for a token that leaves it open, kept for reloads. */
const PICKED_KEY = 'screen-sharing:room'

type Phase =
  | { at: 'token' }
  | { at: 'refused'; error: string }
  | { at: 'pick' }
  | { at: 'call'; room: string | undefined; attempt: number }
  | { at: 'left'; room: string | undefined; name: string | null }

/**
 * The call, from the token alone. The first token is read for the room it
 * names: a pinned token goes straight in, an open one asks which room. The
 * address never names a room.
 */
export function Home() {
  const linkToken = useMemo(() => takeLinkToken(location, (url) => history.replaceState(null, '', url), sessionStorage), [])
  const tokenUrl = import.meta.env.VITE_TOKEN_URL
  const dev = !tokenUrl && !linkToken && import.meta.env.DEV
  const [devName, setDevName] = useState(() => localStorage.getItem('screen-sharing:dev-name') ?? '')
  const token = useMemo(
    () =>
      tokenSource({
        tokenUrl,
        linkToken,
        dev: dev ? { sub: devSub(), name: devName || devSub() } : null,
        fetch: (url, init) => fetch(url, init),
      }),
    [tokenUrl, linkToken, dev, devName],
  )
  const [phase, setPhase] = useState<Phase>({ at: 'token' })
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (phase.at !== 'token') return
    let live = true
    token().then(
      (first) => {
        if (!live) return
        const named = roomOf(first)
        setOpen(named === null)
        if (named !== null) return setPhase({ at: 'call', room: undefined, attempt: 0 })
        const picked = sessionStorage.getItem(PICKED_KEY)
        setPhase(picked ? { at: 'call', room: picked, attempt: 0 } : { at: 'pick' })
      },
      (error: unknown) => live && setPhase({ at: 'refused', error: error instanceof Error ? error.message : String(error) }),
    )
    return () => {
      live = false
    }
  }, [phase.at, token])

  switch (phase.at) {
    case 'token':
      return null
    case 'refused':
      return (
        <div className="center-note">
          <div className="card">
            <h2>Cannot join</h2>
            <p className="error">{phase.error}</p>
          </div>
        </div>
      )
    case 'pick':
      return (
        <JoinPage
          dev={dev}
          onJoin={(room, name) => {
            sessionStorage.setItem(PICKED_KEY, room)
            if (dev) {
              localStorage.setItem('screen-sharing:dev-name', name)
              setDevName(name)
            }
            setPhase({ at: 'call', room, attempt: 0 })
          }}
        />
      )
    case 'call':
      return (
        // Keyed: a rejoin or another room is another call, not this one reconfigured.
        <CallPage
          key={`${phase.room ?? ''}/${phase.attempt}`}
          room={phase.room}
          token={token}
          onExit={(name) => setPhase({ at: 'left', room: phase.room, name })}
        />
      )
    case 'left':
      return (
        <div className="center-note">
          <div className="card">
            <h2>{phase.name ? `Left ${phase.name}` : 'Not in a call'}</h2>
            <button onClick={() => setPhase({ at: 'call', room: phase.room, attempt: Date.now() })}>Rejoin</button>
            {open && (
              <button
                onClick={() => {
                  sessionStorage.removeItem(PICKED_KEY)
                  setPhase({ at: 'pick' })
                }}
              >
                Another room
              </button>
            )}
          </div>
        </div>
      )
  }
}
