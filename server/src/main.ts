#!/usr/bin/env node
import { configFromEnv, createApp } from './app.js'

/** `screen-sharing-server`: the standalone server, configured from the
 *  environment (see the README for every variable). */
const config = configFromEnv()
if (config.devTokens) {
  console.warn('DEV_INSECURE_TOKENS=1: /dev-token mints a token for anyone. Never use this in production.')
}
const app = createApp(config)
const port = config.port ?? 8080
const host = config.host ?? '0.0.0.0'
app.http.listen(port, host, () => {
  console.log(`screen-sharing server on http://${host}:${port} (signaling at /ws)`)
})

let stopping = false
const stop = () => {
  if (stopping) return
  stopping = true
  void app.close().then(() => process.exit(0))
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
