import { describe, expect, it } from 'vitest'
import type { NESChannelConfiguration, NormalizedScore } from '../domain/types'
import { PlaybackController } from './playbackController'
import type {
  AnimationFrameDriver,
  PlaybackAudioContext,
  PlaybackNotice,
  PlaybackState,
} from './playbackController'
import type { GeneratedPcmBlock, PcmBlockSource } from './pcmGenerator'
import type {
  AudioBufferPort,
  AudioBufferSourcePort,
  SchedulerTimers,
} from './webAudioScheduler'

const SCORE: NormalizedScore = {
  parts: [{
    id: 'lead',
    displayName: 'Lead',
    percussion: false,
    notes: [{ id: 'note', sourcePartId: 'lead', onsetTick: 0, durationTicks: 192, midiPitch: 69 }],
  }],
  timing: {
    bpm: 120,
    ticksPerQuarter: 96,
    durationTicks: 384,
    timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
  },
}

const CHANNELS: NESChannelConfiguration = {
  pulse1: { duty: 50, volume: 12, assignedPartId: 'lead' },
  pulse2: { duty: 50, volume: 12, assignedPartId: null },
  triangle: { assignedPartId: null },
  noise: {
    volume: 10,
    burstFrames: 6,
    envelope: 'hardwareDecay',
    assignedPartId: null,
  },
}

class FakePcmSource implements PcmBlockSource {
  readonly sampleRate: number
  readonly durationFrames: number
  cursor = 0
  disposeCount = 0

  constructor(sampleRate: number, durationFrames: number) {
    this.sampleRate = sampleRate
    this.durationFrames = durationFrames
  }

  generateBlock(frameCount = 3): GeneratedPcmBlock | null {
    if (this.cursor >= this.durationFrames) return null
    const startFrame = this.cursor
    const endFrame = Math.min(startFrame + frameCount, this.durationFrames)
    const length = Math.max(1, Math.round((endFrame - startFrame) * this.sampleRate / 60))
    this.cursor = endFrame
    return {
      left: new Float32Array(length),
      right: new Float32Array(length),
      startFrame,
      endFrame,
      complete: endFrame === this.durationFrames,
    }
  }

  reset(): void {
    this.cursor = 0
  }

  dispose(): void {
    this.disposeCount += 1
  }
}

class FakeBuffer implements AudioBufferPort {
  readonly duration: number

  constructor(length: number, sampleRate: number) {
    this.duration = length / sampleRate
  }

  copyToChannel(): void {}
}

class FakeBufferSource implements AudioBufferSourcePort {
  buffer: AudioBufferPort | null = null
  onended: ((event: Event) => void) | null = null
  startTime: number | null = null
  stopped = false

  connect(destination: AudioNode): unknown {
    return destination
  }

  disconnect(): void {}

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

class FakeAudioContext implements PlaybackAudioContext {
  currentTime = 0
  readonly sampleRate: number
  state: AudioContextState = 'suspended'
  readonly destination = {} as AudioNode
  readonly sources: FakeBufferSource[] = []
  resumeCount = 0
  closeCount = 0
  failCreateBuffer = false
  resumeGate: Promise<void> = Promise.resolve()
  #listeners = new Set<EventListener>()

  constructor(sampleRate = 48_000) {
    this.sampleRate = sampleRate
  }

  async resume(): Promise<void> {
    this.resumeCount += 1
    await this.resumeGate
    if (this.state !== 'closed') this.#changeState('running')
  }

  async close(): Promise<void> {
    this.closeCount += 1
    this.#changeState('closed')
  }

  changeState(state: AudioContextState): void {
    this.#changeState(state)
  }

  createBuffer(_channels: number, length: number, sampleRate: number): AudioBufferPort {
    if (this.failCreateBuffer) throw new Error('test buffer creation failure')
    return new FakeBuffer(length, sampleRate)
  }

  createBufferSource(): AudioBufferSourcePort {
    const source = new FakeBufferSource()
    this.sources.push(source)
    return source
  }

  addEventListener(_type: 'statechange', callback: EventListener): void {
    this.#listeners.add(callback)
  }

  removeEventListener(_type: 'statechange', callback: EventListener): void {
    this.#listeners.delete(callback)
  }

  #changeState(state: AudioContextState): void {
    this.state = state
    for (const listener of this.#listeners) listener(new Event('statechange'))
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

class FakeAnimationFrames implements AnimationFrameDriver {
  #nextId = 1
  readonly callbacks = new Map<number, FrameRequestCallback>()

  request(callback: FrameRequestCallback): number {
    const id = this.#nextId++
    this.callbacks.set(id, callback)
    return id
  }

  cancel(handle: number): void {
    this.callbacks.delete(handle)
  }

  flushOne(timestamp = 0): void {
    const entry = this.callbacks.entries().next().value as
      [number, FrameRequestCallback] | undefined
    if (!entry) return
    this.callbacks.delete(entry[0])
    entry[1](timestamp)
  }
}

function createHarness({
  score = SCORE,
  channels = CHANNELS,
  sampleRate = 48_000,
}: {
  score?: NormalizedScore
  channels?: NESChannelConfiguration
  sampleRate?: number
} = {}) {
  const context = new FakeAudioContext(sampleRate)
  const timers = new FakeTimers()
  const animationFrames = new FakeAnimationFrames()
  const positions: number[] = []
  const states: PlaybackState[] = []
  const notices: PlaybackNotice[] = []
  const compilations: ReturnType<typeof import('./compileEvents').compileAudioEvents>[] = []
  const sampleRates: number[] = []
  const controller = new PlaybackController({
    audioContextFactory: () => context,
    generatorFactory: (compilation, _configuration, rate) => {
      compilations.push(compilation)
      sampleRates.push(rate)
      return new FakePcmSource(rate, Number(compilation.durationFrames ?? 0))
    },
    animationFrames,
    schedulerOptions: { timers },
    onPosition: (tick) => positions.push(tick),
    onStateChange: (state) => states.push(state),
    onNotice: (notice) => notices.push(notice),
  })
  return {
    controller,
    context,
    timers,
    animationFrames,
    positions,
    states,
    notices,
    compilations,
    sampleRates,
    snapshot: { score, tempo: score.timing.bpm, channels },
  }
}

describe('basic playback transport', () => {
  it('creates no AudioContext until Play and begins at the requested tick', async () => {
    const harness = createHarness({ sampleRate: 44_100 })
    expect(harness.controller.state).toBe('stopped')
    expect(harness.context.resumeCount).toBe(0)
    harness.context.currentTime = 1.25

    await harness.controller.play(harness.snapshot, 96)

    expect(harness.controller.state).toBe('playing')
    expect(harness.context.resumeCount).toBe(1)
    expect(harness.sampleRates).toEqual([44_100])
    expect(harness.compilations[0].events).toEqual([
      expect.objectContaining({ frame: 0n, kind: 'noteOn', tick: 96 }),
      expect.objectContaining({ frame: 30n, kind: 'noteOff' }),
    ])
    expect(harness.context.sources[0].startTime).toBeCloseTo(1.27)
    expect(harness.states).toEqual(['starting', 'playing'])
    harness.controller.dispose()
  })

  it('follows AudioContext time directly without accumulating tick drift', async () => {
    const harness = createHarness()
    await harness.controller.play(harness.snapshot, 48)
    const startTime = harness.context.currentTime + 0.02

    harness.context.currentTime = startTime - 0.01
    harness.animationFrames.flushOne()
    expect(harness.positions).toEqual([])

    harness.context.currentTime = startTime + 0.625
    harness.animationFrames.flushOne()
    expect(harness.positions.at(-1)).toBe(168)

    harness.context.currentTime = startTime + 1.25
    harness.animationFrames.flushOne()
    expect(harness.positions.at(-1)).toBe(288)
    harness.controller.dispose()
  })

  it('starts in a rest without replaying notes before the playhead', async () => {
    const restScore: NormalizedScore = {
      ...SCORE,
      parts: [{
        ...SCORE.parts[0],
        notes: [
          { id: 'early', sourcePartId: 'lead', onsetTick: 0, durationTicks: 24, midiPitch: 60 },
          { id: 'later', sourcePartId: 'lead', onsetTick: 192, durationTicks: 48, midiPitch: 62 },
        ],
      }],
    }
    const harness = createHarness({ score: restScore })
    await harness.controller.play(harness.snapshot, 96)
    expect(harness.compilations[0].events.map(({ frame, kind, noteId }) =>
      [frame, kind, noteId],
    )).toEqual([
      [30n, 'noteOn', 'later'],
      [45n, 'noteOff', 'later'],
    ])
    harness.controller.dispose()
  })

  it('does not create audio when Play is requested at the composition end', async () => {
    const harness = createHarness()
    await harness.controller.play(harness.snapshot, SCORE.timing.durationTicks)
    expect(harness.controller.state).toBe('stopped')
    expect(harness.context.resumeCount).toBe(0)
    expect(harness.context.sources).toHaveLength(0)
    expect(harness.notices).toEqual([{
      severity: 'info',
      message: 'Move the playhead before the end of the composition to play audio.',
    }])
    harness.controller.dispose()
  })

  it('prevents duplicate startup and cancels a pending resume without stale audio', async () => {
    const harness = createHarness()
    let releaseResume!: () => void
    harness.context.resumeGate = new Promise<void>((resolve) => { releaseResume = resolve })

    const first = harness.controller.play(harness.snapshot, 0)
    const second = harness.controller.play(harness.snapshot, 0)
    expect(harness.controller.state).toBe('starting')
    expect(harness.context.resumeCount).toBe(1)
    harness.controller.stop()
    expect(harness.controller.state).toBe('stopped')
    releaseResume()
    await Promise.all([first, second])

    expect(harness.context.sources).toHaveLength(0)
    expect(harness.context.closeCount).toBe(1)
    expect(harness.notices).toHaveLength(0)
  })

  it('Stop cancels queued buffers, restores the original position, and is repeat-safe', async () => {
    const harness = createHarness()
    await harness.controller.play(harness.snapshot, 96)
    const staleFrame = harness.animationFrames.callbacks.values().next().value
    const staleSourceCallback = harness.context.sources[0].onended

    harness.controller.stop()
    harness.controller.stop()
    expect(harness.controller.state).toBe('stopped')
    expect(harness.positions).toEqual([96])
    expect(harness.context.sources.every((source) => source.stopped)).toBe(true)
    expect(harness.animationFrames.callbacks.size).toBe(0)
    staleFrame?.(0)
    staleSourceCallback?.(new Event('ended'))
    expect(harness.controller.state).toBe('stopped')
    expect(harness.positions).toEqual([96])
  })

  it('restores the original position only after the final queued buffer ends', async () => {
    const shortScore: NormalizedScore = {
      ...SCORE,
      parts: [],
      timing: { ...SCORE.timing, durationTicks: 48 },
    }
    const harness = createHarness({ score: shortScore, channels: {
      ...CHANNELS,
      pulse1: { ...CHANNELS.pulse1, assignedPartId: null },
    } })
    await harness.controller.play(harness.snapshot, 0)
    const pump = [...harness.timers.callbacks.values()][0]
    harness.context.currentTime = 0.1
    pump()
    const sources = [...harness.context.sources]
    expect(sources.length).toBeGreaterThan(1)
    sources.slice(0, -1).forEach((source) => source.finish())
    harness.animationFrames.flushOne()
    expect(harness.controller.state).toBe('playing')
    expect(harness.positions).not.toContain(0)

    sources.at(-1)?.finish()
    harness.animationFrames.flushOne()
    expect(harness.controller.state).toBe('stopped')
    expect(harness.positions.at(-1)).toBe(0)
  })

  it('restores position and reports one error when audio underruns', async () => {
    const harness = createHarness()
    await harness.controller.play(harness.snapshot, 48)
    const pump = [...harness.timers.callbacks.values()][0]
    harness.context.currentTime = 0.2
    pump()
    expect(harness.controller.state).toBe('stopped')
    expect(harness.positions.at(-1)).toBe(48)
    expect(harness.context.sources.every((source) => source.stopped)).toBe(true)
    expect(harness.notices).toHaveLength(1)
    expect(harness.notices[0]).toMatchObject({
      severity: 'error',
      code: 'AUDIO_SCHEDULER_FAILED',
    })
  })

  it('restores position and reports AudioContext suspension during playback', async () => {
    const harness = createHarness()
    await harness.controller.play(harness.snapshot, 48)
    harness.context.changeState('suspended')

    expect(harness.controller.state).toBe('stopped')
    expect(harness.positions.at(-1)).toBe(48)
    expect(harness.context.sources.every((source) => source.stopped)).toBe(true)
    expect(harness.notices).toMatchObject([
      { severity: 'error', code: 'AUDIO_CONTEXT_SUSPENDED' },
    ])
    harness.controller.dispose()
  })

  it('reports compilation and context failures without starting the scheduler', async () => {
    const invalid = createHarness()
    await invalid.controller.play({
      score: SCORE,
      tempo: 123,
      channels: CHANNELS,
    }, 0)
    expect(invalid.context.resumeCount).toBe(0)
    expect(invalid.notices[0]).toMatchObject({
      severity: 'error',
      code: 'COMPILATION_FAILED',
    })
    invalid.controller.dispose()

    const resumeFailure = createHarness()
    resumeFailure.context.resumeGate = Promise.reject(new Error('resume denied'))
    await resumeFailure.controller.play(resumeFailure.snapshot, 0)
    expect(resumeFailure.controller.state).toBe('stopped')
    expect(resumeFailure.notices).toMatchObject([
      { severity: 'error', code: 'AUDIO_CONTEXT_RESUME_FAILED' },
    ])
    resumeFailure.controller.dispose()
  })

  it('disposes active playback and prevents later callbacks from changing state', async () => {
    const harness = createHarness()
    await harness.controller.play(harness.snapshot, 96)
    const staleFrame = harness.animationFrames.callbacks.values().next().value
    harness.controller.dispose()
    staleFrame?.(0)
    expect(harness.controller.state).toBe('stopped')
    expect(harness.context.sources.every((source) => source.stopped)).toBe(true)
    expect(harness.context.closeCount).toBe(1)
    expect(harness.positions).toEqual([])
  })
})
