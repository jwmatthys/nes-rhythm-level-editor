import { automaticChannelAssignments } from '../domain/validation'
import { isValidTempo } from '../domain/musicalTiming'
import type {
  ChannelId,
  CompositionMetadata,
  EditorViewState,
  ImportedPart,
  LevelDifficulty,
  NESChannelConfiguration,
  NormalizedScore,
  ProjectileEvent,
  ProjectileTrajectory,
  TrackPreviewState,
} from '../domain/types'
import type { ProjectContainer } from './projectContainer'

interface ProjectSnapshot {
  tempo: number
  channels: NESChannelConfiguration
  projectiles: readonly ProjectileEvent[]
  metadata: CompositionMetadata
  difficulty: LevelDifficulty
}

export interface EditorSession {
  score: NormalizedScore
  source: ProjectContainer['source'] | null
  metadata: CompositionMetadata
  difficulty: LevelDifficulty
  view: Omit<EditorViewState, 'playheadTick'>
  restoredView: boolean
  tempo: number
  channels: NESChannelConfiguration
  previewTracks: Readonly<Record<ChannelId, TrackPreviewState>>
  playheadTick: number
  projectiles: readonly ProjectileEvent[]
  selectedProjectileIds: readonly string[]
  lastTrajectory: ProjectileTrajectory
  undoStack: readonly ProjectSnapshot[]
  redoStack: readonly ProjectSnapshot[]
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
  | { type: 'set-view'; zoom: number; horizontalScroll: number }
  | { type: 'set-metadata'; metadata: CompositionMetadata; difficulty: LevelDifficulty }
  | { type: 'set-projectiles'; projectiles: readonly ProjectileEvent[]; selection?: readonly string[]; trajectory?: ProjectileTrajectory }
  | { type: 'select-projectiles'; ids: readonly string[] }
  | { type: 'undo' }
  | { type: 'redo' }

const CHANNELS: readonly ChannelId[] = ['pulse1', 'pulse2', 'triangle', 'noise']

function defaultPreviewTracks(): Readonly<Record<ChannelId, TrackPreviewState>> {
  return {
    pulse1: { muted: false, solo: false, volume: 1 },
    pulse2: { muted: false, solo: false, volume: 1 },
    triangle: { muted: false, solo: false, volume: 1 },
    noise: { muted: false, solo: false, volume: 1 },
  }
}

export function createInitialEditorSession(
  score: NormalizedScore,
  source: ProjectContainer['source'] | null = null,
): EditorSession {
  const assignments = automaticChannelAssignments(score.parts)
  const assigned = new Map(assignments.map(({ channelId, partId }) => [channelId, partId]))
  return {
    score,
    source: source && { kind: source.kind, bytes: source.bytes.slice() },
    metadata: { title: 'Untitled', composer: 'Unknown' },
    difficulty: 'easy',
    view: { zoom: 0.6, horizontalScroll: 0 },
    restoredView: false,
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
    projectiles: [],
    selectedProjectileIds: [],
    lastTrajectory: 1,
    undoStack: [],
    redoStack: [],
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

function reduceSession(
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
            solo: false,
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
            muted: false,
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
    case 'set-view':
      return Number.isFinite(action.zoom) && action.zoom > 0 &&
        Number.isFinite(action.horizontalScroll) && action.horizontalScroll >= 0
        ? { ...state, view: { zoom: action.zoom, horizontalScroll: action.horizontalScroll } }
        : state
    case 'set-metadata':
      return { ...state, metadata: { ...action.metadata }, difficulty: action.difficulty }
    case 'set-projectiles':
      return {
        ...state,
        projectiles: action.projectiles,
        selectedProjectileIds: action.selection ?? state.selectedProjectileIds.filter(
          (id) => action.projectiles.some((event) => event.id === id),
        ),
        lastTrajectory: action.trajectory ?? state.lastTrajectory,
      }
    case 'select-projectiles':
      return { ...state, selectedProjectileIds: action.ids.filter((id) => state.projectiles.some((event) => event.id === id)) }
    case 'undo':
    case 'redo':
      return state
  }
}

function snapshot(state: EditorSession): ProjectSnapshot {
  return {
    tempo: state.tempo,
    channels: state.channels,
    projectiles: state.projectiles,
    metadata: state.metadata,
    difficulty: state.difficulty,
  }
}

export function editorSessionReducer(state: EditorSession, action: EditorSessionAction): EditorSession {
  if (action.type === 'undo' || action.type === 'redo') {
    const stack = action.type === 'undo' ? state.undoStack : state.redoStack
    const previous = stack[stack.length - 1]
    if (!previous) return state
    const remaining = stack.slice(0, -1)
    return {
      ...state,
      ...previous,
      selectedProjectileIds: state.selectedProjectileIds.filter((id) => previous.projectiles.some((event) => event.id === id)),
      undoStack: action.type === 'undo' ? remaining : [...state.undoStack, snapshot(state)].slice(-100),
      redoStack: action.type === 'redo' ? remaining : [...state.redoStack, snapshot(state)].slice(-100),
    }
  }
  const next = reduceSession(state, action)
  if (action.type === 'toggle-mute' || action.type === 'toggle-solo' ||
    action.type === 'set-playhead' || action.type === 'set-view' ||
    action.type === 'select-projectiles') return next
  if (JSON.stringify(snapshot(state)) === JSON.stringify(snapshot(next))) return next
  return { ...next, undoStack: [...state.undoStack, snapshot(state)].slice(-100), redoStack: [] }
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

