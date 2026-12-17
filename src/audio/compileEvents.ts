import { isValidTempo, isValidTick, MAX_NES_FRAME, ticksToNtscFrameChecked } from '../domain/musicalTiming'
import type {
  ChannelId,
  NESChannelConfiguration,
  NormalizedNote,
  NormalizedScore,
  ValidationErrorCode,
} from '../domain/types'
import {
  validateChannelConfiguration,
  validateNormalizedScore,
} from '../domain/validation'

const CHANNEL_ORDER: readonly ChannelId[] = ['pulse1', 'pulse2', 'triangle', 'noise']

export interface AudioEventInput {
  score: NormalizedScore
  tempo: number
  channels: NESChannelConfiguration
}

export interface CompiledNoteOn {
  frame: bigint
  tick: number
  channel: ChannelId
  kind: 'noteOn'
  noteId: string
  midiPitch: number
}

export interface CompiledNoteOff {
  frame: bigint
  tick: number
  channel: ChannelId
  kind: 'noteOff'
  noteId: string
}

export type CompiledAudioEvent = CompiledNoteOn | CompiledNoteOff

export type AudioCompilationErrorCode =
  | 'INVALID_TEMPO'
  | 'INVALID_SCORE'
  | 'INVALID_CHANNEL_CONFIGURATION'
  | 'INCOMPATIBLE_CHANNEL_PART'
  | 'FRAME_OVERFLOW'
  | 'INVALID_TIMER_VALUE'
  | 'UNREPRESENTABLE_NOTE_DURATION'
  | 'UNREPRESENTABLE_EVENT_COLLISION'

export interface AudioCompilationDiagnostic {
  code: AudioCompilationErrorCode
  message: string
  entityIds: readonly string[]
  channel?: ChannelId
  tick?: number
  frame?: bigint
  sourceCode?: ValidationErrorCode
}

export interface AudioCompilation {
  valid: boolean
  events: readonly CompiledAudioEvent[]
  diagnostics: readonly AudioCompilationDiagnostic[]
  durationFrames: bigint | null
}

interface NoteFrames {
  note: NormalizedNote
  channel: ChannelId
  startFrame: bigint
  endFrame: bigint
}

function sourceDiagnostics(
  code: 'INVALID_SCORE' | 'INVALID_CHANNEL_CONFIGURATION',
  diagnostics: ReturnType<typeof validateNormalizedScore>['diagnostics'],
): AudioCompilationDiagnostic[] {
  return diagnostics.map((item) => ({
    code,
    message: item.message,
    entityIds: item.entityIds,
    sourceCode: item.code,
  }))
}

function checkedFrame(tick: number, tempo: number): bigint | null {
  const result = ticksToNtscFrameChecked(tick, tempo)
  return result.overflow ? null : result.frame
}

function error(
  code: AudioCompilationErrorCode,
  message: string,
  note: NormalizedNote,
  channel: ChannelId,
  tick: number,
  frame?: bigint,
): AudioCompilationDiagnostic {
  return {
    code,
    message,
    entityIds: [note.id],
    channel,
    tick,
    ...(frame === undefined ? {} : { frame }),
  }
}

function compareEvents(left: CompiledAudioEvent, right: CompiledAudioEvent): number {
  if (left.frame !== right.frame) return left.frame < right.frame ? -1 : 1
  const channelOrder = CHANNEL_ORDER.indexOf(left.channel) - CHANNEL_ORDER.indexOf(right.channel)
  if (channelOrder !== 0) return channelOrder
  if (left.kind !== right.kind) return left.kind === 'noteOff' ? -1 : 1
  return left.noteId < right.noteId ? -1 : left.noteId > right.noteId ? 1 : 0
}

function makeEvents(input: AudioEventInput): AudioCompilation {
  const diagnostics: AudioCompilationDiagnostic[] = []
  if (!isValidTempo(input.tempo)) {
    return {
      valid: false,
      events: [],
      durationFrames: null,
      diagnostics: [{
        code: 'INVALID_TEMPO',
        message: 'Audio preview requires one of the supported fixed tempos.',
        entityIds: [],
      }],
    }
  }
  if (!isValidTick(input.score.timing.durationTicks) ||
    input.score.timing.ticksPerQuarter !== 96 ||
    input.score.timing.timeSignatures.length === 0) {
    return {
      valid: false,
      events: [],
      durationFrames: null,
      diagnostics: [{
        code: 'INVALID_SCORE',
        message: 'Audio preview requires a valid normalized 96-PPQ score.',
        entityIds: [],
      }],
    }
  }

  const compositionFrame = checkedFrame(input.score.timing.durationTicks, input.tempo)
  if (compositionFrame === null || compositionFrame > MAX_NES_FRAME) {
    return {
      valid: false,
      events: [],
      durationFrames: null,
      diagnostics: [{
        code: 'FRAME_OVERFLOW',
        message: 'Composition duration exceeds the supported NES frame range.',
        entityIds: [],
      }],
    }
  }

  const scoreValidation = validateNormalizedScore(input.score)
  if (!scoreValidation.valid) {
    diagnostics.push(...sourceDiagnostics('INVALID_SCORE', scoreValidation.diagnostics))
  }
  if (diagnostics.length > 0) {
    return { valid: false, events: [], durationFrames: null, diagnostics }
  }

  const configurationValidation = validateChannelConfiguration(input.channels, input.score)
  if (!configurationValidation.valid) {
    diagnostics.push(...sourceDiagnostics(
      'INVALID_CHANNEL_CONFIGURATION',
      configurationValidation.diagnostics,
    ))
    return { valid: false, events: [], durationFrames: null, diagnostics }
  }

  const events: CompiledAudioEvent[] = []
  let durationFrames = compositionFrame

  for (const channel of CHANNEL_ORDER) {
    const channelSettings = input.channels[channel]
    if (channelSettings.assignedPartId === null) continue
    const part = input.score.parts.find(({ id }) => id === channelSettings.assignedPartId)
    if (!part) continue
    if (channel === 'noise' &&
      (!part.percussion || part.notes.some((note) => note.midiPitch < 48 || note.midiPitch > 63))) {
      diagnostics.push({
        code: 'INCOMPATIBLE_CHANNEL_PART',
        message: 'Noise requires a percussion part using MIDI pitches 48–63.',
        entityIds: [part.id],
        channel,
      })
      continue
    }

    const notes: NoteFrames[] = []
    for (const note of part.notes) {
      const startFrame = checkedFrame(note.onsetTick, input.tempo)
      const endFrame = channel === 'noise'
        ? startFrame === null ? null : startFrame + BigInt(input.channels.noise.burstFrames)
        : checkedFrame(note.onsetTick + note.durationTicks, input.tempo)
      if (startFrame === null || endFrame === null || startFrame > MAX_NES_FRAME ||
        (channel !== 'noise' && endFrame > MAX_NES_FRAME)) {
        diagnostics.push(error(
          'FRAME_OVERFLOW',
          'Musical event exceeds the supported NES frame range.',
          note,
          channel,
          note.onsetTick,
        ))
        continue
      }
      if (channel !== 'noise' && endFrame <= startFrame) {
        diagnostics.push(error(
          'UNREPRESENTABLE_NOTE_DURATION',
          'Note duration quantizes to zero or fewer NES frames.',
          note,
          channel,
          note.onsetTick,
          startFrame,
        ))
        continue
      }
      notes.push({ note, channel, startFrame, endFrame })
    }
    notes.sort((left, right) =>
      left.note.onsetTick - right.note.onsetTick ||
      (left.note.id < right.note.id ? -1 : left.note.id > right.note.id ? 1 : 0),
    )

    const byStartFrame = new Map<string, NoteFrames[]>()
    for (const note of notes) {
      const key = note.startFrame.toString()
      byStartFrame.set(key, [...(byStartFrame.get(key) ?? []), note])
    }
    for (const colliding of byStartFrame.values()) {
      if (colliding.length > 1) {
        const frame = colliding[0].startFrame
        diagnostics.push({
          code: 'UNREPRESENTABLE_EVENT_COLLISION',
          message: 'Distinct notes on one channel quantize to the same NES frame.',
          entityIds: colliding.map(({ note }) => note.id),
          channel,
          tick: colliding[0].note.onsetTick,
          frame,
        })
      }
    }

    for (let index = 0; index < notes.length; index += 1) {
      const current = notes[index]
      const next = notes[index + 1]
      events.push({
        frame: current.startFrame,
        tick: current.note.onsetTick,
        channel,
        kind: 'noteOn',
        noteId: current.note.id,
        midiPitch: current.note.midiPitch,
      })
      if (channel === 'noise') {
        if (!next || next.startFrame > current.endFrame) {
          if (current.endFrame > MAX_NES_FRAME) {
            diagnostics.push(error(
              'FRAME_OVERFLOW',
              'Noise burst termination exceeds the supported NES frame range.',
              current.note,
              channel,
              current.note.onsetTick,
              current.startFrame,
            ))
            continue
          }
          events.push({
            frame: current.endFrame,
            tick: current.note.onsetTick,
            channel,
            kind: 'noteOff',
            noteId: current.note.id,
          })
          durationFrames = current.endFrame > durationFrames ? current.endFrame : durationFrames
        }
        continue
      }
      if (!next || next.startFrame > current.endFrame) {
        events.push({
          frame: current.endFrame,
          tick: current.note.onsetTick + current.note.durationTicks,
          channel,
          kind: 'noteOff',
          noteId: current.note.id,
        })
      } else if (next.startFrame === current.endFrame &&
        next.note.onsetTick === current.note.onsetTick + current.note.durationTicks) {
        continue
      } else {
        diagnostics.push(error(
          'UNREPRESENTABLE_EVENT_COLLISION',
          'A note ending and another note onset collide after frame quantization.',
          current.note,
          channel,
          next.note.onsetTick,
          current.endFrame,
        ))
      }
    }
  }

  if (diagnostics.length > 0) {
    return { valid: false, events: [], durationFrames: null, diagnostics }
  }
  events.sort(compareEvents)
  return { valid: true, events, durationFrames, diagnostics: [] }
}

export function compileAudioEvents(input: AudioEventInput): AudioCompilation {
  return makeEvents(input)
}
