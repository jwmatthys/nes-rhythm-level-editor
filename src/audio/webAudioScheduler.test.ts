import { describe, expect, it, vi } from 'vitest'
import type {
  AudioBufferPort,
  AudioBufferSourcePort,
  AudioContextPort,
  SchedulerTimers,
} from './webAudioScheduler'
import {
  AudioSchedulerError,
  WebAudioScheduler,
} from './webAudioScheduler'
import type { GeneratedPcmBlock, PcmBlockSource } from './pcmGenerator'

class FakePcmSource implements PcmBlockSource {
  readonly sampleRate: number
  readonly durationFrames: number
  readonly silent: boolean
  cursor = 0
  resetCount = 0
  disposeCount = 0
  failGenerate = false

  constructor(sampleRate = 48_000, durationFrames = 60, silent = false) {
    this.sampleRate = sampleRate
    this.durationFrames = durationFrames
    this.silent = silent
  }

  generateBlock(frameCount = 3): GeneratedPcmBlock | null {
    if (this.failGenerate) throw new Error('test PCM generation failure')
    if (this.cursor >= this.durationFrames) return null
    const startFrame = this.cursor
    const endFrame = Math.min(startFrame + frameCount, this.durationFrames)
    const sampleCount = Math.round((endFrame - startFrame) * this.sampleRate / 60)
    const left = new Float32Array(sampleCount)
    const right = new Float32Array(sampleCount)
    if (!this.silent) {
      left.fill(0.25)
      right.fill(-0.25)
    }
    this.cursor = endFrame
    return {
      left,
      right,
      startFrame,
      endFrame,
      complete: endFrame === this.durationFrames,
    }
  }

  reset(): void {
    this.cursor = 0
    this.resetCount += 1
  }

  setChannelAudibility(): void {}

  dispose(): void {
    this.disposeCount += 1
  }
}

class FakeBuffer implements AudioBufferPort {
  readonly duration: number
  readonly channels: Float32Array[]

  constructor(length: number, sampleRate: number) {
    this.duration = length / sampleRate
    this.channels = [new Float32Array(length), new Float32Array(length)]
  }

  copyToChannel(source: Float32Array, channelNumber: number): void {
    this.channels[channelNumber].set(source)
  }
}

class FakeSource implements AudioBufferSourcePort {
  buffer: AudioBufferPort | null = null
  onended: ((event: Event) => void) | null = null
  startTime: number | null = null
  stopped = false
  disconnectCount = 0
  connectedTo: AudioNode | null = null

  connect(destination: AudioNode): unknown {
    this.connectedTo = destination
    return destination
  }

  disconnect(): void {
    this.disconnectCount += 1
  }

  start(when = 0): void {
    this.startTime = when
  }

  stop(): void {
    this.stopped = true
  }

  finish(): void {
    this.onended?.(new Event('ended'))
  }
}

class FakeGain {
  readonly events: { type: 'set' | 'ramp'; value: number; time: number }[] = []
  disconnectCount = 0
  readonly gain = {
    setValueAtTime: (value: number, time: number) => {
      this.events.push({ type: 'set', value, time })
    },
    linearRampToValueAtTime: (value: number, time: number) => {
      this.events.push({ type: 'ramp', value, time })
    },
  }

  connect(destination: AudioNode): unknown {
    return destination
  }

  disconnect(): void {
    this.disconnectCount += 1
  }
}

class FakeContext implements AudioContextPort {
  currentTime = 0
  readonly sampleRate: number
  state: AudioContextState = 'running'
  readonly destination = {} as AudioNode
  readonly sources: FakeSource[] = []
  readonly buffers: FakeBuffer[] = []
  readonly gains: FakeGain[] = []
  readonly #stateListeners = new Set<EventListener>()
  failCreateBuffer = false
  failCreateGain = false

  constructor(sampleRate = 48_000) {
    this.sampleRate = sampleRate
  }

  createBuffer(_channels: number, length: number, sampleRate: number): AudioBufferPort {
    if (this.failCreateBuffer) throw new Error('test buffer failure')
    const buffer = new FakeBuffer(length, sampleRate)
    this.buffers.push(buffer)
    return buffer
  }

  createBufferSource(): AudioBufferSourcePort {
    const source = new FakeSource()
    this.sources.push(source)
    return source
  }

  createGain(): GainNode {
    if (this.failCreateGain) throw new Error('test gain failure')
    const gain = new FakeGain()
    this.gains.push(gain)
    return gain as unknown as GainNode
  }

  addEventListener(_type: 'statechange', callback: EventListener): void {
    this.#stateListeners.add(callback)
  }

  removeEventListener(_type: 'statechange', callback: EventListener): void {
    this.#stateListeners.delete(callback)
  }

  changeState(state: AudioContextState): void {
    this.state = state
    for (const listener of this.#stateListeners) listener(new Event('statechange'))
  }
}

class FakeTimers implements SchedulerTimers {
  #nextId = 1
  readonly callbacks = new Map<number, () => void>()

  setInterval(callback: () => void): number {
    const id = this.#nextId++
    this.callbacks.set(id, callback)
    return id
  }

  clearInterval(handle: number): void {
    this.callbacks.delete(handle)
  }
}

function createScheduler(
  context = new FakeContext(),
  source = new FakePcmSource(),
  options: ConstructorParameters<typeof WebAudioScheduler>[2] = {},
) {
  const timers = new FakeTimers()
  const scheduler = new WebAudioScheduler(context, source, { timers, ...options })
  return { scheduler, context, source, timers }
}

describe('rolling Web Audio scheduler', () => {
  it('schedules contiguous sample-rate-matched buffers within the rolling queue bound', () => {
    const { scheduler, context } = createScheduler()
    try {
      expect(scheduler.start()).toBeNull()
      expect(context.sources.length).toBe(3)
      expect(scheduler.queuedSourceCount).toBe(3)
      expect(scheduler.nextScheduledTime).toBeLessThanOrEqual(0.2)
      expect(scheduler.scheduledStartTime).toBe(0.02)
      expect(context.gains).toHaveLength(1)
      expect(context.gains[0].events).toEqual([
        { type: 'set', value: 0, time: 0.02 },
        { type: 'ramp', value: 1, time: 0.04 },
      ])
      for (let index = 0; index < context.sources.length; index += 1) {
        const source = context.sources[index]
        expect(source.connectedTo).toBe(context.gains[0])
        expect(source.startTime).toBeCloseTo(
          index === 0
            ? 0.02
            : context.sources[index - 1].startTime! +
              context.buffers[index - 1].duration,
          12,
        )
        expect(context.buffers[index].channels[0].length).toBe(2_400)
      }
    } finally {
      scheduler.dispose()
    }
  })

  it('maintains a silent musical rest as scheduled audio, not an underrun', () => {
    const { scheduler, context } = createScheduler(
      new FakeContext(),
      new FakePcmSource(48_000, 30, true),
    )
    expect(scheduler.start()).toBeNull()
    expect(scheduler.state).toBe('running')
    expect(context.buffers.every((buffer) =>
      buffer.channels.every((channel) => channel.every((sample) => sample === 0)),
    )).toBe(true)
    scheduler.dispose()
  })

  it('reports gain-node creation failures without leaving a scheduler running', () => {
    const context = new FakeContext()
    context.failCreateGain = true
    const onError = vi.fn()
    const { scheduler } = createScheduler(context, new FakePcmSource(), { onError })

    const error = scheduler.start()
    expect(error?.code).toBe('AUDIO_GRAPH_FAILURE')
    expect(scheduler.state).toBe('failed')
    expect(scheduler.queuedSourceCount).toBe(0)
    expect(context.sources).toHaveLength(0)
    expect(onError).toHaveBeenCalledWith(error)
    scheduler.dispose()
  })

  it('releases completed sources and distinguishes natural completion', () => {
    const { scheduler, context } = createScheduler(
      new FakeContext(),
      new FakePcmSource(48_000, 6),
    )
    expect(scheduler.start()).toBeNull()
    expect(context.sources.length).toBe(2)
    expect(scheduler.state).toBe('running')
    context.sources.forEach((source) => source.finish())
    expect(scheduler.state).toBe('completed')
    expect(scheduler.queuedSourceCount).toBe(0)
    expect(context.sources.every((source) => source.buffer === null)).toBe(true)
    expect(context.gains[0].disconnectCount).toBe(1)
    scheduler.dispose()
  })

  it('cancels every queued source and ignores stale ended callbacks', () => {
    const { scheduler, context, timers } = createScheduler()
    expect(scheduler.start()).toBeNull()
    const staleCallback = context.sources[0].onended
    scheduler.cancel()
    expect(scheduler.state).toBe('cancelled')
    expect(context.sources.every((source) => source.stopped)).toBe(true)
    expect(context.gains[0].disconnectCount).toBe(1)
    expect(scheduler.queuedSourceCount).toBe(0)
    expect(timers.callbacks.size).toBe(0)
    staleCallback?.(new Event('ended'))
    expect(scheduler.state).toBe('cancelled')
    expect(context.sources.length).toBe(3)
    scheduler.dispose()
  })

  it('stops and reports an underrun rather than scheduling late audio', () => {
    const onError = vi.fn()
    const { scheduler, context } = createScheduler(
      new FakeContext(),
      new FakePcmSource(),
      { onError },
    )
    expect(scheduler.start()).toBeNull()
    context.currentTime = scheduler.nextScheduledTime!
    const error = scheduler.pump()
    expect(error).toBeInstanceOf(AudioSchedulerError)
    expect(error?.code).toBe('UNDERRUN')
    expect(scheduler.state).toBe('failed')
    expect(scheduler.queuedSourceCount).toBe(0)
    expect(context.sources.every((source) => source.stopped)).toBe(true)
    expect(onError).toHaveBeenCalledWith(error)
    expect(scheduler.pump()).toBe(error)
    scheduler.dispose()
  })

  it('cancels audio when the AudioContext suspends or closes', () => {
    for (const [state, code] of [
      ['suspended', 'AUDIO_CONTEXT_SUSPENDED'],
      ['closed', 'AUDIO_CONTEXT_CLOSED'],
    ] as const) {
      const { scheduler, context } = createScheduler()
      expect(scheduler.start()).toBeNull()
      context.changeState(state)
      expect(scheduler.error?.code).toBe(code)
      expect(scheduler.state).toBe('failed')
      expect(scheduler.queuedSourceCount).toBe(0)
      expect(context.sources.every((source) => source.stopped)).toBe(true)
      scheduler.dispose()
    }
  })

  it('reports buffer-creation failures and prevents further scheduling', () => {
    const context = new FakeContext()
    context.failCreateBuffer = true
    const { scheduler } = createScheduler(context)
    const error = scheduler.start()
    expect(error?.code).toBe('AUDIO_GRAPH_FAILURE')
    expect(scheduler.state).toBe('failed')
    expect(scheduler.queuedSourceCount).toBe(0)
    scheduler.dispose()
  })

  it('surfaces PCM generation errors and cancels already scheduled buffers', () => {
    const source = new FakePcmSource()
    const { scheduler, context } = createScheduler(
      new FakeContext(),
      source,
      { queueTargetSeconds: 0.05, maximumQueuedSeconds: 0.1 },
    )
    expect(scheduler.start()).toBeNull()
    source.failGenerate = true
    context.currentTime = 0.03
    const error = scheduler.pump()
    expect(error?.code).toBe('PCM_GENERATION_FAILURE')
    expect(scheduler.state).toBe('failed')
    expect(scheduler.queuedSourceCount).toBe(0)
    expect(context.sources.every((audioSource) => audioSource.stopped)).toBe(true)
    scheduler.dispose()
  })

  it('resets repeatedly and disposes resources idempotently', () => {
    const { scheduler, source } = createScheduler()
    expect(scheduler.start()).toBeNull()
    scheduler.reset()
    expect(scheduler.state).toBe('idle')
    expect(source.resetCount).toBe(1)
    expect(scheduler.start()).toBeNull()
    scheduler.dispose()
    scheduler.dispose()
    expect(scheduler.state).toBe('disposed')
    expect(source.disposeCount).toBe(1)
  })

  it('rejects a generator whose sample rate differs from the AudioContext', () => {
    const context = new FakeContext(44_100)
    const source = new FakePcmSource(48_000)
    expect(() => new WebAudioScheduler(context, source)).toThrow(/sample rate/i)
  })
})
