import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Call, type CallOptions, type CallSnapshot } from './call.js'
import { IDLE_MEDIA } from './mediaSession.js'

/**
 * React binding, kept thin on purpose: every decision lives in `Call`, which is
 * framework-free. A component holds a call for as long as it is mounted.
 */

const IDLE: CallSnapshot = {
  connection: {
    status: 'connecting',
    error: null,
    errorCode: null,
    selfId: null,
    room: null,
    peers: [],
    devices: [],
    iceServers: [],
    initialPeers: [],
    deviceToken: null,
  },
  media: IDLE_MEDIA,
  deviceStatus: new Map(),
}
const noSubscribe = () => () => {}
const idle = () => IDLE

/** Subscribe to a call someone else owns. */
export function useCallSnapshot(call: Call | null): CallSnapshot {
  return useSyncExternalStore(call?.subscribe ?? noSubscribe, call?.getSnapshot ?? idle)
}

/**
 * Join a room for as long as the component is mounted; `null` options mean
 * "not yet" (no token source, no room chosen).
 *
 * The call is rebuilt only when the server URL, the room or the storage prefix
 * change. Everything else — the token function above all, which is usually a
 * fresh closure every render — is read when the call is built, not watched:
 * watching it would leave and rejoin the room on every render.
 */
export function useCall(options: CallOptions | null): { call: Call | null; snapshot: CallSnapshot } {
  const [call, setCall] = useState<Call | null>(null)
  const latest = useRef(options)
  latest.current = options
  const key = options === null ? null : JSON.stringify([options.url, options.room ?? null, options.storagePrefix ?? null])

  useEffect(() => {
    const current = latest.current
    if (key === null || current === null) return
    const next = new Call(current)
    next.start()
    setCall(next)
    return () => {
      next.stop()
      setCall(null)
    }
  }, [key])

  return { call, snapshot: useCallSnapshot(call) }
}
