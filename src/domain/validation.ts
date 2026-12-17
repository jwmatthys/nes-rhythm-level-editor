import {
  calculateMeasureBoundaries,
  isValidTempo,
  isValidTick,
  MAX_NES_FRAME,
  SUPPORTED_TEMPOS,
  ticksToNtscFrameChecked,
} from './musicalTiming'
import {
  analyzeOccupancy,
  requiredPreRoll,
  calculateProjectileSchedule,
} from './projectileScheduling'
import type {
  ChannelAssignment,
  NESChannelConfiguration,
  NESMusicExportV1,
  NormalizedScore,
  ProjectileEvent,
  RhythmGameLevelExportV1,
  ValidationDiagnostic,
  ValidationResult,
  ValidationSeverity,
  ValidationErrorCode,
} from './types'

interface DiagnosticInput {
  code: ValidationErrorCode
  severity: ValidationSeverity
  message: string
  entityIds?: readonly string[]
  tickInterval?: { start: number; end: number }
  frameInterval?: { start: bigint; end: bigint }
}

function diagnostic(input: DiagnosticInput): ValidationDiagnostic {
  return {
    code: input.code,
    severity: input.severity,
    message: input.message,
    entityIds: input.entityIds ?? [],
    ...(input.tickInterval ? { tickInterval: input.tickInterval } : {}),
    ...(input.frameInterval ? { frameInterval: input.frameInterval } : {}),
  }
}

export function createValidationResult(
  diagnostics: readonly ValidationDiagnostic[],
): ValidationResult {
  const blockingErrors = diagnostics.filter((item) => item.severity === 'error')
  const warnings = diagnostics.filter((item) => item.severity === 'warning')
  return {
    valid: blockingErrors.length === 0,
    blockingErrors,
    warnings,
    diagnostics,
  }
}

export function validateNormalizedScore(score: NormalizedScore): ValidationResult {
  const diagnostics: ValidationDiagnostic[] = []
  const timing = score.timing

  if (!isValidTempo(timing.bpm)) {
    diagnostics.push(diagnostic({
      code: 'INVALID_TEMPO',
      severity: 'error',
      message: `Tempo must be one of ${SUPPORTED_TEMPOS.join(', ')} BPM.`,
    }))
  }
  if (!isValidTick(timing.durationTicks)) {
    diagnostics.push(diagnostic({
      code: 'INVALID_TICK',
      severity: 'error',
      message: 'Composition duration must be a nonnegative integer tick.',
    }))
  }

  if (timing.timeSignatures.length === 0) {
    diagnostics.push(diagnostic({
      code: 'INVALID_TIME_SIGNATURE',
      severity: 'error',
      message: 'At least one time signature is required.',
    }))
  }
  for (const signature of timing.timeSignatures) {
    if (!isValidTick(signature.tick) ||
      !Number.isInteger(signature.numerator) ||
      signature.numerator <= 0 ||
      signature.denominator !== 4) {
      diagnostics.push(diagnostic({
        code: 'INVALID_TIME_SIGNATURE',
        severity: 'error',
        message: 'Time signatures require a nonnegative tick, positive numerator, and denominator 4.',
        tickInterval: isValidTick(signature.tick)
          ? { start: signature.tick, end: signature.tick }
          : undefined,
      }))
    }
  }
  if (timing.timeSignatures.length > 0) {
    const boundaries = calculateMeasureBoundaries(
      timing.durationTicks,
      timing.timeSignatures,
    )
    for (const signature of timing.timeSignatures) {
      if (signature.tick > 0 && !boundaries.includes(signature.tick)) {
        diagnostics.push(diagnostic({
          code: 'INVALID_MEASURE_BOUNDARY',
          severity: 'error',
          message: 'Time-signature changes must occur at measure boundaries.',
          tickInterval: { start: signature.tick, end: signature.tick },
        }))
      }
    }
  }

  for (const part of score.parts) {
    const sorted = [...part.notes].sort((a, b) => a.onsetTick - b.onsetTick)
    const seenIds = new Set<string>()
    let previousEnd = -1
    let previousId = ''

    for (const note of sorted) {
      const ids = [note.id, part.id]
      if (!note.id || seenIds.has(note.id)) {
        diagnostics.push(diagnostic({
          code: 'INVALID_PITCH',
          severity: 'error',
          message: 'Normalized notes require unique stable IDs.',
          entityIds: ids,
        }))
      }
      seenIds.add(note.id)

      if (!isValidTick(note.onsetTick)) {
        diagnostics.push(diagnostic({
          code: 'INVALID_TICK',
          severity: 'error',
          message: 'Note onset must be a nonnegative integer tick.',
          entityIds: ids,
        }))
      }
      if (!Number.isSafeInteger(note.durationTicks) || note.durationTicks <= 0) {
        diagnostics.push(diagnostic({
          code: 'INVALID_DURATION',
          severity: 'error',
          message: 'Note duration must be a positive integer tick.',
          entityIds: ids,
          tickInterval: isValidTick(note.onsetTick)
            ? { start: note.onsetTick, end: note.onsetTick }
            : undefined,
        }))
      }
      if (!Number.isInteger(note.midiPitch) || note.midiPitch < 36 || note.midiPitch > 83) {
        diagnostics.push(diagnostic({
          code: 'INVALID_PITCH',
          severity: 'error',
          message: 'Pitched source notes must use MIDI pitches 36–83.',
          entityIds: ids,
          tickInterval: isValidTick(note.onsetTick)
            ? { start: note.onsetTick, end: note.onsetTick }
            : undefined,
        }))
      }
      if (isValidTick(note.onsetTick) &&
        Number.isSafeInteger(note.durationTicks) &&
        note.durationTicks > 0 &&
        note.onsetTick + note.durationTicks > timing.durationTicks) {
        diagnostics.push(diagnostic({
          code: 'NOTE_OUTSIDE_COMPOSITION',
          severity: 'error',
          message: 'Note extends beyond the composition duration.',
          entityIds: ids,
          tickInterval: {
            start: note.onsetTick,
            end: note.onsetTick + note.durationTicks,
          },
        }))
      }
      if (previousEnd > note.onsetTick) {
        diagnostics.push(diagnostic({
          code: 'OVERLAPPING_NOTES',
          severity: 'error',
          message: 'Notes overlap within an imported monophonic part.',
          entityIds: [previousId, note.id, part.id],
          tickInterval: { start: note.onsetTick, end: previousEnd },
        }))
      }
      previousEnd = note.onsetTick + note.durationTicks
      previousId = note.id
    }
  }
  return createValidationResult(diagnostics)
}

export function validateChannelAssignments(
  assignments: readonly ChannelAssignment[],
  score: NormalizedScore,
): ValidationResult {
  const diagnostics: ValidationDiagnostic[] = []
  const channelIds = new Set(assignments.map((assignment) => assignment.channelId))
  const partIds = new Set(score.parts.map((part) => part.id))
  const usedParts = new Set<string>()

  for (const assignment of assignments) {
    if (!['pulse1', 'pulse2', 'triangle', 'noise'].includes(assignment.channelId)) {
      diagnostics.push(diagnostic({
        code: 'INVALID_CHANNEL_ASSIGNMENT',
        severity: 'error',
        message: 'Unknown NES channel identifier.',
      }))
    }
    if (assignment.partId !== null) {
      if (!partIds.has(assignment.partId)) {
        diagnostics.push(diagnostic({
          code: 'INVALID_CHANNEL_ASSIGNMENT',
          severity: 'error',
          message: 'Channel assignment references an unknown imported part.',
          entityIds: [assignment.partId],
        }))
      } else if (usedParts.has(assignment.partId)) {
        diagnostics.push(diagnostic({
          code: 'DUPLICATE_STAFF_ASSIGNMENT',
          severity: 'error',
          message: 'An imported part may be assigned to only one channel.',
          entityIds: [assignment.partId],
        }))
      } else {
        usedParts.add(assignment.partId)
      }
    }
  }
  if (channelIds.size !== 4 || assignments.length !== 4) {
    diagnostics.push(diagnostic({
      code: 'INVALID_CHANNEL_ASSIGNMENT',
      severity: 'error',
      message: 'The four fixed NES channels must each be present exactly once.',
    }))
  }
  return createValidationResult(diagnostics)
}

export function automaticChannelAssignments(
  parts: NormalizedScore['parts'],
): readonly ChannelAssignment[] {
  const compatiblePitched = parts.filter((part) =>
    !part.percussion &&
    part.notes.every((note) => note.midiPitch >= 36 && note.midiPitch <= 83),
  )
  const percussion = parts.find((part) =>
    part.percussion &&
    part.notes.every((note) => note.midiPitch >= 48 && note.midiPitch <= 63),
  )
  const remaining = compatiblePitched.filter((part) => part.id !== percussion?.id)
  const assignment = new Map<string, string | null>([
    ['pulse1', remaining[0]?.id ?? null],
    ['pulse2', remaining[1]?.id ?? null],
    ['triangle', remaining[2]?.id ?? null],
    ['noise', percussion?.id ?? null],
  ])
  return ['pulse1', 'pulse2', 'triangle', 'noise'].map((channelId) => ({
    channelId: channelId as ChannelAssignment['channelId'],
    partId: assignment.get(channelId) ?? null,
  }))
}

export function validateProjectileEvents(
  projectiles: readonly ProjectileEvent[],
  durationTicks: number,
  bpm: number,
): ValidationResult {
  const diagnostics: ValidationDiagnostic[] = []
  const seenIds = new Set<string>()
  const seenTicks = new Map<number, string[]>()
  const seenFrames = new Map<string, string[]>()

  for (const projectile of projectiles) {
    if (!projectile.id) {
      diagnostics.push(diagnostic({
        code: 'INVALID_PROJECTILE_ID',
        severity: 'error',
        message: 'Projectile IDs must be non-empty strings.',
      }))
    } else if (seenIds.has(projectile.id)) {
      diagnostics.push(diagnostic({
        code: 'DUPLICATE_PROJECTILE_ID',
        severity: 'error',
        message: 'Projectile IDs must be unique.',
        entityIds: [projectile.id],
      }))
    } else {
      seenIds.add(projectile.id)
    }

    if (!isValidTick(projectile.arrivalTick) ||
      projectile.arrivalTick % 48 !== 0) {
      diagnostics.push(diagnostic({
        code: 'INVALID_PROJECTILE_TICK',
        severity: 'error',
        message: 'Projectile arrival ticks must be nonnegative multiples of 48.',
        entityIds: [projectile.id],
      }))
    } else {
      const ids = seenTicks.get(projectile.arrivalTick) ?? []
      ids.push(projectile.id)
      seenTicks.set(projectile.arrivalTick, ids)
    }
    if (isValidTick(projectile.arrivalTick) &&
      projectile.arrivalTick > durationTicks) {
      diagnostics.push(diagnostic({
        code: 'PROJECTILE_OUTSIDE_COMPOSITION',
        severity: 'error',
        message: 'Projectile arrival must be before or at the composition end.',
        entityIds: [projectile.id],
        tickInterval: { start: projectile.arrivalTick, end: durationTicks },
      }))
    }
    if (projectile.color !== 'red' && projectile.color !== 'blue') {
      diagnostics.push(diagnostic({
        code: 'INVALID_PROJECTILE_COLOR',
        severity: 'error',
        message: 'Projectile color must be red or blue.',
        entityIds: [projectile.id],
      }))
    }
    if (!Number.isInteger(projectile.trajectory) ||
      projectile.trajectory < 1 ||
      projectile.trajectory > 8) {
      diagnostics.push(diagnostic({
        code: 'INVALID_PROJECTILE_TRAJECTORY',
        severity: 'error',
        message: 'Projectile trajectory must be an integer from 1 through 8.',
        entityIds: [projectile.id],
      }))
    }
    if (!Number.isInteger(projectile.speed) ||
      projectile.speed < 1 ||
      projectile.speed > 4) {
      diagnostics.push(diagnostic({
        code: 'INVALID_PROJECTILE_SPEED',
        severity: 'error',
        message: 'Projectile speed must be an integer from 1 through 4.',
        entityIds: [projectile.id],
      }))
    }

    if (isValidTick(projectile.arrivalTick) && isValidTempo(bpm) &&
      Number.isInteger(projectile.trajectory) &&
      projectile.trajectory >= 1 && projectile.trajectory <= 8 &&
      Number.isInteger(projectile.speed) &&
      projectile.speed >= 1 && projectile.speed <= 4) {
      const frame = ticksToNtscFrameChecked(projectile.arrivalTick, bpm)
      if (frame.overflow) {
        diagnostics.push(diagnostic({
          code: 'TIMESTAMP_OVERFLOW',
          severity: 'error',
          message: 'Projectile arrival timestamp exceeds the 32-bit NES frame range.',
          entityIds: [projectile.id],
        }))
      } else if (frame.frame !== null) {
        const ids = seenFrames.get(frame.frame.toString()) ?? []
        ids.push(projectile.id)
        seenFrames.set(frame.frame.toString(), ids)
      }
    }
  }

  for (const [tick, ids] of seenTicks) {
    if (ids.length > 1) {
      diagnostics.push(diagnostic({
        code: 'DUPLICATE_PROJECTILE_TICK',
        severity: 'error',
        message: 'Only one projectile may occupy an authored arrival tick.',
        entityIds: ids,
        tickInterval: { start: tick, end: tick },
      }))
    }
  }
  for (const [frame, ids] of seenFrames) {
    if (ids.length > 1) {
      const bigintFrame = BigInt(frame)
      diagnostics.push(diagnostic({
        code: 'QUANTIZED_ARRIVAL_COLLISION',
        severity: 'error',
        message: 'Distinct arrival ticks map to the same NES frame.',
        entityIds: ids,
        frameInterval: { start: bigintFrame, end: bigintFrame },
      }))
    }
  }

  if (isValidTempo(bpm)) {
    const schedulable = projectiles.filter((projectile) =>
      isValidTick(projectile.arrivalTick) &&
      Number.isInteger(projectile.trajectory) && projectile.trajectory >= 1 && projectile.trajectory <= 8 &&
      Number.isInteger(projectile.speed) && projectile.speed >= 1 && projectile.speed <= 4 &&
      !ticksToNtscFrameChecked(projectile.arrivalTick, bpm).overflow,
    )
    const preRoll = requiredPreRoll(schedulable, bpm)
    for (const projectile of schedulable) {
      const schedule = calculateProjectileSchedule(projectile, bpm, preRoll)
      if (preRoll + schedule.relativeArrivalFrame > MAX_NES_FRAME || schedule.absoluteSpawnFrame > MAX_NES_FRAME) {
        diagnostics.push(diagnostic({
          code: 'TIMESTAMP_OVERFLOW',
          severity: 'error',
          message: 'Projectile timestamp including pre-roll exceeds the 32-bit NES frame range.',
          entityIds: [projectile.id],
        }))
      }
    }
    const occupancy = analyzeOccupancy(schedulable, bpm, preRoll)
    if (occupancy.spawnFrameConflicts.length > 0) {
      for (const frame of occupancy.spawnFrameConflicts) {
        const ids = schedulable
          .filter((projectile) => {
            const schedule = calculateProjectileSchedule(
              projectile,
              bpm,
              preRoll,
            )
            return schedule.absoluteSpawnFrame === frame
          })
          .map((projectile) => projectile.id)
        diagnostics.push(diagnostic({
          code: 'DUPLICATE_SPAWN_FRAME',
          severity: 'error',
          message: 'Multiple projectiles cannot spawn on one NES frame.',
          entityIds: ids,
          frameInterval: { start: frame, end: frame },
        }))
      }
    }
    if (occupancy.exceedsEight) {
      const affected = schedulable
        .filter((projectile) => {
          const schedule = calculateProjectileSchedule(projectile, bpm, preRoll)
          return schedule.activeStartFrame <= occupancy.peakFrame! &&
            schedule.activeEndFrame > occupancy.peakFrame!
        })
        .map((projectile) => projectile.id)
      diagnostics.push(diagnostic({
        code: 'PROJECTILE_CAPACITY',
        severity: 'error',
        message: `Conservative occupancy reaches ${occupancy.maximumOccupancy}; the maximum is eight.`,
        entityIds: affected,
        frameInterval: occupancy.peakFrame === null
          ? undefined
          : { start: occupancy.peakFrame, end: occupancy.peakFrame },
      }))
    }
  }
  return createValidationResult(diagnostics)
}

export function validateChannelConfiguration(
  configuration: NESChannelConfiguration,
  score: NormalizedScore,
): ValidationResult {
  const diagnostics: ValidationDiagnostic[] = []
  const assignments: ChannelAssignment[] = [
    { channelId: 'pulse1', partId: configuration.pulse1.assignedPartId },
    { channelId: 'pulse2', partId: configuration.pulse2.assignedPartId },
    { channelId: 'triangle', partId: configuration.triangle.assignedPartId },
    { channelId: 'noise', partId: configuration.noise.assignedPartId },
  ]
  diagnostics.push(...validateChannelAssignments(assignments, score).diagnostics)

  for (const pulse of [configuration.pulse1, configuration.pulse2]) {
    if (![12.5, 25, 50, 75].includes(pulse.duty)) {
      diagnostics.push(diagnostic({
        code: 'INVALID_CHANNEL_ASSIGNMENT',
        severity: 'error',
        message: 'Pulse duty must be 12.5%, 25%, 50%, or 75%.',
      }))
    }
    if (!Number.isInteger(pulse.volume) || pulse.volume < 1 || pulse.volume > 15) {
      diagnostics.push(diagnostic({
        code: 'INVALID_CHANNEL_ASSIGNMENT',
        severity: 'error',
        message: 'Pulse volume must be an integer from 1 through 15.',
      }))
    }
  }
  if (!Number.isInteger(configuration.noise.volume) ||
    configuration.noise.volume < 1 ||
    configuration.noise.volume > 15) {
    diagnostics.push(diagnostic({
      code: 'INVALID_CHANNEL_ASSIGNMENT',
      severity: 'error',
      message: 'Noise volume must be an integer from 1 through 15.',
    }))
  }
  if (![3, 6, 9, 12, 15].includes(configuration.noise.burstFrames)) {
    diagnostics.push(diagnostic({
      code: 'INVALID_CHANNEL_ASSIGNMENT',
      severity: 'error',
      message: 'Noise burst duration must be 3, 6, 9, 12, or 15 frames.',
    }))
  }
  if (!['constant', 'hardwareDecay'].includes(configuration.noise.envelope)) {
    diagnostics.push(diagnostic({
      code: 'INVALID_CHANNEL_ASSIGNMENT',
      severity: 'error',
      message: 'Noise envelope must be constant or hardwareDecay.',
    }))
  }
  return createValidationResult(diagnostics)
}

export function validateNESMusic(
  music: NESMusicExportV1,
): ValidationResult {
  const diagnostics: ValidationDiagnostic[] = []
  if (music.format !== 'pw-nes-music') {
    diagnostics.push(diagnostic({
      code: 'MALFORMED_EXPORT',
      severity: 'error',
      message: 'NES Music format identifier is invalid.',
    }))
  }
  if (music.formatVersion !== 1) {
    diagnostics.push(diagnostic({
      code: 'UNSUPPORTED_FORMAT_VERSION',
      severity: 'error',
      message: 'Only NES Music format version 1 is supported.',
    }))
  }
  if (!isValidTempo(music.timing.bpm)) {
    diagnostics.push(diagnostic({
      code: 'INVALID_TEMPO',
      severity: 'error',
      message: 'NES Music tempo is not supported.',
    }))
  }
  for (const channel of [music.channels.pulse1, music.channels.pulse2]) {
    if (![12.5, 25, 50, 75].includes(channel.duty)) {
      diagnostics.push(diagnostic({
        code: 'INVALID_CHANNEL_ASSIGNMENT',
        severity: 'error',
        message: 'Pulse duty must be 12.5%, 25%, 50%, or 75%.',
      }))
    }
    if (!Number.isInteger(channel.volume) || channel.volume < 1 || channel.volume > 15) {
      diagnostics.push(diagnostic({
        code: 'INVALID_CHANNEL_ASSIGNMENT',
        severity: 'error',
        message: 'Pulse volume must be an integer from 1 through 15.',
      }))
    }
  }
  if (!Number.isInteger(music.channels.noise.volume) ||
    music.channels.noise.volume < 1 ||
    music.channels.noise.volume > 15 ||
    ![3, 6, 9, 12, 15].includes(music.channels.noise.burstFrames) ||
    !['constant', 'hardwareDecay'].includes(music.channels.noise.envelope)) {
    diagnostics.push(diagnostic({
      code: 'INVALID_CHANNEL_ASSIGNMENT',
      severity: 'error',
      message: 'Noise settings contain an invalid volume, burst duration, or envelope.',
    }))
  }
  for (const note of [
    ...music.channels.pulse1.notes,
    ...music.channels.pulse2.notes,
    ...music.channels.triangle.notes,
  ]) {
    if (!Number.isInteger(note.pitch) || note.pitch < 36 || note.pitch > 83) {
      diagnostics.push(diagnostic({
        code: 'INVALID_PITCH',
        severity: 'error',
        message: 'Pitched channel notes require MIDI pitches 36–83.',
      }))
    }
  }
  for (const notes of [
    music.channels.pulse1.notes,
    music.channels.pulse2.notes,
    music.channels.triangle.notes,
  ]) {
    const sorted = [...notes].sort((a, b) => a.tick - b.tick)
    for (let index = 1; index < sorted.length; index += 1) {
      if (sorted[index - 1].tick + sorted[index - 1].duration >
        sorted[index].tick) {
        diagnostics.push(diagnostic({
          code: 'OVERLAPPING_NOTES',
          severity: 'error',
          message: 'Pitched channel notes must not overlap.',
        }))
      }
    }
  }
  for (const note of music.channels.noise.notes) {
    if (!Number.isInteger(note.pitch) || note.pitch < 48 || note.pitch > 63) {
      diagnostics.push(diagnostic({
        code: 'INVALID_PITCH',
        severity: 'error',
        message: 'Noise channel notes require MIDI pitches 48–63.',
      }))
    }
  }
  return createValidationResult(diagnostics)
}

export function validateRhythmGameLevel(
  level: RhythmGameLevelExportV1,
): ValidationResult {
  const diagnostics = [...validateNESMusic(level.music).diagnostics]
  if (level.format !== 'pw-nes-rhythm-level') {
    diagnostics.push(diagnostic({
      code: 'MALFORMED_EXPORT',
      severity: 'error',
      message: 'Rhythm Game Level format identifier is invalid.',
    }))
  }
  if (level.formatVersion !== 1) {
    diagnostics.push(diagnostic({
      code: 'UNSUPPORTED_FORMAT_VERSION',
      severity: 'error',
      message: 'Only Rhythm Game Level format version 1 is supported.',
    }))
  }
  diagnostics.push(...validateProjectileEvents(
    level.projectiles,
    level.music.timing.durationTicks,
    level.music.timing.bpm,
  ).diagnostics)
  return createValidationResult(diagnostics)
}
