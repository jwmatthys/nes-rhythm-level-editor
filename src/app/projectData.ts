import { isValidTempo } from '../domain/musicalTiming'
import type {
  EditorProjectData,
  NESChannelConfiguration,
  NormalizedScore,
  ProjectileEvent,
} from '../domain/types'

type RecordValue = Record<string, unknown>

function record(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function keys(value: RecordValue, required: readonly string[], optional: readonly string[] = []): boolean {
  return required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => required.includes(key) || optional.includes(key))
}

function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function scoreValid(value: unknown): value is NormalizedScore {
  if (!record(value) || !keys(value, ['parts', 'timing']) || !Array.isArray(value.parts) ||
    !record(value.timing) || !keys(value.timing, ['bpm', 'ticksPerQuarter', 'durationTicks', 'timeSignatures'])) return false
  const timing = value.timing
  if (typeof timing.bpm !== 'number' || !isValidTempo(timing.bpm) ||
    timing.ticksPerQuarter !== 96 || !integer(timing.durationTicks, 0) ||
    !Array.isArray(timing.timeSignatures) || timing.timeSignatures.length === 0) return false

  const signatures: { tick: number; numerator: number }[] = []
  for (const signature of timing.timeSignatures) {
    if (!record(signature) || !keys(signature, ['tick', 'numerator', 'denominator']) ||
      !integer(signature.tick, 0, timing.durationTicks) ||
      !integer(signature.numerator, 1, Math.floor(Number.MAX_SAFE_INTEGER / 96)) ||
      signature.denominator !== 4) return false
    signatures.push({ tick: signature.tick, numerator: signature.numerator })
  }
  signatures.sort((a, b) => a.tick - b.tick)
  let priorTick = 0
  let priorNumerator = signatures[0].numerator
  for (const [index, signature] of signatures.entries()) {
    if ((index > 0 && signature.tick === priorTick) ||
      (signature.tick - priorTick) % (priorNumerator * 96) !== 0) return false
    priorTick = signature.tick
    priorNumerator = signature.numerator
  }

  const partIds = new Set<string>()
  for (const part of value.parts) {
    if (!record(part) || !keys(part, ['id', 'displayName', 'notes', 'percussion'], ['sourceMetadata']) ||
      !identifier(part.id) || partIds.has(part.id) || typeof part.displayName !== 'string' ||
      typeof part.percussion !== 'boolean' || !Array.isArray(part.notes)) return false
    partIds.add(part.id)
    if (part.sourceMetadata !== undefined &&
      (!record(part.sourceMetadata) || Object.values(part.sourceMetadata).some((item) => typeof item !== 'string'))) return false
    const noteIds = new Set<string>()
    const intervals: { start: number; end: number }[] = []
    for (const note of part.notes) {
      if (!record(note) || !keys(note, ['id', 'sourcePartId', 'onsetTick', 'durationTicks', 'midiPitch']) ||
        !identifier(note.id) || noteIds.has(note.id) || note.sourcePartId !== part.id ||
        !integer(note.onsetTick, 0, timing.durationTicks) ||
        !integer(note.durationTicks, 1, timing.durationTicks - note.onsetTick) ||
        !integer(note.midiPitch, 36, 83)) return false
      noteIds.add(note.id)
      intervals.push({ start: note.onsetTick, end: note.onsetTick + note.durationTicks })
    }
    intervals.sort((a, b) => a.start - b.start)
    if (intervals.some((interval, index) => index > 0 && interval.start < intervals[index - 1].end)) return false
  }
  return true
}

function channelsValid(value: unknown, score: NormalizedScore): value is NESChannelConfiguration {
  if (!record(value) || !keys(value, ['pulse1', 'pulse2', 'triangle', 'noise'])) return false
  const { pulse1, pulse2, triangle, noise } = value
  if (!record(pulse1) || !record(pulse2) || !record(triangle) || !record(noise) ||
    !keys(pulse1, ['duty', 'volume', 'assignedPartId']) ||
    !keys(pulse2, ['duty', 'volume', 'assignedPartId']) ||
    !keys(triangle, ['assignedPartId']) ||
    !keys(noise, ['volume', 'burstFrames', 'envelope', 'assignedPartId'])) return false
  for (const pulse of [pulse1, pulse2]) {
    if (typeof pulse.duty !== 'number' || ![12.5, 25, 50, 75].includes(pulse.duty) ||
      !integer(pulse.volume, 1, 15)) return false
  }
  if (!integer(noise.volume, 1, 15) ||
    typeof noise.burstFrames !== 'number' || ![3, 6, 9, 12, 15].includes(noise.burstFrames) ||
    (noise.envelope !== 'constant' && noise.envelope !== 'hardwareDecay')) return false
  const used = new Set<string>()
  const ids = new Set(score.parts.map((part) => part.id))
  for (const channel of [pulse1, pulse2, triangle, noise]) {
    const id = channel.assignedPartId
    if (id !== null) {
      if (!identifier(id) || !ids.has(id) || used.has(id)) return false
      used.add(id)
    }
  }
  return true
}

function projectilesValid(value: unknown): value is readonly ProjectileEvent[] {
  if (!Array.isArray(value)) return false
  const ids = new Set<string>()
  for (const item of value) {
    if (!record(item) || !keys(item, ['id', 'arrivalTick', 'color', 'trajectory', 'speed']) ||
      !identifier(item.id) || ids.has(item.id) || !integer(item.arrivalTick, 0) ||
      item.arrivalTick % 48 !== 0 || (item.color !== 'red' && item.color !== 'blue') ||
      !integer(item.trajectory, 1, 8) || !integer(item.speed, 1, 4)) return false
    ids.add(item.id)
  }
  return true
}

export function isProjectData(value: unknown): value is EditorProjectData {
  if (!record(value) || !keys(value, ['score', 'tempo', 'channels', 'projectiles', 'metadata', 'difficulty', 'previewTracks', 'view']) ||
    !scoreValid(value.score) || typeof value.tempo !== 'number' || !isValidTempo(value.tempo) ||
    !channelsValid(value.channels, value.score) || !projectilesValid(value.projectiles) ||
    !record(value.metadata) || !keys(value.metadata, ['title', 'composer'], ['description']) ||
    !identifier(value.metadata.title) || !identifier(value.metadata.composer) ||
    (value.metadata.description !== undefined && typeof value.metadata.description !== 'string') ||
    !['easy', 'intermediate', 'hard', 'extreme'].some((difficulty) => difficulty === value.difficulty) ||
    !record(value.previewTracks) || !keys(value.previewTracks, ['pulse1', 'pulse2', 'triangle', 'noise']) ||
    !record(value.view) || !keys(value.view, ['playheadTick', 'horizontalScroll', 'zoom']) ||
    !integer(value.view.playheadTick, 0, value.score.timing.durationTicks) ||
    typeof value.view.horizontalScroll !== 'number' || !Number.isFinite(value.view.horizontalScroll) || value.view.horizontalScroll < 0 ||
    typeof value.view.zoom !== 'number' || !Number.isFinite(value.view.zoom) || value.view.zoom <= 0) return false
  for (const track of Object.values(value.previewTracks)) {
    if (!record(track) || !keys(track, ['muted', 'solo', 'volume']) ||
      typeof track.muted !== 'boolean' || typeof track.solo !== 'boolean' || (track.muted && track.solo) ||
      typeof track.volume !== 'number' || !Number.isFinite(track.volume) || track.volume < 0 || track.volume > 1) return false
  }
  return true
}

export function assertProjectData(value: unknown): asserts value is EditorProjectData {
  if (!isProjectData(value)) throw new Error('Project data is malformed or unsupported.')
}
