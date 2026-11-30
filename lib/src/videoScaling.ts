export interface EncodingChoice {
  scaleResolutionDownBy: number
  maxBitrate: number
}

/**
 * Pick sender encoding parameters for one receiver, from the capture width
 * and that receiver's rendered view width. Latency beats resolution here:
 * we downscale to what the receiver can actually show (never upscale) and
 * cap bitrate generously per effective size ("not too hard compression").
 */
export function chooseEncoding(captureWidth: number, viewWidth: number): EncodingChoice {
  const scaleResolutionDownBy =
    captureWidth > 0 && viewWidth > 0 ? Math.max(1, captureWidth / viewWidth) : 1
  const effectiveWidth = captureWidth > 0 ? captureWidth / scaleResolutionDownBy : viewWidth
  let maxBitrate: number
  if (effectiveWidth >= 960) maxBitrate = 2_500_000
  else if (effectiveWidth >= 640) maxBitrate = 1_200_000
  else if (effectiveWidth >= 360) maxBitrate = 700_000
  else maxBitrate = 350_000
  return { scaleResolutionDownBy, maxBitrate }
}

interface EncodingParams {
  scaleResolutionDownBy?: number
  maxBitrate?: number
}

/** The slice of RTCRtpSender needed to retune an encoding. */
export interface SenderLike {
  getParameters(): { encodings?: EncodingParams[] }
  setParameters(parameters: { encodings?: EncodingParams[] }): Promise<void>
}

/** Retune one sender's first encoding to a receiver's rendered width.
    Resolves false when the retune did not take — before negotiation there are
    no encodings to change, and the platform rejects parameters it considers
    stale. Neither is recoverable here, and there is no "next view report" to
    rely on (see `ViewRequests`), so the caller is told and holds the request. */
export async function applyViewToSender(
  sender: SenderLike,
  captureWidth: number,
  viewWidth: number,
): Promise<boolean> {
  const parameters = sender.getParameters()
  if (!parameters.encodings?.length) return false
  Object.assign(parameters.encodings[0], chooseEncoding(captureWidth, viewWidth))
  try {
    await sender.setParameters(parameters)
    return true
  } catch {
    // Measured in Chromium: setParameters throws InvalidStateError once its
    // parameters are stale ("getParameters() needs to be called before
    // setParameters()"). Not an error to surface — a retry to schedule.
    return false
  }
}
