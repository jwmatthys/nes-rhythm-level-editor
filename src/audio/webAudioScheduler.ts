import type { GeneratedPcmBlock, PcmBlockSource } from './pcmGenerator'

export interface AudioBufferPort {
  readonly duration: number
  copyToChannel(source: Float32Array, channelNumber: number, startInChannel?: number): void
}

export interface AudioBufferSourcePort {
  buffer: AudioBufferPort | null
  onended: ((event: Event) => void) | null
  connect(destination: AudioNode): unknown
  disconnect(): void
  start(when?: number): void
  stop(when?: number): void
}

export interface AudioContextPort {
  readonly currentTime: number
  readonly sampleRate: number
  readonly state: AudioContextState
  readonly destination: AudioNode
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): AudioBufferPort
  createBufferSource(): AudioBufferSourcePort
  createGain(): GainNode
  addEventListener(type: 'statechange', callback: EventListener): void
  removeEventListener(type: 'statechange', callback: EventListener): void
}

export interface SchedulerTimers {
  setInterval(callback: () => void, delayMs: number): ReturnType<typeof globalThis.setInterval>
  clearInterval(handle: ReturnType<typeof globalThis.setInterval>): void
}

export interface WebAudioSchedulerOptions {
  outputNode?: AudioNode
  queueTargetSeconds?: number
  maximumQueuedSeconds?: number
  initialLeadSeconds?: number
  deadlineSafetySeconds?: number
  pumpIntervalMs?: number
  framesPerBuffer?: number
  timers?: SchedulerTimers
  onError?: (error: AudioSchedulerError) => void
}

export type AudioSchedulerErrorCode =
  | 'INVALID_SCHEDULER_STATE'
  | 'SAMPLE_RATE_MISMATCH'
  | 'AUDIO_CONTEXT_SUSPENDED'
  | 'AUDIO_CONTEXT_CLOSED'
  | 'UNDERRUN'
  | 'QUEUE_LIMIT_EXCEEDED'
  | 'INVALID_PCM_BLOCK'
  | 'PCM_GENERATION_FAILURE'
  | 'AUDIO_GRAPH_FAILURE'

export class AudioSchedulerError extends Error {
  readonly code: AudioSchedulerErrorCode
  readonly causeValue: unknown

  constructor(code: AudioSchedulerErrorCode, message: string, causeValue?: unknown) {
    super(message)
    this.name = 'AudioSchedulerError'
    this.code = code
    this.causeValue = causeValue
  }
}

export type AudioSchedulerState =
  | 'idle'
  | 'running'
  | 'completed'
  | 'cancelled'
  | 'failed'
  | 'disposed'

const DEFAULT_TIMERS: SchedulerTimers = {
  setInterval: (callback, delayMs) => globalThis.setInterval(callback, delayMs),
  clearInterval: (handle) => globalThis.clearInterval(handle),
}
const PLAYBACK_FADE_IN_SECONDS = 0.02

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class WebAudioScheduler {
  readonly sampleRate: number
  #context: AudioContextPort | null
  #generator: PcmBlockSource | null
  #timers: SchedulerTimers
  #onError: ((error: AudioSchedulerError) => void) | undefined
  #outputNode: AudioNode
  #queueTargetSeconds: number
  #maximumQueuedSeconds: number
  #initialLeadSeconds: number
  #deadlineSafetySeconds: number
  #pumpIntervalMs: number
  #framesPerBuffer: number
  #state: AudioSchedulerState = 'idle'
  #error: AudioSchedulerError | null = null
  #sources = new Set<AudioBufferSourcePort>()
  #gainNode: GainNode | null = null
  #timer: ReturnType<typeof globalThis.setInterval> | null = null
  #generation = 0
  #startTime: number | null = null
  #scheduledSamples = 0
  #sourceExhausted = false
  #nextScheduledTime: number | null = null
  #disposed = false
  #onContextStateChange: EventListener

  constructor(
    context: AudioContextPort,
    generator: PcmBlockSource,
    options: WebAudioSchedulerOptions = {},
  ) {
    this.#context = context
    this.#outputNode = options.outputNode ?? context.destination
    this.#generator = generator
    this.sampleRate = context.sampleRate
    this.#queueTargetSeconds = options.queueTargetSeconds ?? 0.15
    this.#maximumQueuedSeconds = options.maximumQueuedSeconds ?? 0.2
    this.#initialLeadSeconds = options.initialLeadSeconds ?? 0.02
    this.#deadlineSafetySeconds = options.deadlineSafetySeconds ?? 0.005
    this.#pumpIntervalMs = options.pumpIntervalMs ?? 20
    this.#framesPerBuffer = options.framesPerBuffer ?? 3
    this.#timers = options.timers ?? DEFAULT_TIMERS
    this.#onError = options.onError
    this.#onContextStateChange = () => this.#handleContextState()

    if (!Number.isSafeInteger(context.sampleRate) ||
      context.sampleRate !== generator.sampleRate) {
      throw new AudioSchedulerError(
        'SAMPLE_RATE_MISMATCH',
        'PCM sample rate must match the AudioContext sample rate.',
      )
    }
    if (!Number.isFinite(this.#queueTargetSeconds) ||
      !Number.isFinite(this.#maximumQueuedSeconds) ||
      this.#queueTargetSeconds <= 0 ||
      this.#maximumQueuedSeconds < this.#queueTargetSeconds ||
      !Number.isFinite(this.#initialLeadSeconds) ||
      this.#initialLeadSeconds < 0 ||
      this.#initialLeadSeconds >= this.#queueTargetSeconds ||
      !Number.isFinite(this.#deadlineSafetySeconds) ||
      this.#deadlineSafetySeconds < 0 ||
      !Number.isSafeInteger(this.#pumpIntervalMs) ||
      this.#pumpIntervalMs <= 0 ||
      !Number.isSafeInteger(this.#framesPerBuffer) ||
      this.#framesPerBuffer <= 0) {
      throw new RangeError('Invalid rolling audio scheduler configuration')
    }
    context.addEventListener('statechange', this.#onContextStateChange)
  }

  get state(): AudioSchedulerState {
    return this.#state
  }

  get error(): AudioSchedulerError | null {
    return this.#error
  }

  get queuedSourceCount(): number {
    return this.#sources.size
  }

  get nextScheduledTime(): number | null {
    return this.#nextScheduledTime
  }

  get scheduledStartTime(): number | null {
    return this.#startTime
  }

  start(): AudioSchedulerError | null {
    if (this.#disposed || this.#state !== 'idle') {
      return this.#fail(new AudioSchedulerError(
        'INVALID_SCHEDULER_STATE',
        'Reset the audio scheduler before starting it again.',
      ))
    }
    const context = this.#activeContext()
    if (context.state === 'closed') {
      return this.#fail(new AudioSchedulerError(
        'AUDIO_CONTEXT_CLOSED',
        'The AudioContext is closed.',
      ))
    }
    if (context.state !== 'running') {
      return this.#fail(new AudioSchedulerError(
        'AUDIO_CONTEXT_SUSPENDED',
        'The AudioContext must be running before audio can be scheduled.',
      ))
    }
    if (context.sampleRate !== this.#activeGenerator().sampleRate) {
      return this.#fail(new AudioSchedulerError(
        'SAMPLE_RATE_MISMATCH',
        'PCM sample rate no longer matches the AudioContext sample rate.',
      ))
    }

    this.#generation += 1
    this.#startTime = context.currentTime + this.#initialLeadSeconds
    try {
      const gainNode = context.createGain()
      this.#gainNode = gainNode
      gainNode.connect(this.#outputNode)
      gainNode.gain.setValueAtTime(0, this.#startTime)
      gainNode.gain.linearRampToValueAtTime(
        1,
        this.#startTime + PLAYBACK_FADE_IN_SECONDS,
      )
    } catch (error) {
      return this.#fail(new AudioSchedulerError(
        'AUDIO_GRAPH_FAILURE',
        `Unable to configure the playback fade-in: ${messageOf(error)}`,
        error,
      ))
    }
    this.#nextScheduledTime = this.#startTime
    this.#scheduledSamples = 0
    this.#sourceExhausted = false
    this.#state = 'running'
    const error = this.pump()
    if (error || this.#state !== 'running') return error
    const generation = this.#generation
    this.#timer = this.#timers.setInterval(() => {
      if (generation !== this.#generation || this.#state !== 'running') return
      this.pump()
    }, this.#pumpIntervalMs)
    return null
  }

  pump(): AudioSchedulerError | null {
    if (this.#state !== 'running') return this.#error
    const context = this.#activeContext()
    if (context.state === 'closed') {
      return this.#fail(new AudioSchedulerError(
        'AUDIO_CONTEXT_CLOSED',
        'The AudioContext closed during playback scheduling.',
      ))
    }
    if (context.state !== 'running') {
      return this.#fail(new AudioSchedulerError(
        'AUDIO_CONTEXT_SUSPENDED',
        'The AudioContext suspended during playback scheduling.',
      ))
    }
    if (!Number.isFinite(context.currentTime) || context.currentTime < 0) {
      return this.#fail(new AudioSchedulerError(
        'AUDIO_GRAPH_FAILURE',
        'AudioContext.currentTime is not a valid scheduling clock.',
      ))
    }
    if (!this.#sourceExhausted && this.#nextScheduledTime !== null &&
      this.#scheduledSamples > 0 &&
      this.#nextScheduledTime - context.currentTime <= this.#deadlineSafetySeconds) {
      return this.#fail(new AudioSchedulerError(
        'UNDERRUN',
        'The next audio buffer missed its scheduling deadline.',
      ))
    }

    while (!this.#sourceExhausted) {
      const queuedUntil = this.#nextScheduledTime ?? context.currentTime
      if (queuedUntil - context.currentTime >= this.#queueTargetSeconds) break
      let block: GeneratedPcmBlock | null
      try {
        block = this.#activeGenerator().generateBlock(this.#framesPerBuffer)
      } catch (error) {
        return this.#fail(new AudioSchedulerError(
          'PCM_GENERATION_FAILURE',
          `Unable to generate PCM audio: ${messageOf(error)}`,
          error,
        ))
      }
      if (block === null) {
        this.#sourceExhausted = true
        break
      }
      const result = this.#scheduleBlock(block)
      if (result) return this.#fail(result)
      if (block.complete) this.#sourceExhausted = true
    }

    if (this.#sourceExhausted && this.#sources.size === 0) {
      this.#finish()
    }
    return null
  }

  #scheduleBlock(block: GeneratedPcmBlock): AudioSchedulerError | null {
    const context = this.#activeContext()
    if (block.left.length === 0 || block.left.length !== block.right.length) {
      return new AudioSchedulerError(
        'INVALID_PCM_BLOCK',
        'PCM blocks must contain equally sized, nonempty stereo channels.',
      )
    }
    const gainNode = this.#gainNode
    if (!gainNode) {
      return new AudioSchedulerError(
        'AUDIO_GRAPH_FAILURE',
        'The playback gain node is unavailable.',
      )
    }
    const sampleEnd = this.#scheduledSamples + block.left.length
    const startTime = this.#startTime! + this.#scheduledSamples / this.sampleRate
    const endTime = this.#startTime! + sampleEnd / this.sampleRate
    if (!Number.isSafeInteger(sampleEnd) ||
      endTime - context.currentTime > this.#maximumQueuedSeconds) {
      return new AudioSchedulerError(
        'QUEUE_LIMIT_EXCEEDED',
        'Scheduling this PCM block would exceed the bounded audio queue.',
      )
    }

    let source: AudioBufferSourcePort | null = null
    try {
      const buffer = context.createBuffer(2, block.left.length, this.sampleRate)
      buffer.copyToChannel(block.left, 0)
      buffer.copyToChannel(block.right, 1)
      const node = context.createBufferSource()
      source = node
      node.buffer = buffer
      node.connect(gainNode)
      const generation = this.#generation
      node.onended = () => this.#handleSourceEnded(node, generation)
      this.#sources.add(node)
      node.start(startTime)
    } catch (error) {
      if (source) {
        source.onended = null
        source.disconnect()
        this.#sources.delete(source)
      }
      return new AudioSchedulerError(
        'AUDIO_GRAPH_FAILURE',
        `Unable to schedule an audio buffer: ${messageOf(error)}`,
        error,
      )
    }
    this.#scheduledSamples = sampleEnd
    this.#nextScheduledTime = endTime
    return null
  }

  #handleSourceEnded(source: AudioBufferSourcePort, generation: number): void {
    source.onended = null
    source.disconnect()
    source.buffer = null
    this.#sources.delete(source)
    if (generation === this.#generation && this.#state === 'running' &&
      this.#sourceExhausted && this.#sources.size === 0) {
      this.#finish()
    }
  }

  #handleContextState(): void {
    if (this.#state !== 'running' || !this.#context) return
    if (this.#context.state === 'closed') {
      this.#fail(new AudioSchedulerError(
        'AUDIO_CONTEXT_CLOSED',
        'The AudioContext closed during playback scheduling.',
      ))
    } else if (this.#context.state === 'suspended') {
      this.#fail(new AudioSchedulerError(
        'AUDIO_CONTEXT_SUSPENDED',
        'The AudioContext suspended during playback scheduling.',
      ))
    }
  }

  #activeContext(): AudioContextPort {
    if (this.#disposed || !this.#context) throw new Error('Audio scheduler has been disposed')
    return this.#context
  }

  #activeGenerator(): PcmBlockSource {
    if (this.#disposed || !this.#generator) throw new Error('Audio scheduler has been disposed')
    return this.#generator
  }

  #stopSources(): void {
    for (const source of this.#sources) {
      source.onended = null
      source.stop()
      source.disconnect()
      source.buffer = null
    }
    this.#sources.clear()
  }

  #disconnectGain(): void {
    const gainNode = this.#gainNode
    this.#gainNode = null
    gainNode?.disconnect()
  }

  #clearTimer(): void {
    if (this.#timer !== null) {
      this.#timers.clearInterval(this.#timer)
      this.#timer = null
    }
  }

  #fail(error: AudioSchedulerError): AudioSchedulerError {
    if (this.#disposed) return error
    this.#error = error
    this.#state = 'failed'
    this.#generation += 1
    this.#clearTimer()
    this.#stopSources()
    this.#disconnectGain()
    this.#onError?.(error)
    return error
  }

  #finish(): void {
    this.#clearTimer()
    this.#disconnectGain()
    this.#state = 'completed'
  }

  cancel(): void {
    if (this.#disposed) return
    this.#generation += 1
    this.#clearTimer()
    this.#stopSources()
    this.#disconnectGain()
    this.#state = 'cancelled'
    this.#startTime = null
    this.#nextScheduledTime = null
    this.#scheduledSamples = 0
    this.#sourceExhausted = false
  }

  reset(): void {
    if (this.#disposed) throw new Error('Audio scheduler has been disposed')
    this.cancel()
    this.#activeGenerator().reset()
    this.#error = null
    this.#state = 'idle'
  }

  dispose(): void {
    if (this.#disposed) return
    this.cancel()
    this.#context?.removeEventListener('statechange', this.#onContextStateChange)
    this.#generator?.dispose()
    this.#generator = null
    this.#context = null
    this.#disposed = true
    this.#state = 'disposed'
  }
}
