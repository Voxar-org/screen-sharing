import { useEffect, useState } from 'react'
import { DevicePage } from './DevicePage.js'
import { Home } from './Home.js'
import { route } from './navigation.js'
import { signalUrl } from './tokenSource.js'

export function App() {
  const [path, setPath] = useState(location.pathname)
  useEffect(() => {
    const onPop = () => setPath(location.pathname)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const current = route(path)
  switch (current.page) {
    case 'call':
      return <Home />
    case 'device':
      return (
        <DevicePage
          url={signalUrl(location, import.meta.env.VITE_SIGNAL_URL)}
          token={current.token}
          deviceId={current.deviceId}
        />
      )
    case 'missing':
      return (
        <div className="center-note">
          <div className="card">
            <h2>Nothing here</h2>
            <p>Open the link you were given to join a room.</p>
          </div>
        </div>
      )
  }
}
