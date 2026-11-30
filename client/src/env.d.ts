/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The signaling endpoint, when it is not this origin's /ws. */
  readonly VITE_SIGNAL_URL?: string
  /** The host site's endpoint that mints a join token for the signed-in user. */
  readonly VITE_TOKEN_URL?: string
}
