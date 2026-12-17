import type { ChannelId, TrackPreviewState } from '../domain/types'
import type { ChannelAudibility } from './jsnesApu'

export const CHANNEL_ORDER: readonly ChannelId[] = ['pulse1', 'pulse2', 'triangle', 'noise']

type MuteSoloState = Pick<TrackPreviewState, 'muted' | 'solo'>

export function resolveChannelAudibility(
  tracks: Readonly<Record<ChannelId, MuteSoloState>>,
): ChannelAudibility {
  const soloActive = CHANNEL_ORDER.some((channel) => tracks[channel].solo)
  const audible = (channel: ChannelId) =>
    !tracks[channel].muted && (!soloActive || tracks[channel].solo)

  return {
    pulse1: audible('pulse1'),
    pulse2: audible('pulse2'),
    triangle: audible('triangle'),
    noise: audible('noise'),
  }
}
