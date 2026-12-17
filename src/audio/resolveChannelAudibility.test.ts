import { describe, expect, it } from 'vitest'
import type { ChannelId, TrackPreviewState } from '../domain/types'
import { CHANNEL_ORDER, resolveChannelAudibility } from './resolveChannelAudibility'

const tracks: Readonly<Record<ChannelId, TrackPreviewState>> = {
  pulse1: { muted: false, solo: false, volume: 1 },
  pulse2: { muted: false, solo: false, volume: 1 },
  triangle: { muted: false, solo: false, volume: 1 },
  noise: { muted: false, solo: false, volume: 1 },
}

describe('channel audibility', () => {
  it('keeps every channel audible when no Mute or Solo is active', () => {
    expect(resolveChannelAudibility(tracks)).toEqual({
      pulse1: true,
      pulse2: true,
      triangle: true,
      noise: true,
    })
  })

  it.each(CHANNEL_ORDER)('applies explicit Mute to %s', (channel) => {
    expect(resolveChannelAudibility({
      ...tracks,
      [channel]: { ...tracks[channel], muted: true },
    })[channel]).toBe(false)
  })

  it('limits playback to all soloed channels while keeping Mute dominant', () => {
    expect(resolveChannelAudibility({
      ...tracks,
      pulse1: { ...tracks.pulse1, solo: true, muted: true },
      triangle: { ...tracks.triangle, solo: true },
    })).toEqual({
      pulse1: false,
      pulse2: false,
      triangle: true,
      noise: false,
    })
  })
})
