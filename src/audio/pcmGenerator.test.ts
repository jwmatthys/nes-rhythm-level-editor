import { describe, expect, it } from 'vitest'
import type {
  ChannelId,
  NESChannelConfiguration,
  NormalizedNote,
  NormalizedScore,
} from '../domain/types'
import { compileAudioEvents } from './compileEvents'
import { JsnesApuAdapter, ntscFrameToCpuCycle } from './jsnesApu'
import { PcmGenerator } from './pcmGenerator'

const NOTES: Readonly<Record<ChannelId, readonly NormalizedNote[]>> = {
  pulse1: [{ id: 'p1', sourcePartId: 'p1', onsetTick: 0, durationTicks: 384, midiPitch: 69 }],
  pulse2: [{ id: 'p2', sourcePartId: 'p2', onsetTick: 0, durationTicks: 384, midiPitch: 65 }],
  triangle: [{ id: 'triangle', sourcePartId: 'triangle', onsetTick: 0, durationTicks: 384, midiPitch: 48 }],
  noise: [{ id: 'noise', sourcePartId: 'noise', onsetTick: 0, durationTicks: 24, midiPitch: 48 }],
}

const CHANNELS: NESChannelConfiguration = {
  pulse1: { duty: 50, volume: 12, assignedPartId: 'p1' },
  pulse2: { duty: 25, volume: 10, assignedPartId: 'p2' },
  triangle: { assignedPartId: 'triangle' },
  noise: { volume: 10, burstFrames: 6, envelope: 'hardwareDecay', assignedPartId: 'noise' },
}

function createInput(channels = CHANNELS, notes = NOTES, tempo = 120, durationTicks = 768) {
  const parts: NormalizedScore['parts'] = [
    { id: 'p1', displayName: 'Pulse 1', percussion: false, notes: notes.pulse1 },
    { id: 'p2', displayName: 'Pulse 2', percussion: false, notes: notes.pulse2 },
    { id: 'triangle', displayName: 'Triangle', percussion: false, notes: notes.triangle },
    { id: 'noise', displayName: 'Percussion', percussion: true, notes: notes.noise },
  ]
  const score: NormalizedScore = {
    parts,
    timing: {
      bpm: 120,
      ticksPerQuarter: 96,
      durationTicks,
      timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
    },
  }
  return { score, tempo, channels }
}

function render(
  input = createInput(),
  sampleRate = 48_000,
  framesPerBlock = 3,
  audibility?: Readonly<Record<ChannelId, boolean>>,
): { left: Float32Array; right: Float32Array } {
  const compilation = compileAudioEvents(input)
  if (!compilation.valid) throw new Error(compilation.diagnostics.map(({ message }) => message).join('; '))
  const adapter = new JsnesApuAdapter(sampleRate)
  const generator = new PcmGenerator(compilation, input.channels, sampleRate, () => adapter)
  try {
    if (audibility) generator.setChannelAudibility(audibility)
    const leftBlocks: Float32Array[] = []
    const rightBlocks: Float32Array[] = []
    let completed = false
    for (let count = 0; count < 10_000; count += 1) {
      const block = generator.generateBlock(framesPerBlock)
      if (block === null) break
      leftBlocks.push(block.left)
      rightBlocks.push(block.right)
      if (block.complete) {
        completed = true
        break
      }
    }
    if (!completed) throw new Error('PCM generator did not reach natural completion')
    const length = leftBlocks.reduce((sum, block) => sum + block.length, 0)
    const left = new Float32Array(length)
    const right = new Float32Array(length)
    let offset = 0
    for (let index = 0; index < leftBlocks.length; index += 1) {
      left.set(leftBlocks[index], offset)
      right.set(rightBlocks[index], offset)
      offset += leftBlocks[index].length
    }
    return { left, right }
  } finally {
    generator.dispose()
  }
}

function frequency(signal: Float32Array, sampleRate: number): number {
  const start = Math.floor(sampleRate * 0.1)
  const end = Math.floor(sampleRate * 0.4)
  let crossings = 0
  for (let index = start + 1; index < end; index += 1) {
    if (signal[index - 1] <= 0 && signal[index] > 0) crossings += 1
  }
  return crossings / ((end - start) / sampleRate)
}

function rms(signal: Float32Array): number {
  let sum = 0
  for (const sample of signal) sum += sample * sample
  return Math.sqrt(sum / signal.length)
}

describe('JSNES PCM generation', () => {
  it('initializes without a ROM and resets to the same cycle-zero state', () => {
    const apu = new JsnesApuAdapter(48_000)
    try {
      expect(apu.hasRom).toBe(false)
      expect(apu.cycle).toBe(0)
      apu.advanceToFrame(60)
      expect(apu.cycle).toBe(Number(ntscFrameToCpuCycle(60)))
      apu.reset()
      expect(apu.cycle).toBe(0)
      expect(apu.hasRom).toBe(false)
    } finally {
      apu.dispose()
    }
  })

  it('uses the requested output sample rate and rejects invalid rates', () => {
    expect(() => new JsnesApuAdapter(7_999)).toThrow(/sample rate/i)
    for (const sampleRate of [32_000, 44_100, 48_000]) {
      const adapter = new JsnesApuAdapter(sampleRate)
      try {
        expect(adapter.sampleRate).toBe(sampleRate)
      } finally {
        adapter.dispose()
      }
    }
  })

  it('keeps long-run PCM sample counts within one sample of exact NTSC timing', () => {
    for (const sampleRate of [44_100, 48_000]) {
      const apu = new JsnesApuAdapter(sampleRate)
      try {
        apu.advanceToFrame(600)
        const samples = apu.drainSamples()
        const expected = Math.round(
          ntscFrameToCpuCycle(600) * sampleRate / 1_789_772.5,
        )
        expect(Math.abs(samples.left.length - expected)).toBeLessThanOrEqual(1)
        expect(samples.right.length).toBe(samples.left.length)
      } finally {
        apu.dispose()
      }
    }
  })

  it('preserves identical stereo PCM across block boundaries and reset', () => {
    const input = createInput()
    const chunked = render(input, 48_000, 3)
    const contiguous = render(input, 48_000, 240)
    expect(chunked.left).toEqual(contiguous.left)
    expect(chunked.right).toEqual(contiguous.right)

    const compilation = compileAudioEvents(input)
    const generator = new PcmGenerator(compilation, input.channels, 44_100)
    try {
      const first = generator.generateBlock(240)
      generator.reset()
      const afterReset = generator.generateBlock(240)
      expect(afterReset).toEqual(first)
    } finally {
      generator.dispose()
    }
  })

  it('generates the expected pulse and triangle frequencies', () => {
    const durationTicks = 768
    const pulseInput = createInput(CHANNELS, {
      ...NOTES,
      pulse2: [],
      triangle: [],
      noise: [],
    }, 120, durationTicks)
    const triangleInput = createInput(CHANNELS, {
      ...NOTES,
      pulse1: [],
      pulse2: [],
      triangle: [{ ...NOTES.triangle[0], midiPitch: 69 }],
      noise: [],
    }, 120, durationTicks)
    const pulse = render(pulseInput, 48_000, 240).left
    const triangle = render(triangleInput, 48_000, 240).left
    expect(Math.abs(frequency(pulse, 48_000) - 440)).toBeLessThan(8)
    expect(Math.abs(frequency(triangle, 48_000) - 440)).toBeLessThan(8)
    expect(rms(pulse)).toBeGreaterThan(0)
    expect(rms(triangle)).toBeGreaterThan(0)
  })

  it('gates each channel before nonlinear mixing without changing other channels', () => {
    const fullInput = createInput()
    const fullCompilation = compileAudioEvents(fullInput)
    expect(fullCompilation.valid).toBe(true)

    for (const mutedChannel of ['pulse1', 'pulse2', 'triangle', 'noise'] as const) {
      const emptyNotes: Record<ChannelId, readonly NormalizedNote[]> = {
        pulse1: [],
        pulse2: [],
        triangle: [],
        noise: [],
      }
      const onlyNotes = { ...emptyNotes, [mutedChannel]: NOTES[mutedChannel] }
      const isolatedInput = createInput(CHANNELS, onlyNotes)
      const gated = render(isolatedInput, 48_000, 3, {
        pulse1: mutedChannel !== 'pulse1',
        pulse2: mutedChannel !== 'pulse2',
        triangle: mutedChannel !== 'triangle',
        noise: mutedChannel !== 'noise',
      })
      const baselineChannels: NESChannelConfiguration = {
        pulse1: {
          ...CHANNELS.pulse1,
          assignedPartId: mutedChannel === 'pulse1' ? null : CHANNELS.pulse1.assignedPartId,
        },
        pulse2: {
          ...CHANNELS.pulse2,
          assignedPartId: mutedChannel === 'pulse2' ? null : CHANNELS.pulse2.assignedPartId,
        },
        triangle: {
          assignedPartId: mutedChannel === 'triangle' ? null : CHANNELS.triangle.assignedPartId,
        },
        noise: {
          ...CHANNELS.noise,
          assignedPartId: mutedChannel === 'noise' ? null : CHANNELS.noise.assignedPartId,
        },
      }
      const baseline = render(createInput(baselineChannels, onlyNotes), 48_000, 3)
      expect(gated.left, `muted ${mutedChannel} left`).toEqual(baseline.left)
      expect(gated.right, `muted ${mutedChannel} right`).toEqual(baseline.right)

      const audible = render(isolatedInput, 48_000, 3, {
        pulse1: mutedChannel === 'pulse1',
        pulse2: mutedChannel === 'pulse2',
        triangle: mutedChannel === 'triangle',
        noise: mutedChannel === 'noise',
      })
      expect(rms(audible.left), `${mutedChannel} remains audible when enabled`).toBeGreaterThan(0)
    }
  })

  it('continues advancing muted channels so they resume producing audio', () => {
    const channelCases = [
      {
        channel: 'pulse1' as const,
        enableMask: 0x01,
        writes: [
          [0x4000, 0xbf],
          [0x4002, 0xfd],
          [0x4003, 0x08],
        ],
      },
      {
        channel: 'noise' as const,
        enableMask: 0x08,
        writes: [
          [0x400c, 0x3f],
          [0x400e, 0x0f],
          [0x400f, 0x08],
        ],
      },
    ] as const

    for (const { channel, enableMask, writes } of channelCases) {
      const toggled = new JsnesApuAdapter(48_000)
      try {
        toggled.writeRegister(0x4015, enableMask)
        for (const [address, value] of writes) toggled.writeRegister(address, value)
        toggled.setChannelAudibility({
          pulse1: channel !== 'pulse1',
          pulse2: true,
          triangle: true,
          noise: channel !== 'noise',
        })

        toggled.advanceToFrame(60)
        toggled.drainSamples()
        toggled.setChannelAudibility({
          pulse1: true,
          pulse2: true,
          triangle: true,
          noise: true,
        })
        toggled.advanceToFrame(120)

        const resumed = toggled.drainSamples()
        if (channel === 'pulse1') {
          expect(Math.abs(frequency(resumed.left, 48_000) - 440)).toBeLessThan(8)
        } else {
          expect(rms(resumed.left)).toBeGreaterThan(0)
        }
      } finally {
        toggled.dispose()
      }
    }
  })

  it('preserves the noise channel event stream when its output is gated', () => {
    const emptyNotes: Record<ChannelId, readonly NormalizedNote[]> = {
      pulse1: [],
      pulse2: [],
      triangle: [],
      noise: [],
    }
    const notes = { ...emptyNotes, noise: NOTES.noise }
    const input = createInput(CHANNELS, notes)
    const compilation = compileAudioEvents(input)
    const gated = render(input, 44_100, 3, {
      pulse1: false,
      pulse2: false,
      triangle: false,
      noise: false,
    })
    const audibleWithoutNoise = render(createInput({
      ...CHANNELS,
      noise: { ...CHANNELS.noise, assignedPartId: null },
    }, notes), 44_100, 3)
    expect(compilation.events.filter(({ channel }) => channel === 'noise').length).toBe(2)
    expect(gated.left).toEqual(audibleWithoutNoise.left)
  })
})
