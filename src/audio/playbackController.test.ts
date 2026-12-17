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
import type { ChannelAudibility } from './jsnesApu'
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

const SEEK_SCORE: NormalizedScore = {
  ...SCORE,
  parts: [{
    ...SCORE.parts[0],
    notes: [
      { id: 'sustain', sourcePartId: 'lead', onsetTick: 96, durationTicks: 288, midiPitch: 60 },
      { id: 'future', sourcePartId: 'lead', onsetTick: 960, durationTicks: 96, midiPitch: 62 },
    ],
  }],
  timing: { ...SCORE.timing, durationTicks: 1200 },
}

class FakePcmSource implements PcmBlockSource {
  readonly sampleRate: number
  readonly durationFrames: number
  cursor = 0
  disposeCount = 0
  audibility: ChannelAudibility | null = null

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

  setChannelAudibility(audibility: ChannelAudibility): void {
    this.audibility = { ...audibility }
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

class FakeGain {
  readonly events: { type: 'set' | 'ramp' | 'cancel'; value?: number; time: number }[] = []
  connectedTo: AudioNode | null = null
  disconnectCount = 0
  readonly gain = {
    setValueAtTime: (value: number, time: number) => { this.events.push({ type: 'set', value, time }) },
    linearRampToValueAtTime: (value: number, time: number) => { this.events.push({ type: 'ramp', value, time }) },
    cancelScheduledValues: (time: number) => { this.events.push({ type: 'cancel', time }) },
  }
  connect(destination: AudioNode): AudioNode { this.connectedTo = destination; return destination }
  disconnect(): void { this.disconnectCount += 1 }
}

class FakeAudioContext implements PlaybackAudioContext {
  currentTime = 0
  readonly sampleRate: number
  state: AudioContextState = 'suspended'
  readonly destination = {} as AudioNode
  readonly sources: FakeBufferSource[] = []
  readonly gains: FakeGain[] = []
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

  createGain(): GainNode {
    const gain = new FakeGain()
    this.gains.push(gain)
    return gain as unknown as GainNode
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
  const sources: FakePcmSource[] = []
  const controller = new PlaybackController({
    audioContextFactory: () => context,
    generatorFactory: (compilation, _configuration, rate) => {
      compilations.push(compilation)
      sampleRates.push(rate)
      const source = new FakePcmSource(rate, Number(compilation.durationFrames ?? 0))
      sources.push(source)
      return source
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
    sources,
    snapshot: { score, tempo: score.timing.bpm, channels },
  }
}

describe('basic playback transport', () => {
  it.each([0, 50, 100])('initializes post-fade master gain to %i%%', async (volume) => {
    const { controller, context, snapshot } = createHarness()
    controller.setMasterVolume(volume)
    await controller.play(snapshot, 96)
    expect(context.gains).toHaveLength(2)
    expect(context.gains[0].events).toEqual([{ type: 'set', value: volume / 100, time: 0 }])
    expect(context.gains[0].connectedTo).toBe(context.destination)
    expect(context.gains[1].connectedTo).toBe(context.gains[0])
    expect(context.gains[1].events).toEqual([
      { type: 'set', value: 0, time: 0.02 },
      { type: 'ramp', value: 1, time: 0.04 },
    ])
    expect(controller.state).toBe('playing')
    controller.stop()
    expect(context.gains.map((gain) => gain.disconnectCount)).toEqual([1, 1])
  })

  it('smooths rapid live changes without rebuilding and preserves gain through replacement', async () => {
    const { controller, context, snapshot, sources, compilations, positions, animationFrames } = createHarness({ score: SEEK_SCORE })
    controller.setMasterVolume(0)
    await controller.play(snapshot, 96)
    const master = context.gains[0]
    const originalSources = [...context.sources]
    controller.setMasterVolume(100)
    context.currentTime = 0.01
    controller.setMasterVolume(50)
    expect(master.events.slice(-3)).toEqual([
      { type: 'cancel', time: 0.01 },
      { type: 'set', value: 0.5, time: 0.01 },
      { type: 'ramp', value: 0.5, time: 0.03 },
    ])
    expect(compilations).toHaveLength(1)
    expect(sources).toHaveLength(1)
    expect(context.sources).toEqual(originalSources)
    context.currentTime = 0.12
    animationFrames.flushOne()
    expect(positions.at(-1)).toBeGreaterThan(96)
    expect(controller.seek(192)).toBe(true)
    expect(controller.setChannelAudibility({ pulse1: false, pulse2: true, triangle: true, noise: true })).toBe(true)
    expect(context.gains).toHaveLength(4)
    for (const gain of context.gains.slice(1)) expect(gain.connectedTo).toBe(master)
    expect(master.events.at(-1)).toEqual({ type: 'ramp', value: 0.5, time: 0.03 })
    expect(context.closeCount).toBe(0)
    controller.stop()
    expect(positions.at(-1)).toBe(96)
    expect(context.closeCount).toBe(1)
    expect(context.gains.every((gain) => gain.disconnectCount === 1)).toBe(true)
  })

  it('uses the latest volume while audio is starting and completes silently at zero', async () => {
    const shortScore: NormalizedScore = {
      ...SCORE,
      parts: [],
      timing: { ...SCORE.timing, durationTicks: 48 },
    }
    const harness = createHarness({
      score: shortScore,
      channels: { ...CHANNELS, pulse1: { ...CHANNELS.pulse1, assignedPartId: null } },
    })
    let resume!: () => void
    harness.context.resumeGate = new Promise<void>((resolve) => { resume = resolve })
    const pending = harness.controller.play(harness.snapshot, 24)
    harness.controller.setMasterVolume(50)
    harness.controller.setMasterVolume(0)
    resume()
    await pending
    expect(harness.context.gains[0].events).toEqual([{ type: 'set', value: 0, time: 0 }])
    harness.context.sources.forEach((source) => source.finish())
    harness.animationFrames.flushOne()
    expect(harness.controller.state).toBe('stopped')
    expect(harness.positions.at(-1)).toBe(24)
    expect(harness.notices).toHaveLength(0)
  })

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

  it('seeks into a rest and schedules no note attack until the next event', async () => {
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
    await harness.controller.play(harness.snapshot, 0)
    expect(harness.controller.seek(96)).toBe(true)
    expect(harness.controller.state).toBe('playing')
    expect(harness.positions.at(-1)).toBe(96)
    expect(harness.compilations[1].events.map(({ frame, kind, noteId }) =>
      [frame, kind, noteId],
    )).toEqual([
      [30n, 'noteOn', 'later'],
      [45n, 'noteOff', 'later'],
    ])
    harness.controller.dispose()
  })

  it('rebuilds playback at each seek and preserves the original start and note endings', async () => {
    const harness = createHarness({ score: SEEK_SCORE })
    await harness.controller.play(harness.snapshot, 192)
    const originalSources = [...harness.context.sources]
    const staleFrame = [...harness.animationFrames.callbacks.values()][0]
    const staleSourceEnded = originalSources[0].onended
    const stalePump = [...harness.timers.callbacks.values()][0]

    expect(harness.controller.seek(240)).toBe(true)
    expect(harness.controller.state).toBe('playing')
    expect(harness.positions).toEqual([240])
    expect(originalSources.every((source) => source.stopped)).toBe(true)
    expect(harness.context.closeCount).toBe(0)
    expect(harness.compilations[1].events.map(({ frame, kind, noteId }) =>
      [frame, kind, noteId],
    )).toEqual([
      [0n, 'noteOn', 'sustain'],
      [45n, 'noteOff', 'sustain'],
      [225n, 'noteOn', 'future'],
      [256n, 'noteOff', 'future'],
    ])

    const seekStartTime = harness.context.sources[originalSources.length]?.startTime
    expect(seekStartTime).toBeCloseTo(harness.context.currentTime + 0.02)
    staleFrame?.(0)
    staleSourceEnded?.(new Event('ended'))
    stalePump?.()
    expect(harness.controller.state).toBe('playing')
    expect(harness.positions).toEqual([240])

    harness.context.currentTime = seekStartTime! + 0.625
    harness.animationFrames.flushOne()
    expect(harness.positions.at(-1)).toBe(360)

    expect(harness.controller.seek(960)).toBe(true)
    expect(harness.positions.at(-1)).toBe(960)
    expect(harness.compilations[2].events.map(({ frame, kind, noteId }) =>
      [frame, kind, noteId],
    )).toEqual([
      [0n, 'noteOn', 'future'],
      [31n, 'noteOff', 'future'],
    ])
    harness.controller.stop()
    expect(harness.positions.at(-1)).toBe(192)
    expect(harness.context.closeCount).toBe(1)
  })

  it('rebuilds Mute/Solo changes at the audio-clock tick and preserves the original Play start', async () => {
    const harness = createHarness({ score: SEEK_SCORE })
    await harness.controller.play(harness.snapshot, 192)
    const originalSources = [...harness.context.sources]
    const streamStart = originalSources[0].startTime
    expect(streamStart).not.toBeNull()
    harness.context.currentTime = streamStart! + 0.625

    expect(harness.controller.setChannelAudibility({
      pulse1: false,
      pulse2: true,
      triangle: true,
      noise: true,
    })).toBe(true)

    expect(harness.positions).toEqual([312])
    expect(originalSources.every((source) => source.stopped)).toBe(true)
    expect(harness.compilations).toHaveLength(2)
    expect(harness.compilations[1].events).toEqual(expect.arrayContaining([
      expect.objectContaining({ frame: 0n, kind: 'noteOn', channel: 'pulse1', noteId: 'sustain' }),
      expect.objectContaining({ tick: 384, kind: 'noteOff', channel: 'pulse1', noteId: 'sustain' }),
    ]))
    expect(harness.sources[1].audibility).toEqual({
      pulse1: false,
      pulse2: true,
      triangle: true,
      noise: true,
    })
    expect(harness.controller.setChannelAudibility({
      pulse1: false,
      pulse2: true,
      triangle: true,
      noise: true,
    })).toBe(true)
    expect(harness.compilations).toHaveLength(2)

    harness.controller.stop()
    expect(harness.positions.at(-1)).toBe(192)
    expect(harness.context.closeCount).toBe(1)
  })

  it('reconstructs unaffected sustained channels when a Mute change replaces the stream', async () => {
    const backing = {
      id: 'backing',
      displayName: 'Backing',
      percussion: false,
      notes: [{
        id: 'backing-note',
        sourcePartId: 'backing',
        onsetTick: 96,
        durationTicks: 288,
        midiPitch: 62,
      }],
    }
    const score: NormalizedScore = {
      ...SEEK_SCORE,
      parts: [...SEEK_SCORE.parts, backing],
    }
    const channels: NESChannelConfiguration = {
      ...CHANNELS,
      pulse2: { duty: 50, volume: 10, assignedPartId: backing.id },
    }
    const harness = createHarness({ score, channels })
    await harness.controller.play(harness.snapshot, 192)

    expect(harness.controller.setChannelAudibility({
      pulse1: false,
      pulse2: true,
      triangle: true,
      noise: true,
    })).toBe(true)

    expect(harness.compilations[1].events
      .filter(({ frame, kind }) => frame === 0n && kind === 'noteOn')
      .map(({ channel }) => channel))
      .toEqual(['pulse1', 'pulse2'])
    harness.controller.dispose()
  })

  it('applies the latest Mute/Solo state after an asynchronous AudioContext resume', async () => {
    const harness = createHarness()
    let resume!: () => void
    harness.context.resumeGate = new Promise<void>((resolve) => { resume = resolve })
    const starting = harness.controller.play(harness.snapshot, 0)
    expect(harness.controller.state).toBe('starting')

    expect(harness.controller.setChannelAudibility({
      pulse1: false,
      pulse2: true,
      triangle: true,
      noise: true,
    })).toBe(true)
    resume()
    await starting

    expect(harness.sources[0].audibility?.pulse1).toBe(false)
    harness.controller.dispose()
  })

  it('uses a Mute/Solo state set while stopped on the next Play', async () => {
    const harness = createHarness()
    harness.controller.setChannelAudibility({
      pulse1: false,
      pulse2: true,
      triangle: true,
      noise: true,
    })

    await harness.controller.play(harness.snapshot, 0)

    expect(harness.sources[0].audibility?.pulse1).toBe(false)
    harness.controller.dispose()
  })

  it('supports backward, repeated, same-position, and zero seeks without overlapping sources', async () => {
    const harness = createHarness({ score: SEEK_SCORE })
    await harness.controller.play(harness.snapshot, 192)
    for (const tick of [960, 96, 96, 0]) {
      const previousSources = [...harness.context.sources]
      expect(harness.controller.seek(tick)).toBe(true)
      expect(harness.positions.at(-1)).toBe(tick)
      expect(previousSources.every((source) => source.stopped)).toBe(true)
      expect(harness.controller.state).toBe('playing')
    }
    expect(harness.compilations).toHaveLength(5)
    expect(harness.controller.seek(Number.NaN)).toBe(false)
    expect(harness.controller.seek(-1)).toBe(false)
    expect(harness.controller.seek(SEEK_SCORE.timing.durationTicks + 1)).toBe(false)
    expect(harness.controller.state).toBe('playing')
    expect(harness.notices.map((notice) =>
      notice.severity === 'error' ? notice.code : null,
    )).toEqual([
      'INVALID_SEEK_TICK',
      'INVALID_SEEK_TICK',
      'INVALID_SEEK_TICK',
    ])
    harness.controller.stop()
    expect(harness.positions.at(-1)).toBe(192)
  })

  it('uses the latest seek requested while AudioContext is resuming', async () => {
    const harness = createHarness({ score: SEEK_SCORE })
    let releaseResume!: () => void
    harness.context.resumeGate = new Promise<void>((resolve) => { releaseResume = resolve })
    const starting = harness.controller.play(harness.snapshot, 0)
    expect(harness.controller.state).toBe('starting')

    expect(harness.controller.seek(576)).toBe(true)
    expect(harness.controller.seek(960)).toBe(true)
    expect(harness.positions).toEqual([576, 960])
    releaseResume()
    await starting

    expect(harness.controller.state).toBe('playing')
    expect(harness.compilations).toHaveLength(1)
    expect(harness.compilations[0].events).toEqual([
      expect.objectContaining({ frame: 0n, kind: 'noteOn', noteId: 'future' }),
      expect.objectContaining({ frame: 31n, kind: 'noteOff', noteId: 'future' }),
    ])
    harness.controller.stop()
    expect(harness.positions.at(-1)).toBe(0)
  })

  it('lets Stop cancel seek startup and prevents the pending resume from reviving audio', async () => {
    const harness = createHarness({ score: SEEK_SCORE })
    let releaseResume!: () => void
    harness.context.resumeGate = new Promise<void>((resolve) => { releaseResume = resolve })
    const starting = harness.controller.play(harness.snapshot, 192)

    expect(harness.controller.seek(576)).toBe(true)
    harness.controller.stop()
    releaseResume()
    await starting

    expect(harness.controller.state).toBe('stopped')
    expect(harness.context.sources).toHaveLength(0)
    expect(harness.context.closeCount).toBe(1)
    expect(harness.positions).toEqual([576, 192])
    expect(harness.notices).toHaveLength(0)
  })

  it('disposes safely during seek startup without restoring or reviving playback', async () => {
    const harness = createHarness({ score: SEEK_SCORE })
    let releaseResume!: () => void
    harness.context.resumeGate = new Promise<void>((resolve) => { releaseResume = resolve })
    const starting = harness.controller.play(harness.snapshot, 192)

    expect(harness.controller.seek(960)).toBe(true)
    harness.controller.dispose()
    releaseResume()
    await starting

    expect(harness.controller.state).toBe('stopped')
    expect(harness.context.sources).toHaveLength(0)
    expect(harness.context.closeCount).toBe(1)
    expect(harness.positions).toEqual([960])
  })

  it('restores the original start after natural completion of a sought excerpt', async () => {
    const shortScore: NormalizedScore = {
      ...SCORE,
      parts: [],
      timing: { ...SCORE.timing, durationTicks: 48 },
    }
    const harness = createHarness({
      score: shortScore,
      channels: {
        ...CHANNELS,
        pulse1: { ...CHANNELS.pulse1, assignedPartId: null },
      },
    })
    await harness.controller.play(harness.snapshot, 0)
    const oldSourceCount = harness.context.sources.length
    expect(harness.controller.seek(24)).toBe(true)
    const soughtSources = harness.context.sources.slice(oldSourceCount)
    expect(harness.compilations.at(-1)?.durationFrames).toBe(7n)
    expect(soughtSources).toHaveLength(3)
    soughtSources.forEach((source) => source.finish())
    harness.animationFrames.flushOne()

    expect(harness.controller.state).toBe('stopped')
    expect(harness.positions).toEqual([24, 0])
    expect(harness.notices).toHaveLength(0)
  })

  it('completes at a seek to the composition end and restores the original position', async () => {
    const harness = createHarness({ score: SEEK_SCORE })
    await harness.controller.play(harness.snapshot, 192)
    expect(harness.controller.seek(SEEK_SCORE.timing.durationTicks)).toBe(true)
    expect(harness.controller.state).toBe('stopped')
    expect(harness.positions).toEqual([
      SEEK_SCORE.timing.durationTicks,
      192,
    ])
    expect(harness.context.sources.every((source) => source.stopped)).toBe(true)
    expect(harness.context.closeCount).toBe(1)
    expect(harness.notices).toHaveLength(0)
  })

  it('stops safely and restores the original start when seek scheduling fails', async () => {
    const harness = createHarness({ score: SEEK_SCORE })
    await harness.controller.play(harness.snapshot, 192)
    harness.context.failCreateBuffer = true

    expect(harness.controller.seek(240)).toBe(false)
    expect(harness.controller.state).toBe('stopped')
    expect(harness.positions.at(-1)).toBe(192)
    expect(harness.context.sources.every((source) => source.stopped)).toBe(true)
    expect(harness.context.closeCount).toBe(1)
    expect(harness.notices).toMatchObject([
      { severity: 'error', code: 'AUDIO_SCHEDULER_FAILED' },
    ])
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
