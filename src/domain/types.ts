export type ChannelId = 'pulse1' | 'pulse2' | 'triangle' | 'noise'

export interface NormalizedNote {
  id: string
  sourcePartId: string
  onsetTick: number
  durationTicks: number
  midiPitch: number
}

export interface ImportedPart {
  id: string
  displayName: string
  notes: readonly NormalizedNote[]
  percussion: boolean
  sourceMetadata?: Readonly<Record<string, string>>
}

export interface TimeSignature {
  tick: number
  numerator: number
  denominator: 4
}

export interface MusicalTiming {
  bpm: number
  ticksPerQuarter: 96
  durationTicks: number
  timeSignatures: readonly TimeSignature[]
}

export interface NormalizedScore {
  parts: readonly ImportedPart[]
  timing: MusicalTiming
}

export interface ChannelAssignment {
  channelId: ChannelId
  partId: string | null
}

export interface PulseChannelSettings {
  duty: 12.5 | 25 | 50 | 75
  volume: number
  assignedPartId: string | null
}

export interface TriangleChannelSettings {
  assignedPartId: string | null
}

export interface NoiseChannelSettings {
  volume: number
  burstFrames: 3 | 6 | 9 | 12 | 15
  envelope: 'constant' | 'hardwareDecay'
  assignedPartId: string | null
}

export interface NESChannelConfiguration {
  pulse1: PulseChannelSettings
  pulse2: PulseChannelSettings
  triangle: TriangleChannelSettings
  noise: NoiseChannelSettings
}

export type ProjectileColor = 'red' | 'blue'
export type ProjectileTrajectory = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8
export type ProjectileSpeed = 1 | 2 | 3 | 4

export interface ProjectileEvent {
  id: string
  arrivalTick: number
  color: ProjectileColor
  trajectory: ProjectileTrajectory
  speed: ProjectileSpeed
}

export interface CompositionMetadata {
  title: string
  composer: string
  description?: string
}

export type LevelDifficulty = 'easy' | 'intermediate' | 'hard' | 'extreme'

export interface EditorViewState {
  playheadTick: number
  horizontalScroll: number
  zoom: number
  selectedProjectileIds: readonly string[]
}

export interface TrackPreviewState {
  muted: boolean
  solo: boolean
  volume: number
}

export interface EditorProjectData {
  format: 'pw-nes-editor-project'
  formatVersion: 1
  embeddedMusicXml: string
  score: NormalizedScore
  channelConfiguration: NESChannelConfiguration
  projectiles: readonly ProjectileEvent[]
  metadata: CompositionMetadata
  levelDifficulty: LevelDifficulty
  viewState: EditorViewState
  previewTracks: Readonly<Record<ChannelId, TrackPreviewState>>
}

export interface ExportPitchedNote {
  tick: number
  duration: number
  pitch: number
}

export interface ExportNoiseNote {
  tick: number
  pitch: number
}

export interface NESMusicExportV1 {
  format: 'pw-nes-music'
  formatVersion: 1
  metadata: { title: string; composer: string }
  timing: {
    bpm: number
    ticksPerQuarter: 96
    durationTicks: number
    timeSignatures: readonly TimeSignature[]
  }
  channels: {
    pulse1: { duty: number; volume: number; notes: readonly ExportPitchedNote[] }
    pulse2: { duty: number; volume: number; notes: readonly ExportPitchedNote[] }
    triangle: { notes: readonly ExportPitchedNote[] }
    noise: {
      volume: number
      burstFrames: 3 | 6 | 9 | 12 | 15
      envelope: 'constant' | 'hardwareDecay'
      notes: readonly ExportNoiseNote[]
    }
  }
}

export interface RhythmGameLevelExportV1 {
  format: 'pw-nes-rhythm-level'
  formatVersion: 1
  game: 'nes-rhythm-game'
  metadata: CompositionMetadata & { difficulty: LevelDifficulty }
  music: NESMusicExportV1
  projectiles: readonly ProjectileEvent[]
}

export type ValidationSeverity = 'error' | 'warning'

export type ValidationErrorCode =
  | 'INVALID_TICK'
  | 'INVALID_DURATION'
  | 'INVALID_TEMPO'
  | 'INVALID_TIME_SIGNATURE'
  | 'INVALID_MEASURE_BOUNDARY'
  | 'NOTE_OUTSIDE_COMPOSITION'
  | 'INVALID_PITCH'
  | 'OVERLAPPING_NOTES'
  | 'INVALID_CHANNEL_ASSIGNMENT'
  | 'DUPLICATE_STAFF_ASSIGNMENT'
  | 'INVALID_PROJECTILE_ID'
  | 'DUPLICATE_PROJECTILE_ID'
  | 'INVALID_PROJECTILE_TICK'
  | 'DUPLICATE_PROJECTILE_TICK'
  | 'PROJECTILE_OUTSIDE_COMPOSITION'
  | 'INVALID_PROJECTILE_COLOR'
  | 'INVALID_PROJECTILE_TRAJECTORY'
  | 'INVALID_PROJECTILE_SPEED'
  | 'QUANTIZED_ARRIVAL_COLLISION'
  | 'DUPLICATE_SPAWN_FRAME'
  | 'PROJECTILE_CAPACITY'
  | 'TIMESTAMP_OVERFLOW'
  | 'UNSUPPORTED_FORMAT_VERSION'
  | 'MALFORMED_EXPORT'

export interface TickInterval {
  start: number
  end: number
}

export interface FrameInterval {
  start: bigint
  end: bigint
}

export interface ValidationDiagnostic {
  code: ValidationErrorCode
  severity: ValidationSeverity
  message: string
  entityIds: readonly string[]
  tickInterval?: TickInterval
  frameInterval?: FrameInterval
}

export interface ValidationResult {
  valid: boolean
  blockingErrors: readonly ValidationDiagnostic[]
  warnings: readonly ValidationDiagnostic[]
  diagnostics: readonly ValidationDiagnostic[]
}
