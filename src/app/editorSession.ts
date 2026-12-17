import { automaticChannelAssignments } from '../domain/validation'
import { isValidTempo } from '../domain/musicalTiming'
import type {
  ChannelId,
  ImportedPart,
  NESChannelConfiguration,
  NormalizedScore,
  TrackPreviewState,
} from '../domain/types'

export interface EditorSession {
  score: NormalizedScore
  tempo: number
  channels: NESChannelConfiguration
  previewTracks: Readonly<Record<ChannelId, TrackPreviewState>>
  playheadTick: number
}

export type EditorSessionAction =
  | { type: 'assign-part'; channel: ChannelId; partId: string | null }
  | { type: 'set-pulse-duty'; channel: 'pulse1' | 'pulse2'; duty: 12.5 | 25 | 50 | 75 }
  | { type: 'set-pulse-volume'; channel: 'pulse1' | 'pulse2'; volume: number }
  | { type: 'set-noise-volume'; volume: number }
  | { type: 'set-noise-burst'; burstFrames: 3 | 6 | 9 | 12 | 15 }
  | { type: 'set-noise-envelope'; envelope: 'constant' | 'hardwareDecay' }
  | { type: 'toggle-mute'; channel: ChannelId }
  | { type: 'toggle-solo'; channel: ChannelId }
  | { type: 'set-tempo'; tempo: number }
  | { type: 'set-playhead'; tick: number }

const CHANNELS: readonly ChannelId[] = ['pulse1', 'pulse2', 'triangle', 'noise']

function defaultPreviewTracks(): Readonly<Record<ChannelId, TrackPreviewState>> {
  return {
    pulse1: { muted: false, solo: false, volume: 1 },
    pulse2: { muted: false, solo: false, volume: 1 },
    triangle: { muted: false, solo: false, volume: 1 },
    noise: { muted: false, solo: false, volume: 1 },
  }
}

export function createInitialEditorSession(score: NormalizedScore): EditorSession {
  const assignments = automaticChannelAssignments(score.parts)
  const assigned = new Map(assignments.map(({ channelId, partId }) => [channelId, partId]))
  return {
    score,
    tempo: score.timing.bpm,
    channels: {
      pulse1: { duty: 50, volume: 12, assignedPartId: assigned.get('pulse1') ?? null },
      pulse2: { duty: 50, volume: 12, assignedPartId: assigned.get('pulse2') ?? null },
      triangle: { assignedPartId: assigned.get('triangle') ?? null },
      noise: {
        volume: 10,
        burstFrames: 6,
        envelope: 'hardwareDecay',
        assignedPartId: assigned.get('noise') ?? null,
      },
    },
    previewTracks: defaultPreviewTracks(),
    playheadTick: 0,
  }
}

function setChannelAssignment(
  channels: NESChannelConfiguration,
  channel: ChannelId,
  partId: string | null,
): NESChannelConfiguration {
  if (partId !== null && CHANNELS.some(
    (other) => other !== channel && channels[other].assignedPartId === partId,
  )) return channels
  return {
    ...channels,
    [channel]: { ...channels[channel], assignedPartId: partId },
  }
}

export function editorSessionReducer(
  state: EditorSession,
  action: EditorSessionAction,
): EditorSession {
  switch (action.type) {
    case 'assign-part':
      return {
        ...state,
        channels: setChannelAssignment(state.channels, action.channel, action.partId),
      }
    case 'set-pulse-duty':
      return {
        ...state,
        channels: {
          ...state.channels,
          [action.channel]: { ...state.channels[action.channel], duty: action.duty },
        },
      }
    case 'set-pulse-volume':
      return {
        ...state,
        channels: {
          ...state.channels,
          [action.channel]: {
            ...state.channels[action.channel],
            volume: Math.max(1, Math.min(15, Math.round(action.volume))),
          },
        },
      }
    case 'set-noise-volume':
      return {
        ...state,
        channels: {
          ...state.channels,
          noise: { ...state.channels.noise, volume: Math.max(1, Math.min(15, Math.round(action.volume))) },
        },
      }
    case 'set-noise-burst':
      return {
        ...state,
        channels: {
          ...state.channels,
          noise: { ...state.channels.noise, burstFrames: action.burstFrames },
        },
      }
    case 'set-noise-envelope':
      return {
        ...state,
        channels: {
          ...state.channels,
          noise: { ...state.channels.noise, envelope: action.envelope },
        },
      }
    case 'toggle-mute':
      return {
        ...state,
        previewTracks: {
          ...state.previewTracks,
          [action.channel]: {
            ...state.previewTracks[action.channel],
            muted: !state.previewTracks[action.channel].muted,
          },
        },
      }
    case 'toggle-solo':
      return {
        ...state,
        previewTracks: {
          ...state.previewTracks,
          [action.channel]: {
            ...state.previewTracks[action.channel],
            solo: !state.previewTracks[action.channel].solo,
          },
        },
      }
    case 'set-tempo':
      return isValidTempo(action.tempo) ? { ...state, tempo: action.tempo } : state
    case 'set-playhead':
      return {
        ...state,
        playheadTick: Math.max(
          0,
          Math.min(state.score.timing.durationTicks, Math.round(action.tick)),
        ),
      }
  }
}

export function partForChannel(
  parts: readonly ImportedPart[],
  channel: ChannelId,
  channels: NESChannelConfiguration,
): ImportedPart | undefined {
  const id = channels[channel].assignedPartId
  return parts.find((part) => part.id === id)
}

export function isPartCompatibleWithChannel(
  part: ImportedPart,
  channel: ChannelId,
): boolean {
  if (channel === 'noise') {
    return part.percussion &&
      part.notes.every((note) => note.midiPitch >= 48 && note.midiPitch <= 63)
  }
  return part.notes.every((note) => note.midiPitch >= 36 && note.midiPitch <= 83)
}

