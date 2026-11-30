import { useEffect, useMemo, useState } from 'react'
import { CallPage } from './CallPage.js'
import { NamePage, StartPage, TokenPage } from './JoinPage.js'
import { isStartedRoom, joinRoom, keepToken, roomOf, takeLinkToken, takeShareCode, tokenSource } from './tokenSource.js'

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

/** Development sign-in through the server's /dev-token, only when asked for
 *  by name: a dev server is not a dev token endpoint. */
const devTokens = import.meta.env.VITE_DEV_TOKENS === '1'

/** The room picked for a token that leaves it open, kept for reloads. */
const PICKED_KEY = 'screen-sharing:room'

type Phase =
  | { at: 'token' }
  | { at: 'refused'; error: string }
  | { at: 'pick' }
  | { at: 'name'; share: string; error: string | null }
  | { at: 'call'; room: string | undefined; attempt: number }
  | { at: 'left'; room: string | undefined; name: string | null }

/**
 * The call, from the token alone. The first token is read for the room it
 * names: a pinned token goes straight in, an open one asks which room. The
 * address never names a room.
 */
export function Home() {
  const [linkToken, setLinkToken] = useState(() =>
    takeLinkToken(location, (url) => history.replaceState(null, '', url), sessionStorage),
  )
  /** Opened a room's share link: asked for a name before anything else. */
  const [shareCode] = useState(() => takeShareCode(location, (url) => history.replaceState(null, '', url)))
  const tokenUrl = import.meta.env.VITE_TOKEN_URL
  /** Nothing to get a token from: ask for one. */
  const needsToken = !tokenUrl && !linkToken && !devTokens
  const dev = !tokenUrl && !linkToken && devTokens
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
  const [phase, setPhase] = useState<Phase>(shareCode ? { at: 'name', share: shareCode, error: null } : { at: 'token' })
  const enterWith = (token: string) => {
    keepToken(sessionStorage, token)
    setLinkToken(token)
    setPhase({ at: 'token' })
  }
  const [open, setOpen] = useState(false)
  /** Forget the token this tab holds and ask for another; only for a pasted
   *  or linked one — an endpoint's is the host's to change. */
  const otherToken = tokenUrl
    ? null
    : () => {
        sessionStorage.removeItem('screen-sharing:token')
        sessionStorage.removeItem(PICKED_KEY)
        setLinkToken(null)
        setPhase({ at: 'token' })
      }

  useEffect(() => {
    if (phase.at !== 'token' || needsToken) return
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
  }, [phase.at, token, needsToken])

  if (phase.at === 'name') {
    return (
      <NamePage
        error={phase.error}
        onName={(name) =>
          joinRoom((url, init) => fetch(url, init), phase.share, name).then(enterWith, (error: unknown) =>
            setPhase({ ...phase, error: error instanceof Error ? error.message : String(error) }),
          )
        }
      />
    )
  }

  if (needsToken) {
    return <TokenPage onToken={enterWith} onShare={(share) => setPhase({ at: 'name', share, error: null })} />
  }

  switch (phase.at) {
    case 'token':
      return null
    case 'refused':
      return (
        <div className="center-note">
          <div className="card">
            <h2>Cannot join</h2>
            <p className="error">{phase.error}</p>
            {otherToken && <button onClick={otherToken}>Use a different link</button>}
          </div>
        </div>
      )
    case 'pick':
      return (
        <StartPage
          dev={dev}
          onOtherToken={otherToken}
          onStart={(room, name) => {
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
        // Keyed: another room is another call, not this one reconfigured.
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
            <h2>{phase.name && !isStartedRoom(phase.name) ? `Left ${phase.name}` : 'You left the room'}</h2>
            <button
              onClick={() => {
                // Back as ourselves: the token kept for this tab, which after a
                // share link is our own.
                setLinkToken(takeLinkToken(location, () => {}, sessionStorage))
                setPhase({ at: 'token' })
              }}
            >
              Rejoin
            </button>
            {open && (
              <button
                className="ghost"
                onClick={() => {
                  sessionStorage.removeItem(PICKED_KEY)
                  setPhase({ at: 'pick' })
                }}
              >
                Create a room
              </button>
            )}
          </div>
        </div>
      )
  }
}
