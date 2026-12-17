import { NES } from 'jsnes'

const NTSC_CPU_CLOCK_NUMERATOR = 3_579_545n
const NTSC_VIDEO_RATE_NUMERATOR = 39_375_000n
const NTSC_VIDEO_RATE_DENOMINATOR = 655_171n

function assertFrame(frame) {
  if (!Number.isSafeInteger(frame) || frame < 0) {
    throw new RangeError('Frame must be a nonnegative safe integer')
  }
}

function assertCycle(cycle) {
  if (!Number.isSafeInteger(cycle) || cycle < 0) {
    throw new RangeError('CPU cycle must be a nonnegative safe integer')
  }
}

export function ntscFrameToCpuCycle(frame) {
  assertFrame(frame)
  const numerator =
    BigInt(frame) *
    NTSC_CPU_CLOCK_NUMERATOR *
    NTSC_VIDEO_RATE_DENOMINATOR
  const denominator = 2n * NTSC_VIDEO_RATE_NUMERATOR

  // Round each absolute frame boundary independently, with half ties later.
  return (2n * numerator + denominator) / (2n * denominator)
}

function assertPrivateApi(nes) {
  if (
    !nes.cpu ||
    !Number.isSafeInteger(nes.cpu.cycles) ||
    typeof nes.cpu.setIrqSource !== 'function' ||
    !nes.papu ||
    typeof nes.papu.writeReg !== 'function' ||
    typeof nes.papu.catchUp !== 'function' ||
    typeof nes.papu.flushAudioOutput !== 'function'
  ) {
    throw new Error('Unsupported JSNES private APU/CPU interface')
  }
}

export class HeadlessApu {
  constructor({ sampleRate = 48_000 } = {}) {
    if (!Number.isSafeInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000) {
      throw new RangeError('Sample rate must be an integer from 8000 through 192000 Hz')
    }

    this.sampleRate = sampleRate
    this.leftSamples = []
    this.rightSamples = []
    this.disposed = false
    this.eventTrace = []
    this.nes = new NES({
      emulateSound: true,
      sampleRate,
      onAudioSample: (left, right) => {
        this.leftSamples.push(left)
        this.rightSamples.push(right)
      },
    })
    assertPrivateApi(this.nes)
  }

  get cycle() {
    this.#assertActive()
    return this.nes.cpu.cycles
  }

  get hasRom() {
    this.#assertActive()
    return this.nes.mmap !== null
  }

  #assertActive() {
    if (this.disposed || !this.nes) {
      throw new Error('Headless APU has been disposed')
    }
  }

  writeRegister(address, value) {
    this.#assertActive()
    if (!Number.isSafeInteger(address) || address < 0x4000 || address > 0x4017) {
      throw new RangeError('APU register address must be in the range $4000-$4017')
    }
    if (!Number.isSafeInteger(value) || value < 0 || value > 0xff) {
      throw new RangeError('APU register value must be a byte')
    }
    this.nes.papu.writeReg(address, value)
  }

  writeRegisterAtFrame(frame, address, value) {
    const cycle = ntscFrameToCpuCycle(frame)
    if (cycle > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RangeError('Frame maps beyond the safe CPU-cycle range')
    }
    this.advanceToCycle(Number(cycle))
    this.writeRegister(address, value)
    this.eventTrace.push({ frame, cycle: Number(cycle), address, value })
  }

  advanceToFrame(frame) {
    const cycle = ntscFrameToCpuCycle(frame)
    if (cycle > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RangeError('Frame maps beyond the safe CPU-cycle range')
    }
    this.advanceToCycle(Number(cycle))
  }

  advanceToCycle(cycle) {
    this.#assertActive()
    assertCycle(cycle)
    if (cycle < this.nes.cpu.cycles) {
      throw new RangeError('CPU cycles cannot move backwards; reset before rewinding')
    }

    this.nes.cpu.cycles = cycle
    this.nes.papu.catchUp(cycle)
    this.nes.papu.flushAudioOutput()
  }

  drainSamples() {
    this.#assertActive()
    const left = Float32Array.from(this.leftSamples)
    const right = Float32Array.from(this.rightSamples)
    this.leftSamples.length = 0
    this.rightSamples.length = 0
    return { left, right }
  }

  inspectChannel(channel) {
    this.#assertActive()
    const channels = {
      pulse1: this.nes.papu.square1,
      pulse2: this.nes.papu.square2,
      triangle: this.nes.papu.triangle,
      noise: this.nes.papu.noise,
    }
    const state = channels[channel]
    if (!state) throw new RangeError(`Unknown channel: ${channel}`)

    return {
      enabled: state.isEnabled,
      lengthCounter: state.lengthCounter,
      timer: state.progTimerMax,
      ...(channel === 'pulse1' || channel === 'pulse2'
        ? { dutyMode: state.dutyMode, sampleValue: state.sampleValue }
        : {}),
      ...(channel === 'triangle'
        ? {
            linearCounter: state.linearCounter,
            triangleCounter: state.triangleCounter,
            sampleCondition: state.sampleCondition,
            sampleValue: state.sampleValue,
            mixedValue: this.nes.papu.triValue,
          }
        : {}),
      ...(channel === 'noise'
        ? {
            envelopeRate: state.envDecayRate,
            envelopeVolume: state.envVolume,
            envelopeCounter: state.envDecayCounter,
            envelopeReset: state.envReset,
            constantVolume: state.envDecayDisable,
            randomMode: state.randomMode,
            sampleValue: state.sampleValue,
          }
        : {}),
    }
  }

  pulseDutySteps(channel) {
    this.#assertActive()
    if (channel !== 'pulse1' && channel !== 'pulse2') {
      throw new RangeError(`Pulse duty is not available for channel: ${channel}`)
    }
    const square = channel === 'pulse1' ? this.nes.papu.square1 : this.nes.papu.square2
    return square.dutyLookup.slice(square.dutyMode * 8, square.dutyMode * 8 + 8)
  }

  reset() {
    this.#assertActive()
    this.leftSamples.length = 0
    this.rightSamples.length = 0
    this.eventTrace.length = 0
    this.nes.reset()
    assertPrivateApi(this.nes)
  }

  dispose() {
    if (this.disposed) return
    this.leftSamples.length = 0
    this.rightSamples.length = 0
    this.eventTrace.length = 0
    if (this.nes) {
      this.nes.opts.onAudioSample = null
    }
    this.nes = null
    this.disposed = true
  }
}
