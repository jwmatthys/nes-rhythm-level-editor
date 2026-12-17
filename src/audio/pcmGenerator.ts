import { compileApuRegisterBatches } from './registerEvents'
import type { ApuRegisterBatch } from './registerEvents'
import { JsnesApuAdapter } from './jsnesApu'
import type { ApuAdapter, ChannelAudibility, StereoPcm } from './jsnesApu'
import type { NESChannelConfiguration } from '../domain/types'
import type {
  AudioCompilation,
  AudioCompilationDiagnostic,
} from './compileEvents'

export interface GeneratedPcmBlock extends StereoPcm {
  startFrame: number
  endFrame: number
  complete: boolean
}

export type ApuAdapterFactory = (sampleRate: number) => ApuAdapter

export interface PcmBlockSource {
  readonly sampleRate: number
  generateBlock(frameCount?: number): GeneratedPcmBlock | null
  setChannelAudibility(audibility: ChannelAudibility): void
  reset(): void
  dispose(): void
}

export class AudioGenerationError extends Error {
  readonly diagnostics: readonly AudioCompilationDiagnostic[]

  constructor(
    message: string,
    diagnostics: readonly AudioCompilationDiagnostic[] = [],
  ) {
    super(message)
    this.name = 'AudioGenerationError'
    this.diagnostics = diagnostics
  }
}

export class PcmGenerator {
  readonly sampleRate: number
  readonly durationFrames: number
  #apu: ApuAdapter | null
  #batches: readonly ApuRegisterBatch[]
  #batchIndex = 0
  #frameCursor = 0
  #disposed = false

  constructor(
    compilation: AudioCompilation,
    channels: NESChannelConfiguration,
    sampleRate: number,
    adapterFactory: ApuAdapterFactory = (rate) => new JsnesApuAdapter(rate),
  ) {
    if (!compilation.valid || compilation.durationFrames === null) {
      throw new AudioGenerationError(
        'Cannot generate PCM from an invalid audio compilation.',
        compilation.diagnostics,
      )
    }
    if (compilation.durationFrames > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RangeError('Audio duration exceeds the safe frame range')
    }
    if (!Number.isSafeInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000) {
      throw new RangeError('Sample rate must be an integer from 8000 through 192000 Hz')
    }
    const translated = compileApuRegisterBatches(
      compilation,
      channels,
    )
    if (!translated.valid) {
      throw new AudioGenerationError(
        'Audio events could not be translated to APU registers.',
        translated.diagnostics,
      )
    }
    this.sampleRate = sampleRate
    this.durationFrames = Number(compilation.durationFrames)
    this.#batches = translated.batches
    this.#apu = adapterFactory(sampleRate)
  }

  #activeApu(): ApuAdapter {
    if (this.#disposed || !this.#apu) {
      throw new Error('PCM generator has been disposed')
    }
    return this.#apu
  }

  setChannelAudibility(audibility: ChannelAudibility): void {
    this.#activeApu().setChannelAudibility(audibility)
  }

  #applyBatch(batch: ApuRegisterBatch): void {
    const apu = this.#activeApu()
    apu.advanceToFrame(Number(batch.frame))
    for (const write of batch.writes) apu.writeRegister(write.address, write.value)
  }

  generateBlock(frameCount = 3): GeneratedPcmBlock | null {
    const apu = this.#activeApu()
    if (!Number.isSafeInteger(frameCount) || frameCount <= 0) {
      throw new RangeError('PCM block size must be a positive integer number of frames')
    }
    if (this.#frameCursor >= this.durationFrames) return null

    const startFrame = this.#frameCursor
    const endFrame = Math.min(startFrame + frameCount, this.durationFrames)
    while (
      this.#batchIndex < this.#batches.length &&
      this.#batches[this.#batchIndex].frame < BigInt(endFrame)
    ) {
      const batch = this.#batches[this.#batchIndex]
      if (batch.frame < BigInt(startFrame)) {
        throw new Error('Compiled APU event precedes the PCM generation cursor')
      }
      this.#applyBatch(batch)
      this.#batchIndex += 1
    }
    apu.advanceToFrame(endFrame)
    this.#frameCursor = endFrame

    const complete = endFrame === this.durationFrames
    if (complete) {
      while (
        this.#batchIndex < this.#batches.length &&
        this.#batches[this.#batchIndex].frame <= BigInt(endFrame)
      ) {
        this.#applyBatch(this.#batches[this.#batchIndex])
        this.#batchIndex += 1
      }
    }

    const samples = apu.drainSamples()
    if (samples.left.length !== samples.right.length) {
      throw new Error('JSNES returned mismatched stereo sample counts')
    }
    return { ...samples, startFrame, endFrame, complete }
  }

  reset(): void {
    this.#activeApu().reset()
    this.#batchIndex = 0
    this.#frameCursor = 0
  }

  dispose(): void {
    if (this.#disposed) return
    this.#apu?.dispose()
    this.#apu = null
    this.#batches = []
    this.#batchIndex = 0
    this.#frameCursor = 0
    this.#disposed = true
  }
}
