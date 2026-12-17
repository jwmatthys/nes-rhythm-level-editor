import { NES } from 'jsnes'
import type { ChannelId } from '../domain/types'

const NTSC_CPU_CLOCK = 1_789_772.5
const NTSC_CPU_CLOCK_NUMERATOR = 3_579_545n
const NTSC_VIDEO_RATE_NUMERATOR = 39_375_000n
const NTSC_VIDEO_RATE_DENOMINATOR = 655_171n
const CHANNEL_IDS: readonly ChannelId[] = ['pulse1', 'pulse2', 'triangle', 'noise']

interface PrivateChannel {
  sampleValue: number
}

interface PrivateNoiseChannel extends PrivateChannel {
  accValue: number
  accCount: number
}

interface PrivateCpu {
  cycles: number
  setIrqSource: (source: number, active: boolean) => void
}

interface PrivatePapu {
  sampleTimerMax: number
  sample: () => void
  writeReg: (address: number, value: number) => void
  catchUp: (cycle: number) => void
  flushAudioOutput: () => void
  smpSquare1: number
  smpSquare2: number
  smpTriangle: number
  square1: PrivateChannel
  square2: PrivateChannel
  triangle: PrivateChannel
  noise: PrivateNoiseChannel
}

interface HeadlessNes extends NES {
  cpu: PrivateCpu
  papu: PrivatePapu
  opts: {
    onAudioSample: ((left: number, right: number) => void) | null
  }
  mmap: unknown | null
}

export interface StereoPcm {
  left: Float32Array
  right: Float32Array
}

export type ChannelAudibility = Readonly<Record<ChannelId, boolean>>

export interface ApuAdapter {
  readonly sampleRate: number
  readonly cycle: number
  readonly hasRom: boolean
  advanceToCycle(cycle: number): void
  advanceToFrame(frame: number): void
  writeRegister(address: number, value: number): void
  setChannelAudibility(audibility: ChannelAudibility): void
  drainSamples(): StereoPcm
  reset(): void
  dispose(): void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isChannel(value: unknown): value is PrivateChannel {
  return isRecord(value) && typeof value.sampleValue === 'number'
}

function isPrivatePapu(value: unknown): value is PrivatePapu {
  return isRecord(value) &&
    typeof value.sampleTimerMax === 'number' &&
    typeof value.sample === 'function' &&
    typeof value.writeReg === 'function' &&
    typeof value.catchUp === 'function' &&
    typeof value.flushAudioOutput === 'function' &&
    typeof value.smpSquare1 === 'number' &&
    typeof value.smpSquare2 === 'number' &&
    typeof value.smpTriangle === 'number' &&
    isChannel(value.square1) &&
    isChannel(value.square2) &&
    isChannel(value.triangle) &&
    isChannel(value.noise) &&
    isRecord(value.noise) &&
    typeof value.noise.accValue === 'number' &&
    typeof value.noise.accCount === 'number'
}

function isHeadlessNes(value: unknown): value is HeadlessNes {
  if (!isRecord(value) || !isRecord(value.cpu) || !isPrivatePapu(value.papu) ||
    !isRecord(value.opts)) return false
  return Number.isSafeInteger(value.cpu.cycles) &&
    typeof value.cpu.setIrqSource === 'function' &&
    Object.hasOwn(value.opts, 'onAudioSample') &&
    (value.opts.onAudioSample === null || typeof value.opts.onAudioSample === 'function') &&
    Object.hasOwn(value, 'mmap')
}

function assertHeadlessNes(value: unknown): asserts value is HeadlessNes {
  if (!isHeadlessNes(value)) {
    throw new Error('Unsupported JSNES 3.1.0 private APU/CPU interface')
  }
  if (value.mmap !== null) {
    throw new Error('Headless JSNES adapter must not have a ROM mapper')
  }
}

export function ntscFrameToCpuCycle(frame: number): number {
  if (!Number.isSafeInteger(frame) || frame < 0) {
    throw new RangeError('Frame must be a nonnegative safe integer')
  }
  const numerator = BigInt(frame) * NTSC_CPU_CLOCK_NUMERATOR * NTSC_VIDEO_RATE_DENOMINATOR
  const denominator = 2n * NTSC_VIDEO_RATE_NUMERATOR
  const cycle = (2n * numerator + denominator) / (2n * denominator)
  if (cycle > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Frame maps beyond the safe CPU-cycle range')
  }
  return Number(cycle)
}

export class JsnesApuAdapter implements ApuAdapter {
  readonly sampleRate: number
  #nes: HeadlessNes | null = null
  #left = new Float32Array(1024)
  #right = new Float32Array(1024)
  #sampleCount = 0
  #audibility: Record<ChannelId, boolean> = {
    pulse1: true,
    pulse2: true,
    triangle: true,
    noise: true,
  }
  #disposed = false

  constructor(sampleRate: number) {
    if (!Number.isSafeInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000) {
      throw new RangeError('Sample rate must be an integer from 8000 through 192000 Hz')
    }
    this.sampleRate = sampleRate
    const nes = new NES({
      emulateSound: true,
      sampleRate,
      onAudioSample: (left, right) => this.#capture(left, right),
    })
    assertHeadlessNes(nes)
    this.#nes = nes
    this.#configurePapu()
  }

  get cycle(): number {
    return this.#activeNes().cpu.cycles
  }

  get hasRom(): boolean {
    return this.#activeNes().mmap !== null
  }

  #activeNes(): HeadlessNes {
    if (this.#disposed || !this.#nes) {
      throw new Error('JSNES APU adapter has been disposed')
    }
    return this.#nes
  }

  #capture(left: number, right: number): void {
    const required = this.#sampleCount + 1
    if (required > this.#left.length) {
      const capacity = Math.max(required, this.#left.length * 2)
      const nextLeft = new Float32Array(capacity)
      const nextRight = new Float32Array(capacity)
      nextLeft.set(this.#left.subarray(0, this.#sampleCount))
      nextRight.set(this.#right.subarray(0, this.#sampleCount))
      this.#left = nextLeft
      this.#right = nextRight
    }
    this.#left[this.#sampleCount] = left
    this.#right[this.#sampleCount] = right
    this.#sampleCount = required
  }

  #configurePapu(): void {
    const papu = this.#activeNes().papu
    papu.sampleTimerMax = (1024 * NTSC_CPU_CLOCK) / this.sampleRate
    const originalSample = papu.sample
    papu.sample = () => {
      const mutePulse1 = !this.#audibility.pulse1
      const mutePulse2 = !this.#audibility.pulse2
      const muteTriangle = !this.#audibility.triangle
      const muteNoise = !this.#audibility.noise
      const pulse1Sample = papu.square1.sampleValue
      const pulse2Sample = papu.square2.sampleValue
      const triangleSample = papu.triangle.sampleValue
      const noiseAccumulator = papu.noise.accValue
      const noiseSampleCount = papu.noise.accCount
      if (mutePulse1) {
        papu.square1.sampleValue = 0
        papu.smpSquare1 = 0
      }
      if (mutePulse2) {
        papu.square2.sampleValue = 0
        papu.smpSquare2 = 0
      }
      if (muteTriangle) {
        papu.triangle.sampleValue = 0
        papu.smpTriangle = 0
      }
      if (muteNoise) papu.noise.accValue = 0
      try {
        originalSample.call(papu)
      } finally {
        if (mutePulse1) {
          papu.square1.sampleValue = pulse1Sample
        }
        if (mutePulse2) {
          papu.square2.sampleValue = pulse2Sample
        }
        if (muteTriangle) {
          papu.triangle.sampleValue = triangleSample
        }
        if (muteNoise) {
          const noiseAverage = noiseAccumulator === 0 || noiseSampleCount <= 0
            ? 0
            : Math.floor((noiseAccumulator << 4) / noiseSampleCount)
          papu.noise.accValue = noiseAverage >> 4
        }
      }
    }
  }

  advanceToCycle(cycle: number): void {
    const nes = this.#activeNes()
    if (!Number.isSafeInteger(cycle) || cycle < 0) {
      throw new RangeError('CPU cycle must be a nonnegative safe integer')
    }
    if (cycle < nes.cpu.cycles) {
      throw new RangeError('CPU cycles cannot move backwards; reset before rewinding')
    }
    nes.cpu.cycles = cycle
    nes.papu.catchUp(cycle)
    nes.papu.flushAudioOutput()
  }

  advanceToFrame(frame: number): void {
    this.advanceToCycle(ntscFrameToCpuCycle(frame))
  }

  writeRegister(address: number, value: number): void {
    const nes = this.#activeNes()
    const validAddress = (address >= 0x4000 && address <= 0x4013) ||
      address === 0x4015 || address === 0x4017
    if (!Number.isSafeInteger(address) || !validAddress) {
      throw new RangeError('Address is not a writable NES APU register')
    }
    if (!Number.isSafeInteger(value) || value < 0 || value > 0xff) {
      throw new RangeError('APU register value must be a byte')
    }
    nes.papu.writeReg(address, value)
  }

  setChannelAudibility(audibility: ChannelAudibility): void {
    this.#activeNes()
    for (const channel of CHANNEL_IDS) {
      if (typeof audibility[channel] !== 'boolean') {
        throw new TypeError(`Missing audibility state for ${channel}`)
      }
    }
    this.#audibility = { ...audibility }
  }

  drainSamples(): StereoPcm {
    this.#activeNes()
    const samples = {
      left: this.#left.slice(0, this.#sampleCount),
      right: this.#right.slice(0, this.#sampleCount),
    }
    this.#sampleCount = 0
    return samples
  }

  reset(): void {
    const nes = this.#activeNes()
    this.#sampleCount = 0
    this.#audibility = {
      pulse1: true,
      pulse2: true,
      triangle: true,
      noise: true,
    }
    nes.reset()
    assertHeadlessNes(nes)
    this.#configurePapu()
  }

  dispose(): void {
    if (this.#disposed) return
    if (this.#nes) this.#nes.opts.onAudioSample = null
    this.#nes = null
    this.#left = new Float32Array(0)
    this.#right = new Float32Array(0)
    this.#sampleCount = 0
    this.#disposed = true
  }
}
