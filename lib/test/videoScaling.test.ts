import { describe, expect, test } from 'vitest'
import { applyViewToSender, chooseEncoding } from '../src/videoScaling.js'

describe('chooseEncoding', () => {
  test('full-size view gets no downscale and generous bitrate', () => {
    expect(chooseEncoding(1280, 1280)).toEqual({
      scaleResolutionDownBy: 1,
      maxBitrate: 2_500_000,
    })
  })

  test('half-size view halves resolution and steps bitrate down', () => {
    expect(chooseEncoding(1280, 640)).toEqual({
      scaleResolutionDownBy: 2,
      maxBitrate: 1_200_000,
    })
  })

  test('small view scales far down to a bitrate floor', () => {
    const { scaleResolutionDownBy, maxBitrate } = chooseEncoding(1280, 160)
    expect(scaleResolutionDownBy).toBe(8)
    expect(maxBitrate).toBe(350_000)
  })

  test('never upscales when the view is larger than the capture', () => {
    expect(chooseEncoding(640, 1280).scaleResolutionDownBy).toBe(1)
  })

  test('degenerate sizes fall back to unscaled', () => {
    expect(chooseEncoding(1280, 0).scaleResolutionDownBy).toBe(1)
    expect(chooseEncoding(0, 640).scaleResolutionDownBy).toBe(1)
  })
})

describe('applyViewToSender', () => {
  test('retunes the first encoding in place, and says it took', async () => {
    const parameters = { encodings: [{ maxBitrate: 1 }] }
    const applied: unknown[] = []
    const took = await applyViewToSender(
      {
        getParameters: () => parameters,
        setParameters: async (p) => {
          applied.push(p)
        },
      },
      1280,
      640,
    )
    expect(parameters.encodings[0]).toEqual({ scaleResolutionDownBy: 2, maxBitrate: 1_200_000 })
    expect(applied).toEqual([parameters])
    expect(took).toBe(true)
  })

  // Both of these used to be silent: the caller could not tell a retune that
  // landed from one that vanished, and nothing re-sent it (dndtable#164).
  test('says it did not take when there are no encodings yet', async () => {
    const took = await applyViewToSender(
      {
        getParameters: () => ({}),
        setParameters: async () => {
          throw new Error('must not be called')
        },
      },
      1280,
      640,
    )
    expect(took).toBe(false)
  })

  test('says it did not take when the platform rejects setParameters', async () => {
    // Measured in the Chromium the e2e suite drives: setParameters throws
    // InvalidStateError once its parameters are stale — "getParameters() needs
    // to be called before setParameters()".
    const took = await applyViewToSender(
      {
        getParameters: () => ({ encodings: [{}] }),
        setParameters: () =>
          Promise.reject(
            new Error("Failed to execute 'setParameters': getParameters() needs to be called first"),
          ),
      },
      1280,
      640,
    )
    expect(took).toBe(false)
  })
})
