/** Embedding API: attach signaling to your own HTTP server, mint and verify
 *  join tokens, and persist device pairings. */
export { attachSignaling, type SignalingOptions, type SignalingServer } from './signaling.js'
export { SEAT_GRACE_MS, MAX_PEERS_PER_ROOM } from './signaling.js'
export { createTokenVerifier, mintToken, MIN_SECRET_LENGTH, type VerifyToken } from './tokens.js'
export { DeviceRegistry, type DeviceRecord, type DevicePersistence } from './devices.js'
export { SqliteDeviceStore } from './deviceStore.js'
export { iceServersFor, turnConfigFromEnv, type TurnConfig } from './turn.js'
export { configFromEnv, createApp, type App, type AppConfig } from './app.js'
