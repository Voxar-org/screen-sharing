import { render } from 'vitest-browser-react'
import { StrictMode } from 'react'
import { expect, test } from 'vitest'
import { useCall } from '../../src/react.js'

// The React binding: a component that holds a call for as long as it is
// mounted, and re-renders as the call changes. Rendered in StrictMode, whose
// double mount is exactly the start-stop-start a binding must survive.

const memory = new Map<string, string>()
const storage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
}

function Status({ room, sub }: { room: string; sub: string }) {
  const { snapshot } = useCall({
    url: `ws://${location.host}/ws`,
    room,
    token: async () => ((await (await fetch(`/dev-token?sub=${sub}`)).json()) as { token: string }).token,
    storage,
  })
  return (
    <p>
      {snapshot.connection.status}:{snapshot.connection.peers.map((p) => p.id).join(',')}
    </p>
  )
}

test('a mounted component joins, follows the room, and survives the StrictMode double mount', async () => {
  const room = `react-${Math.random().toString(36).slice(2, 10)}`
  const ann = await render(
    <StrictMode>
      <Status room={room} sub="ann" />
    </StrictMode>,
  )
  await expect.poll(() => ann.container.textContent, { timeout: 10_000 }).toBe('joined:ann')
  const bob = await render(<Status room={room} sub="bob" />)
  await expect.poll(() => ann.container.textContent, { timeout: 10_000 }).toBe('joined:ann,bob')
  await expect.poll(() => bob.container.textContent, { timeout: 10_000 }).toBe('joined:ann,bob')
  // StrictMode mounted Ann twice; the room still has exactly one of her.
  await bob.unmount()
  await ann.unmount()
}, 30_000)
