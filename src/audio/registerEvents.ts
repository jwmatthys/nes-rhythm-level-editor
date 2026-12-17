import type {
  NESChannelConfiguration,
  PulseChannelSettings,
} from '../domain/types'
import type {
  AudioCompilation,
  AudioCompilationDiagnostic,
  CompiledAudioEvent,
} from './compileEvents'

const NTSC_CPU_CLOCK = 1_789_772.5
const CHANNEL_BITS = {
  pulse1: 0x01,
  pulse2: 0x02,
  triangle: 0x04,
  noise: 0x08,
} as const
const CHANNEL_ORDER = ['pulse1', 'pulse2', 'triangle', 'noise'] as const

export interface ApuRegisterWrite {
  address: number
  value: number
}

export interface ApuRegisterBatch {
  frame: bigint
  writes: readonly ApuRegisterWrite[]
}

export interface RegisterTranslationResult {
  valid: boolean
  batches: readonly ApuRegisterBatch[]
  diagnostics: readonly AudioCompilationDiagnostic[]
}

function timerForPitch(midiPitch: number, divisor: 16 | 32): number {
  const frequency = 440 * 2 ** ((midiPitch - 69) / 12)
  return Math.round(NTSC_CPU_CLOCK / (divisor * frequency) - 1)
}

function pulseRegisters(
  channel: 'pulse1' | 'pulse2',
  settings: PulseChannelSettings,
  midiPitch: number,
): ApuRegisterWrite[] | null {
  const timer = timerForPitch(midiPitch, 16)
  if (!Number.isInteger(timer) || timer < 8 || timer > 0x7ff) return null
  const duty = { 12.5: 0, 25: 1, 50: 2, 75: 3 }[settings.duty]
  const base = channel === 'pulse1' ? 0x4000 : 0x4004
  return [
    { address: base, value: (duty << 6) | 0x30 | settings.volume },
    { address: base + 1, value: 0x08 },
    { address: base + 2, value: timer & 0xff },
    { address: base + 3, value: 0xf8 | ((timer >> 8) & 0x07) },
  ]
}

function noteOnRegisters(
  event: Extract<CompiledAudioEvent, { kind: 'noteOn' }>,
  channels: NESChannelConfiguration,
): ApuRegisterWrite[] | null {
  if (event.channel === 'pulse1' || event.channel === 'pulse2') {
    return pulseRegisters(event.channel, channels[event.channel], event.midiPitch)
  }
  if (event.channel === 'triangle') {
    const timer = timerForPitch(event.midiPitch, 32)
    if (!Number.isInteger(timer) || timer < 8 || timer > 0x7ff) return null
    return [
      { address: 0x4008, value: 0xff },
      { address: 0x400a, value: timer & 0xff },
      { address: 0x400b, value: 0xf8 | ((timer >> 8) & 0x07) },
    ]
  }
  return [
    {
      address: 0x400c,
      value: (channels.noise.envelope === 'constant' ? 0x30 : 0) |
        channels.noise.volume,
    },
    { address: 0x400e, value: 63 - event.midiPitch },
    { address: 0x400f, value: 0x08 },
  ]
}

function orderEvents(events: readonly CompiledAudioEvent[]): CompiledAudioEvent[] {
  const channelOrder = new Map(CHANNEL_ORDER.map((channel, index) => [channel, index]))
  return [...events].sort((left, right) => {
    if (left.frame !== right.frame) return left.frame < right.frame ? -1 : 1
    if (left.kind !== right.kind) return left.kind === 'noteOff' ? -1 : 1
    return channelOrder.get(left.channel)! - channelOrder.get(right.channel)!
  })
}

export function compileApuRegisterBatches(
  compilation: AudioCompilation,
  channels: NESChannelConfiguration,
): RegisterTranslationResult {
  if (!compilation.valid) {
    return { valid: false, batches: [], diagnostics: compilation.diagnostics }
  }
  const ordered = orderEvents(compilation.events)
  const batches: ApuRegisterBatch[] = []
  const diagnostics: AudioCompilationDiagnostic[] = []
  let enabledMask = 0

  for (let index = 0; index < ordered.length;) {
    const frame = ordered[index].frame
    const atFrame: CompiledAudioEvent[] = []
    while (index < ordered.length && ordered[index].frame === frame) {
      atFrame.push(ordered[index])
      index += 1
    }

    const writes: ApuRegisterWrite[] = []
    const noteOffs = atFrame.filter((event) => event.kind === 'noteOff')
    for (const event of noteOffs) enabledMask &= ~CHANNEL_BITS[event.channel]
    if (noteOffs.length > 0) writes.push({ address: 0x4015, value: enabledMask })

    for (const event of atFrame) {
      if (event.kind !== 'noteOn') continue
      const bit = CHANNEL_BITS[event.channel]
      if ((enabledMask & bit) === 0) {
        enabledMask |= bit
        writes.push({ address: 0x4015, value: enabledMask })
      }
      const registers = noteOnRegisters(event, channels)
      if (!registers) {
        diagnostics.push({
          code: 'INVALID_TIMER_VALUE',
          message: `MIDI pitch ${event.midiPitch} is outside the ${event.channel} timer range.`,
          entityIds: [event.noteId],
          channel: event.channel,
          tick: event.tick,
          frame: event.frame,
        })
      } else {
        writes.push(...registers)
      }
    }
    batches.push({ frame, writes })
  }

  if (diagnostics.length > 0) return { valid: false, batches: [], diagnostics }
  return { valid: true, batches, diagnostics: [] }
}
