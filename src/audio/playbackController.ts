import { isValidTick } from '../domain/musicalTiming'
import type { NESChannelConfiguration, NormalizedScore } from '../domain/types'
import { compileAudioEvents } from './compileEvents'
import type { ChannelAudibility } from './jsnesApu'
import { AudioGenerationError, PcmGenerator } from './pcmGenerator'
import type { PcmBlockSource } from './pcmGenerator'
import { AudioSchedulerError, WebAudioScheduler } from './webAudioScheduler'
import type {
  AudioContextPort,
  WebAudioSchedulerOptions,
} from './webAudioScheduler'

export interface PlaybackSnapshot {
  score: NormalizedScore
  tempo: number
  channels: NESChannelConfiguration
  audibility?: ChannelAudibility
}

export type PlaybackState = 'stopped' | 'starting' | 'playing' | 'stopping'

export type PlaybackNotice =
  | { severity: 'info'; message: string }
  | { severity: 'error'; message: string; code: string }

export type PlaybackErrorCode =
  | 'INVALID_COMPOSITION'
  | 'INVALID_START_TICK'
  | 'INVALID_SEEK_TICK'
  | 'AUDIO_UNSUPPORTED'
  | 'AUDIO_CONTEXT_CREATE_FAILED'
  | 'AUDIO_CONTEXT_RESUME_FAILED'
  | 'AUDIO_CONTEXT_SUSPENDED'
  | 'AUDIO_CONTEXT_CLOSED'
  | 'AUDIO_CLOCK_INVALID'
  | 'COMPILATION_FAILED'
  | 'PCM_GENERATION_FAILED'
  | 'AUDIO_SCHEDULER_FAILED'
  | 'AUDIO_CLEANUP_FAILED'

export class PlaybackError extends Error {
  readonly code: PlaybackErrorCode
  readonly causeValue: unknown

  constructor(code: PlaybackErrorCode, message: string, causeValue?: unknown) {
    super(message)
    this.name = 'PlaybackError'
    this.code = code
    this.causeValue = causeValue
  }
}

export interface PlaybackAudioContext extends AudioContextPort {
  resume(): Promise<void>
  close(): Promise<void>
}

export interface AnimationFrameDriver {
  request(callback: FrameRequestCallback): number
  cancel(handle: number): void
}

export interface PlaybackControllerOptions {
  audioContextFactory?: () => PlaybackAudioContext
  generatorFactory?: (
    compilation: ReturnType<typeof compileAudioEvents>,
    channels: NESChannelConfiguration,
    sampleRate: number,
  ) => PcmBlockSource
  animationFrames?: AnimationFrameDriver
  schedulerOptions?: Omit<WebAudioSchedulerOptions, 'onError' | 'outputNode'>
  onPosition: (tick: number) => void
  onStateChange: (state: PlaybackState) => void
  onNotice: (notice: PlaybackNotice) => void
}

const DEFAULT_ANIMATION_FRAMES: AnimationFrameDriver = {
  request: (callback) => globalThis.requestAnimationFrame(callback),
  cancel: (handle) => globalThis.cancelAnimationFrame(handle),
}
const VOLUME_RAMP_SECONDS = 0.02

function createBrowserAudioContext(): PlaybackAudioContext {
  if (typeof globalThis.AudioContext !== 'function') {
    throw new PlaybackError(
      'AUDIO_UNSUPPORTED',
      'This environment does not support Web Audio playback.',
    )
  }
  return new globalThis.AudioContext()
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function compilationMessage(error: AudioGenerationError): string {
  const details = error.diagnostics.map(({ message }) => message)
  return details.length > 0 ? details.join(' ') : error.message
}

export class PlaybackController {
  #options: PlaybackControllerOptions
  #state: PlaybackState = 'stopped'
  #generation = 0
  #context: PlaybackAudioContext | null = null
  #masterGain: GainNode | null = null
  #masterVolume = 100
  #volumeRamp = { start: 1, target: 1, startTime: 0, endTime: 0 }
  #generator: PcmBlockSource | null = null
  #scheduler: WebAudioScheduler | null = null
  #snapshot: PlaybackSnapshot | null = null
  #startingTick: number | null = null
  #originTick: number | null = null
  #playbackStartTime: number | null = null
  #durationTicks = 0
  #tempo = 120
  #audibility: ChannelAudibility = {
    pulse1: true,
    pulse2: true,
    triangle: true,
    noise: true,
  }
  #lastPositionTick: number | null = null
  #animationFrame: number | null = null
  #disposed = false
  #closingContexts = new WeakSet<object>()

  constructor(options: PlaybackControllerOptions) {
    this.#options = options
  }

  get state(): PlaybackState {
    return this.#state
  }

  setMasterVolume(volume: number): void {
    if (!Number.isInteger(volume) || volume < 0 || volume > 100) {
      throw new RangeError('Master volume must be an integer from 0 to 100')
    }
    if (this.#masterVolume === volume) return
    this.#masterVolume = volume
    const context = this.#context
    const gain = this.#masterGain
    if (!context || !gain) return
    const now = context.currentTime
    const ramp = this.#volumeRamp
    const progress = ramp.endTime <= ramp.startTime ? 1 :
      Math.max(0, Math.min(1, (now - ramp.startTime) / (ramp.endTime - ramp.startTime)))
    const current = ramp.start + (ramp.target - ramp.start) * progress
    try {
      gain.gain.cancelScheduledValues(now)
      gain.gain.setValueAtTime(current, now)
      gain.gain.linearRampToValueAtTime(volume / 100, now + VOLUME_RAMP_SECONDS)
      this.#volumeRamp = { start: current, target: volume / 100, startTime: now, endTime: now + VOLUME_RAMP_SECONDS }
    } catch (cause) {
      this.#fail(this.#generation, new PlaybackError(
        'AUDIO_SCHEDULER_FAILED',
        `Could not adjust master volume: ${messageOf(cause)}`,
        cause,
      ))
    }
  }

  async play(snapshot: PlaybackSnapshot, startTick: number): Promise<void> {
    if (this.#disposed || this.#state !== 'stopped') return

    const generation = ++this.#generation
    this.#startingTick = startTick
    this.#originTick = startTick
    this.#lastPositionTick = startTick
    this.#tempo = snapshot.tempo
    this.#durationTicks = snapshot.score.timing.durationTicks
    this.#setState('starting')

    try {
      if (!isValidTick(startTick)) {
        throw new PlaybackError(
          'INVALID_START_TICK',
          'The playhead must be at a valid musical tick.',
        )
      }

      let stableSnapshot: PlaybackSnapshot
      try {
        stableSnapshot = structuredClone(snapshot)
      } catch (cause) {
        throw new PlaybackError(
          'INVALID_COMPOSITION',
          `Could not capture a stable composition snapshot: ${messageOf(cause)}`,
          cause,
        )
      }
      this.#snapshot = stableSnapshot
      if (stableSnapshot.audibility) {
        this.#audibility = { ...stableSnapshot.audibility }
      }
      const compilation = this.#compileAt(stableSnapshot, startTick)
      if (startTick === stableSnapshot.score.timing.durationTicks) {
        this.#finishWithoutPlayback(generation, {
          severity: 'info',
          message: 'Move the playhead before the end of the composition to play audio.',
        })
        return
      }

      let context: PlaybackAudioContext
      try {
        context = (this.#options.audioContextFactory ?? createBrowserAudioContext)()
      } catch (cause) {
        if (cause instanceof PlaybackError) throw cause
        throw new PlaybackError(
          'AUDIO_CONTEXT_CREATE_FAILED',
          `Could not initialize audio playback: ${messageOf(cause)}`,
          cause,
        )
      }
      this.#context = context
      try {
        await context.resume()
      } catch (error) {
        throw new PlaybackError(
          'AUDIO_CONTEXT_RESUME_FAILED',
          `Could not resume audio playback: ${messageOf(error)}`,
          error,
        )
      }
      if (!this.#isCurrent(generation)) return
      if (context.state === 'closed') {
        throw new PlaybackError(
          'AUDIO_CONTEXT_CLOSED',
          'The audio context closed before playback could start.',
        )
      }
      if (context.state !== 'running') {
        throw new PlaybackError(
          'AUDIO_CONTEXT_SUSPENDED',
          'The audio context is suspended. Use Play again to retry.',
        )
      }
      try {
        const gain = context.createGain()
        this.#masterGain = gain
        const initial = this.#masterVolume / 100
        gain.gain.setValueAtTime(initial, context.currentTime)
        this.#volumeRamp = { start: initial, target: initial, startTime: context.currentTime, endTime: context.currentTime }
        gain.connect(context.destination)
      } catch (cause) {
        throw new PlaybackError('AUDIO_SCHEDULER_FAILED', `Could not initialize master volume: ${messageOf(cause)}`, cause)
      }
      const destinationTick = this.#originTick ?? startTick
      if (destinationTick === stableSnapshot.score.timing.durationTicks) {
        this.#complete(generation)
        return
      }
      const destinationCompilation = destinationTick === startTick
        ? compilation
        : this.#compileAt(stableSnapshot, destinationTick)
      this.#startStream(generation, stableSnapshot, destinationCompilation, context)
    } catch (cause) {
      if (!this.#isCurrent(generation)) return
      this.#fail(generation, this.#toPlaybackError(cause))
    }
  }

  seek(destinationTick: number): boolean {
    if (this.#disposed || this.#state === 'stopped' || this.#state === 'stopping') {
      return false
    }
    if (!isValidTick(destinationTick) || destinationTick > this.#durationTicks) {
      this.#options.onNotice({
        severity: 'error',
        code: 'INVALID_SEEK_TICK',
        message: 'The seek position must be a valid tick within the composition.',
      })
      return false
    }
    if (this.#state === 'starting') {
      this.#originTick = destinationTick
      this.#publishPosition(destinationTick)
      if (destinationTick === this.#durationTicks) this.#complete(this.#generation)
      return true
    }

    return this.#replaceStreamAt(destinationTick)
  }

  setChannelAudibility(audibility: ChannelAudibility): boolean {
    if (this.#disposed || this.#state === 'stopping') return false
    const changed = this.#audibility.pulse1 !== audibility.pulse1 ||
      this.#audibility.pulse2 !== audibility.pulse2 ||
      this.#audibility.triangle !== audibility.triangle ||
      this.#audibility.noise !== audibility.noise
    if (!changed) return true
    this.#audibility = { ...audibility }
    if (this.#state === 'stopped' || this.#state === 'starting') return true

    const tick = this.#currentTick()
    return tick === null ? false : this.#replaceStreamAt(tick)
  }

  #replaceStreamAt(destinationTick: number): boolean {
    const snapshot = this.#snapshot
    const context = this.#context
    if (!snapshot || !context) {
      this.#fail(this.#generation, new PlaybackError(
        'INVALID_COMPOSITION',
        'The active composition is unavailable for seeking.',
      ))
      return false
    }

    const generation = ++this.#generation
    this.#originTick = destinationTick
    this.#publishPosition(destinationTick)
    if (destinationTick === this.#durationTicks) {
      this.#complete(generation)
      return true
    }

    this.#releaseStream()
    this.#playbackStartTime = null
    try {
      if (context.state === 'closed') {
        throw new PlaybackError(
          'AUDIO_CONTEXT_CLOSED',
          'The audio context closed before seeking could start.',
        )
      }
      if (context.state !== 'running') {
        throw new PlaybackError(
          'AUDIO_CONTEXT_SUSPENDED',
          'The audio context is suspended. Use Play again to retry.',
        )
      }
      const compilation = this.#compileAt(snapshot, destinationTick)
      this.#startStream(generation, snapshot, compilation, context)
      return this.#isCurrent(generation)
    } catch (cause) {
      if (this.#isCurrent(generation)) {
        this.#fail(generation, this.#toPlaybackError(cause))
      }
      return false
    }
  }

  #currentTick(): number | null {
    const generation = this.#generation
    const scheduler = this.#scheduler
    const context = this.#context
    if (scheduler?.state === 'completed') {
      this.#complete(generation)
      return null
    }
    if (scheduler?.state === 'failed') {
      this.#fail(generation, new PlaybackError(
        'AUDIO_SCHEDULER_FAILED',
        scheduler.error?.message ?? 'Audio playback scheduling failed.',
        scheduler.error,
      ))
      return null
    }
    if (!context || this.#originTick === null || this.#playbackStartTime === null) {
      this.#fail(generation, new PlaybackError(
        'INVALID_COMPOSITION',
        'The active playback position is unavailable.',
      ))
      return null
    }
    if (context.state === 'closed') {
      this.#fail(generation, new PlaybackError(
        'AUDIO_CONTEXT_CLOSED',
        'The audio context closed during playback.',
      ))
      return null
    }
    if (context.state !== 'running') {
      this.#fail(generation, new PlaybackError(
        'AUDIO_CONTEXT_SUSPENDED',
        'The audio context suspended during playback.',
      ))
      return null
    }
    if (!Number.isFinite(context.currentTime)) {
      this.#fail(generation, new PlaybackError(
        'AUDIO_CLOCK_INVALID',
        'The audio playback clock is not available.',
      ))
      return null
    }
    const elapsedSeconds = Math.max(0, context.currentTime - this.#playbackStartTime)
    const elapsedTicks = Math.floor(elapsedSeconds * this.#tempo * 96 / 60)
    return Math.min(this.#durationTicks, this.#originTick + elapsedTicks)
  }

  stop(options: { restorePosition?: boolean } = {}): void {
    if (this.#disposed || this.#state === 'stopped') return
    const generation = ++this.#generation
    const startingTick = this.#startingTick
    this.#setState('stopping')
    this.#releaseResources(generation)
    if (options.restorePosition !== false && startingTick !== null) {
      this.#publishPosition(startingTick)
    }
    this.#startingTick = null
    this.#originTick = null
    this.#snapshot = null
    this.#playbackStartTime = null
    this.#lastPositionTick = null
    this.#setState('stopped')
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    const generation = ++this.#generation
    this.#releaseResources(generation)
    this.#startingTick = null
    this.#originTick = null
    this.#snapshot = null
    this.#playbackStartTime = null
    this.#lastPositionTick = null
    this.#state = 'stopped'
  }

  #setState(state: PlaybackState): void {
    this.#state = state
    this.#options.onStateChange(state)
  }

  #isCurrent(generation: number): boolean {
    return !this.#disposed && generation === this.#generation &&
      this.#state !== 'stopped' && this.#state !== 'stopping'
  }

  #finishWithoutPlayback(generation: number, notice: PlaybackNotice): void {
    if (!this.#isCurrent(generation)) return
    const startingTick = this.#startingTick
    this.#releaseResources(generation)
    this.#startingTick = null
    this.#originTick = null
    this.#snapshot = null
    this.#lastPositionTick = null
    this.#setState('stopped')
    if (startingTick !== null) this.#publishPosition(startingTick)
    this.#options.onNotice(notice)
  }

  #requestPositionFrame(generation: number): void {
    if (!this.#isCurrent(generation) || this.#state !== 'playing') return
    try {
      let handle = 0
      handle = (this.#options.animationFrames ?? DEFAULT_ANIMATION_FRAMES)
        .request(() => {
          if (this.#animationFrame === handle) this.#animationFrame = null
          this.#updatePosition(generation)
        })
      this.#animationFrame = handle
    } catch (cause) {
      this.#fail(generation, new PlaybackError(
        'AUDIO_UNSUPPORTED',
        `Could not synchronize the playback position: ${messageOf(cause)}`,
        cause,
      ))
    }
  }

  #updatePosition(generation: number): void {
    if (!this.#isCurrent(generation) || this.#state !== 'playing') return
    const scheduler = this.#scheduler
    const context = this.#context
    if (!scheduler || !context) return
    if (scheduler.state === 'completed') {
      this.#complete(generation)
      return
    }
    if (scheduler.state === 'failed') {
      this.#fail(generation, new PlaybackError(
        'AUDIO_SCHEDULER_FAILED',
        scheduler.error?.message ?? 'Audio playback scheduling failed.',
        scheduler.error,
      ))
      return
    }
    if (context.state === 'closed') {
      this.#fail(generation, new PlaybackError(
        'AUDIO_CONTEXT_CLOSED',
        'The audio context closed during playback.',
      ))
      return
    }
    if (context.state !== 'running') {
      this.#fail(generation, new PlaybackError(
        'AUDIO_CONTEXT_SUSPENDED',
        'The audio context suspended during playback.',
      ))
      return
    }
    if (!Number.isFinite(context.currentTime) || this.#playbackStartTime === null) {
      this.#fail(generation, new PlaybackError(
        'AUDIO_CLOCK_INVALID',
        'The audio playback clock is not available.',
      ))
      return
    }
    const elapsedSeconds = Math.max(0, context.currentTime - this.#playbackStartTime)
    const elapsedTicks = Math.floor(elapsedSeconds * this.#tempo * 96 / 60)
    const tick = Math.min(this.#durationTicks, this.#originTick! + elapsedTicks)
    if (tick !== this.#lastPositionTick) this.#publishPosition(tick)
    this.#requestPositionFrame(generation)
  }

  #publishPosition(tick: number): void {
    this.#lastPositionTick = tick
    this.#options.onPosition(tick)
  }

  #complete(generation: number): void {
    if (!this.#isCurrent(generation)) return
    const startingTick = this.#startingTick
    const nextGeneration = ++this.#generation
    this.#setState('stopping')
    this.#releaseResources(nextGeneration)
    if (startingTick !== null) this.#publishPosition(startingTick)
    this.#startingTick = null
    this.#originTick = null
    this.#snapshot = null
    this.#playbackStartTime = null
    this.#lastPositionTick = null
    this.#setState('stopped')
  }

  #handleSchedulerError(generation: number, error: AudioSchedulerError): void {
    this.#fail(generation, new PlaybackError(
      error.code === 'PCM_GENERATION_FAILURE'
        ? 'PCM_GENERATION_FAILED'
        : error.code === 'AUDIO_CONTEXT_SUSPENDED'
          ? 'AUDIO_CONTEXT_SUSPENDED'
          : error.code === 'AUDIO_CONTEXT_CLOSED'
            ? 'AUDIO_CONTEXT_CLOSED'
            : 'AUDIO_SCHEDULER_FAILED',
      error.message,
      error,
    ))
  }

  #fail(generation: number, error: PlaybackError): void {
    if (!this.#isCurrent(generation)) return
    const startingTick = this.#startingTick
    const nextGeneration = ++this.#generation
    this.#setState('stopping')
    this.#releaseResources(nextGeneration)
    if (startingTick !== null) this.#publishPosition(startingTick)
    this.#startingTick = null
    this.#originTick = null
    this.#snapshot = null
    this.#playbackStartTime = null
    this.#lastPositionTick = null
    this.#setState('stopped')
    this.#options.onNotice({
      severity: 'error',
      message: error.message,
      code: error.code,
    })
  }

  #releaseResources(generation: number): void {
    this.#releaseStream()
    this.#masterGain?.disconnect()
    this.#masterGain = null
    const context = this.#context
    this.#context = null
    if (context && context.state !== 'closed' && !this.#closingContexts.has(context)) {
      this.#closingContexts.add(context)
      void context.close().catch((cause) => {
        if (this.#disposed || generation !== this.#generation) return
        this.#options.onNotice({
          severity: 'error',
          message: `Audio playback resources could not be closed: ${messageOf(cause)}`,
          code: 'AUDIO_CLEANUP_FAILED',
        })
      })
    }
  }

  #releaseStream(): void {
    if (this.#animationFrame !== null) {
      (this.#options.animationFrames ?? DEFAULT_ANIMATION_FRAMES)
        .cancel(this.#animationFrame)
      this.#animationFrame = null
    }
    const scheduler = this.#scheduler
    this.#scheduler = null
    if (scheduler) {
      scheduler.cancel()
      scheduler.dispose()
    }
    this.#generator?.dispose()
    this.#generator = null
  }

  #compileAt(snapshot: PlaybackSnapshot, startTick: number) {
    const compilation = compileAudioEvents({
      score: snapshot.score,
      tempo: snapshot.tempo,
      channels: snapshot.channels,
    }, startTick)
    if (!compilation.valid || compilation.durationFrames === null) {
      const detail = compilation.diagnostics.map(({ message }) => message).join(' ')
      throw new PlaybackError(
        'COMPILATION_FAILED',
        detail || 'The composition could not be compiled for audio playback.',
        compilation.diagnostics,
      )
    }
    return compilation
  }

  #startStream(
    generation: number,
    snapshot: PlaybackSnapshot,
    compilation: ReturnType<typeof compileAudioEvents>,
    context: PlaybackAudioContext,
  ): void {
    const generatorFactory = this.#options.generatorFactory ??
      ((events, channels, sampleRate) => new PcmGenerator(events, channels, sampleRate))
    try {
      this.#generator = generatorFactory(
        compilation,
        snapshot.channels,
        context.sampleRate,
      )
      this.#generator.setChannelAudibility(this.#audibility)
    } catch (cause) {
      throw new PlaybackError(
        'PCM_GENERATION_FAILED',
        cause instanceof AudioGenerationError
          ? compilationMessage(cause)
          : `Could not initialize NES audio generation: ${messageOf(cause)}`,
        cause,
      )
    }

    let scheduler: WebAudioScheduler
    try {
      if (!this.#masterGain) throw new Error('Master gain is unavailable')
      scheduler = new WebAudioScheduler(context, this.#generator, {
        ...this.#options.schedulerOptions,
        outputNode: this.#masterGain,
        onError: (error) => this.#handleSchedulerError(generation, error),
      })
    } catch (cause) {
      throw new PlaybackError(
        'AUDIO_SCHEDULER_FAILED',
        `Could not initialize the audio scheduler: ${messageOf(cause)}`,
        cause,
      )
    }
    this.#scheduler = scheduler
    this.#generator = null

    const schedulingError = scheduler.start()
    if (schedulingError) {
      throw new PlaybackError(
        'AUDIO_SCHEDULER_FAILED',
        schedulingError.message,
        schedulingError,
      )
    }
    if (!this.#isCurrent(generation)) return
    const startTime = scheduler.scheduledStartTime
    if (startTime === null) {
      throw new PlaybackError(
        'AUDIO_SCHEDULER_FAILED',
        'The audio scheduler did not provide a playback start time.',
      )
    }
    this.#playbackStartTime = startTime
    if (this.#state === 'starting') this.#setState('playing')
    this.#requestPositionFrame(generation)
  }

  #toPlaybackError(cause: unknown): PlaybackError {
    if (cause instanceof PlaybackError) return cause
    if (cause instanceof AudioSchedulerError) {
      return new PlaybackError('AUDIO_SCHEDULER_FAILED', cause.message, cause)
    }
    if (cause instanceof AudioGenerationError) {
      return new PlaybackError('PCM_GENERATION_FAILED', compilationMessage(cause), cause)
    }
    return new PlaybackError(
      'INVALID_COMPOSITION',
      `Could not start playback: ${messageOf(cause)}`,
      cause,
    )
  }
}
