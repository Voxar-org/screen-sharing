/**
 * The client library: connect, and put the video in your page.
 *
 *   const call = new Call({ url, token })
 *   call.subscribe(() => draw(call.getSnapshot()))   // .videos: a <video> per camera
 *   call.start()
 *
 * Voices play by themselves. A phone or tablet paired as an extra camera runs
 * `DeviceSession`. Everything else here is types, and the helpers an app uses
 * to say when someone's video is coming through badly.
 */
export { Call, type CallOptions, type CallSnapshot } from './call.js'
export { nameOf, type CallVideo } from './videoElements.js'
export { type SignalingSnapshot } from './signalingClient.js'
export { IDLE_MEDIA, type LocalFeed, type MediaSnapshot } from './mediaSession.js'
export { type RemoteFeed } from './videoFeeds.js'
export { clampFraming, FULL_FRAME, MAX_FRAMING_SCALE, type Framing } from './framing.js'
export { type ConnectionStatus } from './mediaLifecycle.js'
export { type LatencyStats } from './latency.js'
export type { KeyValueStorage } from './storage.js'
export {
  classifyVideo,
  isPoorVideo,
  POOR_SUSTAIN_MS,
  sustainedPoor,
  type VideoFault,
  type VideoHealth,
  type VideoVerdict,
} from './videoHealth.js'
export { DeviceSession, type DeviceSessionOptions, type DeviceSnapshot } from './deviceSession.js'
export { type LinkState } from './deviceLink.js'
export {
  DEFAULT_DEVICE_SETTINGS,
  RESOLUTIONS,
  type CameraOption,
  type DeviceCaps,
  type DeviceSettings,
  type DeviceStatus,
  type ResolutionKey,
  type ZoomRange,
} from './deviceControl.js'
