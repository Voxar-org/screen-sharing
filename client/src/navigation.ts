/** Client-side navigation without a router: push the path and tell the app. */
export function navigate(path: string): void {
  history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export type Route =
  | { page: 'call' }
  | { page: 'device'; token: string | null; deviceId: string | null }
  | { page: 'missing' }

/** Which page a path is. A call has no path of its own: the room is the
 *  token's to name, never the address's. */
export function route(pathname: string): Route {
  const parts = pathname.split('/').filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part)
    } catch {
      return ''
    }
  })
  if (parts.length === 0) return { page: 'call' }
  // `/device/d` is the start of the device-id route, never a pairing code.
  if (parts[0] === 'device' && parts.length === 2 && parts[1] && parts[1] !== 'd') {
    return { page: 'device', token: parts[1], deviceId: null }
  }
  if (parts[0] === 'device' && parts[1] === 'd' && parts.length === 3 && parts[2]) {
    return { page: 'device', token: null, deviceId: parts[2] }
  }
  return { page: 'missing' }
}
