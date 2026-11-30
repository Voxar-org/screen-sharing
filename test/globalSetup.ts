import { randomBytes } from 'node:crypto'
import { createApp } from '../server/src/app.js'

/** The real signaling server for the browser project, on the port the config
 *  chose and proxies to. Dev tokens are on: the tests mint their own. */
export default async function setup() {
  const port = Number(process.env.SS_TEST_SERVER_PORT)
  if (!Number.isInteger(port) || port <= 0) throw new Error('SS_TEST_SERVER_PORT was not set by the config')
  const app = createApp({
    tokenSecret: randomBytes(32).toString('hex'),
    devTokens: true,
  })
  await new Promise<void>((resolve) => app.http.listen(port, '127.0.0.1', resolve))
  return () => app.close()
}
