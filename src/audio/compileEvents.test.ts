import { describe, expect, it } from 'vitest'
import type {
  NESChannelConfiguration,
  NormalizedNote,
  NormalizedScore,
} from '../domain/types'
import { ticksToNtscFrame } from '../domain/musicalTiming'
import { compileAudioEvents } from './compileEvents'
import { compileApuRegisterBatches } from './registerEvents'

const EMPTY_SCORE: NormalizedScore = {
  parts: [
    { id: 'pulse1-part', displayName: 'Pulse', percussion: false, notes: [] },
    { id: 'pulse2-part', displayName: 'Pulse 2', percussion: false, notes: [] },
    { id: 'triangle-part', displayName: 'Triangle', percussion: false, notes: [] },
    { id: 'noise-part', displayName: 'Percussion', percussion: true, notes: [] },
  ],
  timing: {
    bpm: 120,
    ticksPerQuarter: 96,
    durationTicks: 768,
    timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
  },
}

const CHANNELS: NESChannelConfiguration = {
  pulse1: { duty: 50, volume: 12, assignedPartId: 'pulse1-part' },
  pulse2: { duty: 25, volume: 8, assignedPartId: 'pulse2-part' },
  triangle: { assignedPartId: 'triangle-part' },
  noise: {
    volume: 10,
    burstFrames: 6,
    envelope: 'hardwareDecay',
    assignedPartId: 'noise-part',
  },
}

function makeInput(
  notes: Partial<Record<'pulse1' | 'pulse2' | 'triangle' | 'noise', readonly NormalizedNote[]>> = {},
  tempo = 120,
  durationTicks = 768,
) {
  const score: NormalizedScore = {
    ...EMPTY_SCORE,
    parts: EMPTY_SCORE.parts.map((part) => {
      const channel = part.id === 'pulse1-part' ? 'pulse1'
        : part.id === 'pulse2-part' ? 'pulse2'
          : part.id === 'triangle-part' ? 'triangle' : 'noise'
      return { ...part, notes: notes[channel] ?? [] }
    }),
    timing: { ...EMPTY_SCORE.timing, durationTicks },
  }
  return { score, tempo, channels: CHANNELS }
}

function note(
  id: string,
  sourcePartId: string,
  onsetTick: number,
  durationTicks: number,
  midiPitch: number,
): NormalizedNote {
  return { id, sourcePartId, onsetTick, durationTicks, midiPitch }
}

describe('musical audio event compilation', () => {
  it('projects absolute onsets and endings independently at the selected tempo', () => {
    const notes = [note('lead-1', 'pulse1-part', 96, 288, 69)]
    const at120 = compileAudioEvents(makeInput({ pulse1: notes }, 120))
    const at90 = compileAudioEvents(makeInput({ pulse1: notes }, 90))
    expect(at120.events.map(({ frame }) => frame)).toEqual([30n, 120n])
    expect(at90.events.map(({ frame }) => frame)).toEqual([40n, 160n])
  })

  it('restarts an active sustained note at the playhead with its original ending', () => {
    const result = compileAudioEvents(makeInput({
      pulse1: [note('sustain', 'pulse1-part', 96, 384, 69)],
    }), 192)
    expect(result.valid).toBe(true)
    expect(result.durationFrames).toBe(180n)
    expect(result.events.map(({ frame, kind, tick, noteId }) =>
      [frame, kind, tick, noteId],
    )).toEqual([
      [0n, 'noteOn', 192, 'sustain'],
      [90n, 'noteOff', 480, 'sustain'],
    ])
  })

  it('starts in a rest without replaying prior notes', () => {
    const result = compileAudioEvents(makeInput({
      pulse1: [
        note('prior', 'pulse1-part', 0, 48, 60),
        note('next', 'pulse1-part', 288, 96, 62),
      ],
    }), 192)
    expect(result.valid).toBe(true)
    expect(result.events.map(({ frame, kind, noteId }) => [frame, kind, noteId])).toEqual([
      [30n, 'noteOn', 'next'],
      [60n, 'noteOff', 'next'],
    ])
  })

  it('restarts an active noise burst only for its remaining frames', () => {
    const result = compileAudioEvents(makeInput({
      noise: [note('burst', 'noise-part', 0, 24, 48)],
    }), 12)
    expect(result.valid).toBe(true)
    expect(result.events.map(({ frame, kind, noteId }) => [frame, kind, noteId])).toEqual([
      [0n, 'noteOn', 'burst'],
      [2n, 'noteOff', 'burst'],
    ])
  })

  it('starts a note exactly at the seek tick without synthesizing a duplicate attack', () => {
    const result = compileAudioEvents(makeInput({
      pulse1: [note('onset', 'pulse1-part', 96, 96, 69)],
    }), 96)
    expect(result.events.map(({ frame, kind, noteId }) => [frame, kind, noteId])).toEqual([
      [0n, 'noteOn', 'onset'],
      [30n, 'noteOff', 'onset'],
    ])
  })

  it('does not restart a note at its exact ending tick', () => {
    const result = compileAudioEvents(makeInput({
      triangle: [note('ended', 'triangle-part', 96, 96, 48)],
    }), 192)
    expect(result.events.map(({ frame, kind, noteId }) => [frame, kind, noteId])).toEqual([
      [0n, 'noteOff', 'ended'],
    ])
  })

  it('gives a same-channel note at an exact boundary a fresh attack', () => {
    const result = compileAudioEvents(makeInput({
      pulse1: [
        note('first', 'pulse1-part', 96, 96, 60),
        note('second', 'pulse1-part', 192, 96, 62),
      ],
    }), 192)
    expect(result.events.map(({ frame, kind, noteId }) => [frame, kind, noteId])).toEqual([
      [0n, 'noteOn', 'second'],
      [30n, 'noteOff', 'second'],
    ])
  })

  it('restarts sustained notes on every active channel at one shared frame origin', () => {
    const result = compileAudioEvents(makeInput({
      pulse1: [note('p1', 'pulse1-part', 96, 384, 60)],
      pulse2: [note('p2', 'pulse2-part', 96, 384, 62)],
      triangle: [note('triangle', 'triangle-part', 96, 384, 48)],
      noise: [note('noise', 'noise-part', 288, 24, 48)],
    }), 300)
    expect(result.valid).toBe(true)
    expect(result.events.filter(({ kind }) => kind === 'noteOn').map(({ frame, channel, noteId }) =>
      [frame, channel, noteId],
    )).toEqual([
      [0n, 'pulse1', 'p1'],
      [0n, 'pulse2', 'p2'],
      [0n, 'triangle', 'triangle'],
      [0n, 'noise', 'noise'],
    ])
    expect(result.events.filter(({ kind }) => kind === 'noteOff').map(({ frame, channel }) =>
      [frame, channel],
    )).toEqual([
      [2n, 'noise'],
      [56n, 'pulse1'],
      [56n, 'pulse2'],
      [56n, 'triangle'],
    ])
  })

  it('restarts an active noise burst with its hardware envelope and no stale retrigger termination', () => {
    const result = compileAudioEvents(makeInput({
      noise: [
        note('burst-1', 'noise-part', 0, 12, 48),
        note('burst-2', 'noise-part', 12, 24, 55),
      ],
    }), 6)
    expect(result.events.map(({ frame, kind, noteId }) => [frame, kind, noteId])).toEqual([
      [0n, 'noteOn', 'burst-1'],
      [2n, 'noteOn', 'burst-2'],
      [8n, 'noteOff', 'burst-2'],
    ])
    const registers = compileApuRegisterBatches(result, CHANNELS)
    expect(registers.valid).toBe(true)
    expect(registers.batches[0].writes).toContainEqual({ address: 0x400c, value: 10 })
    expect(registers.batches[0].writes).toContainEqual({ address: 0x400e, value: 15 })
    expect(registers.batches[0].writes).toContainEqual({ address: 0x400f, value: 0x08 })
  })

  it('preserves independent absolute-frame projections for future events after seeking', () => {
    const startTick = 97
    const eventTick = 144
    const result = compileAudioEvents(makeInput({
      pulse2: [note('future', 'pulse2-part', eventTick, 96, 62)],
    }), startTick)
    expect(result.valid).toBe(true)
    expect(result.events[0].frame).toBe(
      ticksToNtscFrame(eventTick, 120) - ticksToNtscFrame(startTick, 120),
    )
  })

  it('rejects invalid playback ticks', () => {
    expect(compileAudioEvents(makeInput(), -1).diagnostics[0].code)
      .toBe('INVALID_START_TICK')
    expect(compileAudioEvents(makeInput(), 769).diagnostics[0].code)
      .toBe('INVALID_START_TICK')
  })

  it('applies half-frame rounding toward the later frame', () => {
    const notes = [note('half', 'pulse1-part', 655_171, 96, 60)]
    const result = compileAudioEvents(makeInput({ pulse1: notes }, 30, 655_267))
    expect(result.valid).toBe(true)
    expect(result.events[0]).toMatchObject({ kind: 'noteOn', frame: 820_313n })
  })

  it('keeps empty channels silent and orders simultaneous channel events deterministically', () => {
    const result = compileAudioEvents(makeInput({
      pulse2: [note('second', 'pulse2-part', 96, 96, 60)],
      noise: [note('drum', 'noise-part', 96, 24, 48)],
    }))
    expect(result.valid).toBe(true)
    expect(result.events.map(({ channel, kind, frame }) => [frame, channel, kind])).toEqual([
      [30n, 'pulse2', 'noteOn'],
      [30n, 'noise', 'noteOn'],
      [36n, 'noise', 'noteOff'],
      [60n, 'pulse2', 'noteOff'],
    ])
    expect(result.durationFrames).toBe(240n)
  })

  it('restarts adjacent repeated notes without a same-frame note-off', () => {
    const result = compileAudioEvents(makeInput({
      pulse1: [
        note('repeat-a', 'pulse1-part', 0, 48, 69),
        note('repeat-b', 'pulse1-part', 48, 48, 69),
      ],
    }))
    expect(result.events.map(({ frame, kind, noteId }) => [frame, kind, noteId])).toEqual([
      [0n, 'noteOn', 'repeat-a'],
      [15n, 'noteOn', 'repeat-b'],
      [30n, 'noteOff', 'repeat-b'],
    ])
  })

  it('preserves long sustained notes and independently projected note-off frames', () => {
    const result = compileAudioEvents(makeInput({
      triangle: [note('sustain', 'triangle-part', 96, 384, 48)],
    }, 90))
    expect(result.events.map(({ frame, kind }) => [frame, kind])).toEqual([
      [40n, 'noteOn'],
      [200n, 'noteOff'],
    ])
  })

  it('reports invalid durations and subframe notes rather than dropping them', () => {
    const invalid = compileAudioEvents(makeInput({
      pulse1: [note('invalid', 'pulse1-part', 0, 0, 60)],
    }))
    expect(invalid.valid).toBe(false)
    expect(invalid.diagnostics[0].sourceCode).toBe('INVALID_DURATION')

    const subframe = compileAudioEvents(makeInput({
      pulse1: [note('too-short', 'pulse1-part', 0, 1, 60)],
    }, 240, 12))
    expect(subframe.diagnostics[0]).toMatchObject({
      code: 'UNREPRESENTABLE_NOTE_DURATION',
      entityIds: ['too-short'],
    })
  })

  it('plays notes adjacent when a rest disappears after frame quantization', () => {
    const result = compileAudioEvents(makeInput({
      pulse1: [
        note('first', 'pulse1-part', 1, 4, 60),
        note('second', 'pulse1-part', 6, 4, 62),
      ],
    }, 240, 12))
    expect(result.valid).toBe(true)
    expect(result.events.map(({ frame, kind, noteId }) => [frame, kind, noteId])).toEqual([
      [0n, 'noteOn', 'first'],
      [1n, 'noteOn', 'second'],
      [2n, 'noteOff', 'second'],
    ])
  })

  it('preserves a rest when it spans at least one frame', () => {
    const result = compileAudioEvents(makeInput({
      pulse1: [
        note('first', 'pulse1-part', 0, 93, 60),
        note('second', 'pulse1-part', 96, 93, 60),
      ],
    }))
    expect(result.valid).toBe(true)
    expect(result.events.map(({ frame, kind, noteId }) => [frame, kind, noteId])).toEqual([
      [0n, 'noteOn', 'first'],
      [29n, 'noteOff', 'first'],
      [30n, 'noteOn', 'second'],
      [59n, 'noteOff', 'second'],
    ])
  })

  it('preserves seven-tick gaps between repeated notes at the fastest tempo', () => {
    const result = compileAudioEvents(makeInput({
      pulse1: [
        note('first', 'pulse1-part', 0, 89, 60),
        note('second', 'pulse1-part', 96, 89, 60),
        note('third', 'pulse1-part', 192, 89, 60),
      ],
    }, 240))
    expect(result.valid).toBe(true)
    expect(result.events.map(({ frame, kind, noteId }) => [frame, kind, noteId])).toEqual([
      [0n, 'noteOn', 'first'],
      [14n, 'noteOff', 'first'],
      [15n, 'noteOn', 'second'],
      [29n, 'noteOff', 'second'],
      [30n, 'noteOn', 'third'],
      [44n, 'noteOff', 'third'],
    ])
  })

  it('allows percussion retriggers to supersede an earlier burst termination', () => {
    const result = compileAudioEvents(makeInput({
      noise: [
        note('burst-1', 'noise-part', 0, 18, 48),
        note('burst-2', 'noise-part', 18, 18, 63),
      ],
    }))
    expect(result.events.map(({ frame, kind, noteId }) => [frame, kind, noteId])).toEqual([
      [0n, 'noteOn', 'burst-1'],
      [6n, 'noteOn', 'burst-2'],
      [12n, 'noteOff', 'burst-2'],
    ])
  })

  it('rejects frame overflow with a structured error', () => {
    const result = compileAudioEvents(makeInput({}, 30, Number.MAX_SAFE_INTEGER))
    expect(result.diagnostics[0].code).toBe('FRAME_OVERFLOW')
  })

  it('translates pulse, triangle, and noise events into ordered register writes', () => {
    const input = makeInput({
      pulse1: [note('p', 'pulse1-part', 0, 96, 69)],
      triangle: [note('t', 'triangle-part', 0, 96, 48)],
      noise: [note('n', 'noise-part', 0, 24, 48)],
    })
    const result = compileAudioEvents(input)
    const translated = compileApuRegisterBatches(result, CHANNELS)
    expect(translated.valid).toBe(true)
    const first = translated.batches[0]
    expect(first.writes).toEqual([
      { address: 0x4015, value: 0x01 },
      { address: 0x4000, value: 0xbC },
      { address: 0x4001, value: 0x08 },
      { address: 0x4002, value: 0xfd },
      { address: 0x4003, value: 0xf8 },
      { address: 0x4015, value: 0x05 },
      { address: 0x4008, value: 0xff },
      { address: 0x400a, value: 0xab },
      { address: 0x400b, value: 0xf9 },
      { address: 0x4015, value: 0x0d },
      { address: 0x400c, value: 10 },
      { address: 0x400e, value: 15 },
      { address: 0x400f, value: 0x08 },
    ])
  })

  it('maps every noise pitch to its corresponding NTSC period index', () => {
    const noiseNotes = Array.from({ length: 16 }, (_, index) =>
      note(`n${index}`, 'noise-part', index * 96, 24, 48 + index),
    )
    const input = makeInput({ noise: noiseNotes }, 30, 2_000)
    const compilation = compileAudioEvents(input)
    const translated = compileApuRegisterBatches(compilation, CHANNELS)
    const periods = translated.batches.flatMap(({ writes }) =>
      writes.filter(({ address }) => address === 0x400e).map(({ value }) => value),
    )
    expect(periods).toEqual(Array.from({ length: 16 }, (_, index) => 15 - index))
  })
})
