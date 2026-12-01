import type { ZoomRange } from './deviceControl.js'

/** Camera zoom is a standard capability/constraint Chromium and iOS 17
    Safari expose, but TS's lib.dom doesn't model it yet. */
interface ZoomCapabilities {
  zoom?: { min: number; max: number; step?: number }
}
type ZoomConstraintSet = MediaTrackConstraintSet & { zoom?: number }

/** How far this camera can zoom, or null where it cannot (or the browser does
 *  not say). */
export function readZoomRange(track: MediaStreamTrack): ZoomRange | null {
  // getCapabilities is still missing in some browsers (older Firefox).
  if (typeof track.getCapabilities !== 'function') return null
  const zoom = (track.getCapabilities() as MediaTrackCapabilities & ZoomCapabilities).zoom
  if (!zoom || typeof zoom.min !== 'number' || typeof zoom.max !== 'number') return null
  if (zoom.max <= zoom.min) return null
  return { min: zoom.min, max: zoom.max, step: zoom.step ?? 0.1 }
}

/** The zoom the camera is at now, within its range. */
export function readZoom(track: MediaStreamTrack, range: ZoomRange): number {
  const now = (track.getSettings() as MediaTrackSettings & { zoom?: number }).zoom
  return clampZoom(range, typeof now === 'number' ? now : range.min)
}

export function clampZoom(range: ZoomRange, zoom: number): number {
  return Math.min(range.max, Math.max(range.min, zoom))
}

/** Zoom the camera itself: what is sent changes, for everyone. */
export async function applyZoom(track: MediaStreamTrack, zoom: number): Promise<void> {
  // `zoom` is a real constraint on capable devices; lib.dom just lacks it.
  const constraints: MediaTrackConstraints = { advanced: [{ zoom } as ZoomConstraintSet] }
  await track.applyConstraints(constraints).catch(() => {
    // The camera refused (e.g. capability changed after a switch); what we
    // report still comes from the track's actual state.
  })
}
