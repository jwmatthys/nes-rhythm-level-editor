// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import previewScore from '../app/fixtures/preview-score.json'
import type { NormalizedScore } from '../domain/types'
import { EditorWorkspace } from './EditorWorkspace'
import { createInitialEditorSession } from '../app/editorSession'
import { createProjectSnapshot, projectFingerprint, ProjectSession } from '../app/projectSession'
import { RecoveryAutosave } from '../app/recoveryAutosave'
import type {
  PlaybackAudioContext,
  PlaybackControllerOptions,
} from '../audio/playbackController'
import type { AudioBufferPort, AudioBufferSourcePort, SchedulerTimers } from '../audio/webAudioScheduler'
import type { GeneratedPcmBlock, PcmBlockSource } from '../audio/pcmGenerator'
import type { ChannelAudibility } from '../audio/jsnesApu'

class TestResizeObserver implements ResizeObserver {
  private readonly callback: ResizeObserverCallback

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
  }

  observe(target: Element) {
    this.callback([
      { target, contentRect: { width: 800 } as DOMRectReadOnly } as ResizeObserverEntry,
    ], this)
  }

  unobserve = vi.fn()
  disconnect = vi.fn()
}

vi.stubGlobal('ResizeObserver', TestResizeObserver)
afterEach(cleanup)

class TestAudioBuffer implements AudioBufferPort {
  readonly duration: number

  constructor(length: number, sampleRate: number) {
    this.duration = length / sampleRate
  }

  copyToChannel(): void {}
}

class TestAudioSource implements AudioBufferSourcePort {
  buffer: AudioBufferPort | null = null
  onended: ((event: Event) => void) | null = null
  stopped = false

  connect(destination: AudioNode): unknown {
    return destination
  }

  disconnect(): void {}

  start(): void {}

  stop(): void {
    this.stopped = true
  }
}

class TestAudioContext implements PlaybackAudioContext {
  currentTime = 0
  readonly sampleRate = 48_000
  state: AudioContextState = 'suspended'
  readonly destination = {} as AudioNode
  readonly sources: TestAudioSource[] = []
  readonly gains: { gain: {
    setValueAtTime: ReturnType<typeof vi.fn>
    linearRampToValueAtTime: ReturnType<typeof vi.fn>
    cancelScheduledValues: ReturnType<typeof vi.fn>
  }; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = []
  closeCount = 0
  resumeGate: Promise<void> = Promise.resolve()
  #listeners = new Set<EventListener>()

  async resume(): Promise<void> {
    await this.resumeGate
    if (this.state === 'closed') return
    this.state = 'running'
    this.#emitState()
  }

  async close(): Promise<void> {
    this.closeCount += 1
    this.state = 'closed'
    this.#emitState()
  }

  createBuffer(_channels: number, length: number, sampleRate: number): AudioBufferPort {
    return new TestAudioBuffer(length, sampleRate)
  }

  createBufferSource(): AudioBufferSourcePort {
    const source = new TestAudioSource()
    this.sources.push(source)
    return source
  }

  createGain(): GainNode {
    const gain = {
      gain: {
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        cancelScheduledValues: vi.fn(),
      },
      connect: vi.fn(() => this.destination),
      disconnect: vi.fn(),
    }
    this.gains.push(gain)
    return gain as unknown as GainNode
  }

  addEventListener(_type: 'statechange', listener: EventListener): void {
    this.#listeners.add(listener)
  }

  removeEventListener(_type: 'statechange', listener: EventListener): void {
    this.#listeners.delete(listener)
  }

  #emitState(): void {
    for (const listener of this.#listeners) listener(new Event('statechange'))
  }
}

class TestTimers implements SchedulerTimers {
  setInterval(): number {
    return 1
  }

  clearInterval(): void {}
}

class TestFrames {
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
}

class TestPcmSource implements PcmBlockSource {
  readonly sampleRate: number
  readonly durationFrames: number
  cursor = 0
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

  dispose(): void {}
}

function playbackFixtures() {
  const context = new TestAudioContext()
  const frames = new TestFrames()
  const sources: TestPcmSource[] = []
  const options: Pick<
    PlaybackControllerOptions,
    'audioContextFactory' | 'generatorFactory' | 'animationFrames' | 'schedulerOptions'
  > = {
    audioContextFactory: () => context,
    generatorFactory: (compilation, _channels, rate) => {
      const source = new TestPcmSource(rate, Number(compilation.durationFrames ?? 0))
      sources.push(source)
      return source
    },
    animationFrames: frames,
    schedulerOptions: { timers: new TestTimers() },
  }
  return { context, frames, options, sources }
}

describe('EditorWorkspace', () => {
  it('locks persistent edits throughout startup, seek and mute, without locking navigation', async () => {
    const score = previewScore as NormalizedScore
    const project = new ProjectSession(createInitialEditorSession(score))
    project.dispatch({ type: 'set-projectiles', projectiles: [
      { id: 'one', arrivalTick: 96, color: 'blue', trajectory: 4, speed: 2 },
    ], selection: ['one'] })
    project.dispatch({ type: 'set-playhead', tick: 144 })
    const { context, options } = playbackFixtures()
    let resume!: () => void
    context.resumeGate = new Promise<void>((resolve) => { resume = resolve })
    render(<EditorWorkspace score={score} projectSession={project} playbackOptions={options} />)
    const before = project.getSnapshot()
    const fingerprint = projectFingerprint(before.session)
    const tempo = screen.getByRole('combobox', { name: 'Tempo' }) as HTMLSelectElement
    const assignment = screen.getByRole('combobox', { name: 'Pulse 1 staff assignment' }) as HTMLSelectElement
    tempo.focus()
    fireEvent.click(screen.getByRole('button', { name: 'Play' }))
    expect(project.isEditingLocked()).toBe(true)
    await expect(project.save('/locked.pwnme')).rejects.toThrow('Stop playback')
    expect(tempo.disabled).toBe(true)
    expect(assignment.disabled).toBe(true)
    expect((screen.getByRole('slider', { name: 'Pulse 1 volume' }) as HTMLInputElement).disabled).toBe(true)
    act(() => {
      project.dispatch({ type: 'set-tempo', tempo: 180 })
      project.dispatch({ type: 'set-pulse-duty', channel: 'pulse1', duty: 25 })
      project.dispatch({ type: 'assign-part', channel: 'pulse1', partId: null })
      project.dispatch({ type: 'set-metadata', metadata: { title: 'Blocked', composer: 'Blocked' }, difficulty: 'hard' })
      project.dispatch({ type: 'set-projectiles', projectiles: [] })
      project.dispatch({ type: 'undo' })
      project.dispatch({ type: 'redo' })
    })
    fireEvent.keyDown(screen.getByTestId('track-projectiles'), { key: 'Delete' })
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(projectFingerprint(project.getSnapshot().session)).toBe(fingerprint)
    expect(project.getSnapshot().revision).toBe(before.revision)
    expect(project.getSnapshot().session.selectedProjectileIds).toEqual(['one'])
    expect(project.getSnapshot().session.undoStack).toEqual(before.session.undoStack)

    await act(async () => { resume(); await Promise.resolve() })
    fireEvent.click(screen.getByTestId('timeline-ruler'), { clientX: 100, clientY: 15 })
    fireEvent.click(screen.getByRole('button', { name: 'Mute Pulse 1' }))
    expect(project.isEditingLocked()).toBe(true)
    expect(projectFingerprint(project.getSnapshot().session)).toBe(fingerprint)
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(project.isEditingLocked()).toBe(false)
    expect(project.getSnapshot().session.playheadTick).toBe(144)
    expect(tempo.disabled).toBe(false)
    fireEvent.change(tempo, { target: { value: '180' } })
    expect(project.getSnapshot().session.tempo).toBe(180)
    fireEvent.keyDown(screen.getByTestId('track-projectiles'), { key: 'z', metaKey: true })
    expect(project.getSnapshot().session.tempo).toBe(before.session.tempo)
  })

  it('unlocks after startup failure and prevents play while an operation is pending', async () => {
    const score = previewScore as NormalizedScore
    const project = new ProjectSession(createInitialEditorSession(score))
    const { context, options } = playbackFixtures()
    context.resumeGate = Promise.reject(new Error('resume failed'))
    let allowed = false
    const view = render(<EditorWorkspace score={score} projectSession={project} playbackOptions={options}
      canStartPlayback={() => allowed} />)
    fireEvent.click(screen.getByRole('button', { name: 'Play' }))
    expect(project.isEditingLocked()).toBe(false)
    allowed = true
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Play' })); await Promise.resolve() })
    expect(project.isEditingLocked()).toBe(false)
    expect(screen.getByRole('alert').textContent).toContain('resume failed')
    view.unmount()
  })

  it('unlocks on completion at the end and invalidates a pending project replacement', async () => {
    const score = previewScore as NormalizedScore
    const project = new ProjectSession(createInitialEditorSession(score, { kind: 'musicxml', bytes: new Uint8Array([1]) }))
    const snapshot = await createProjectSnapshot(project.getSnapshot().session)
    let finishRead!: () => void
    const readGate = new Promise<void>((resolve) => { finishRead = resolve })
    const files = {
      read: async () => {
        await readGate
        const { serializeProjectContainer } = await import('../app/projectContainer')
        return serializeProjectContainer(snapshot)
      },
      write: async () => {},
    }
    const loading = project.load('/pending.pwnme', files)
    const { options } = playbackFixtures()
    render(<EditorWorkspace score={score} projectSession={project} playbackOptions={options} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Play' })); await Promise.resolve() })
    expect(project.isEditingLocked()).toBe(true)
    fireEvent.click(screen.getByTestId('timeline-ruler'), { clientX: 10000, clientY: 15 })
    expect(project.isEditingLocked()).toBe(false)
    finishRead()
    await expect(loading).rejects.toThrow('Playback started')
    expect(project.getSnapshot().path).toBeNull()
  })

  it('does not dirty a saved project or schedule recovery while navigating in playback', async () => {
    const score = previewScore as NormalizedScore
    const project = new ProjectSession(createInitialEditorSession(score, { kind: 'musicxml', bytes: new Uint8Array([1]) }))
    const { options } = playbackFixtures()
    render(<EditorWorkspace score={score} projectSession={project} playbackOptions={options} />)
    await act(async () => {
      await project.save('/saved.pwnme', { read: async () => new Uint8Array(), write: async () => {} })
    })
    const writes = vi.fn(async () => {})
    const recovery = new RecoveryAutosave(project, vi.fn(), {
      list: async () => [], read: async () => new Uint8Array(), write: writes, delete: async () => {},
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Play' })); await Promise.resolve() })
      fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
      fireEvent.click(screen.getByRole('button', { name: 'Mute Pulse 1' }))
      fireEvent.click(screen.getByTestId('timeline-ruler'), { clientX: 100, clientY: 15 })
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
      expect(project.isDirty()).toBe(false)
      expect(writes).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    } finally {
      await recovery.stop()
      vi.useRealTimers()
    }
  })

  it('updates live master gain without replacing playback or changing project revision', async () => {
    const score = previewScore as NormalizedScore
    const project = new ProjectSession(createInitialEditorSession(score))
    const { context, options, sources } = playbackFixtures()
    function Workspace() {
      const [volume, setVolume] = useState(100)
      return <EditorWorkspace score={score} projectSession={project} playbackOptions={options}
        masterVolume={volume} onMasterVolumeChange={setVolume} />
    }
    render(<Workspace />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Play' })); await Promise.resolve() })
    const revision = project.getSnapshot().revision
    const sourceCount = context.sources.length
    fireEvent.click(screen.getByRole('button', { name: 'Master Volume' }))
    fireEvent.change(screen.getByRole('slider', { name: 'Master volume level' }), { target: { value: '35' } })
    expect(context.gains[0].gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(0.35, 0.02)
    expect(context.sources).toHaveLength(sourceCount)
    expect(sources).toHaveLength(1)
    expect(project.getSnapshot().revision).toBe(revision)
    expect((screen.getByRole('slider', { name: 'Master volume level' }) as HTMLInputElement).value).toBe('35')
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
  })

  it('restores persisted view settings and updates the active session while navigating', async () => {
    const score = previewScore as NormalizedScore
    const original = new ProjectSession(createInitialEditorSession(score, {
      kind: 'musicxml', bytes: new Uint8Array([1, 2, 3]),
    }))
    original.dispatch({ type: 'set-view', zoom: 2, horizontalScroll: 50 })
    const snapshot = await createProjectSnapshot(original.getSnapshot().session)
    const restored = new ProjectSession(createInitialEditorSession(score))
    await restored.restore(snapshot, '/project.pwnme')
    render(<EditorWorkspace score={score} projectSession={restored} />)
    expect(restored.getSnapshot().session.view).toEqual({ zoom: 2, horizontalScroll: 50 })
    expect(restored.isDirty()).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(restored.getSnapshot().session.view.zoom).toBeCloseTo(2.4)
    expect(restored.isDirty()).toBe(true)
    await act(async () => { await restored.restore(snapshot, '/project.pwnme') })
    expect(restored.getSnapshot().session.view).toEqual({ zoom: 2, horizontalScroll: 50 })
    expect(restored.isDirty()).toBe(false)
  })

  it('recalculates projectile warnings and resets dismissed transient UI on restoration', async () => {
    const score = previewScore as NormalizedScore
    const controller = new ProjectSession(createInitialEditorSession(score, {
      kind: 'musicxml', bytes: new Uint8Array([1]),
    }))
    const clean = await createProjectSnapshot(controller.getSnapshot().session)
    controller.dispatch({
      type: 'set-projectiles',
      projectiles: Array.from({ length: 9 }, (_, index) => ({
        id: `p${index}`, arrivalTick: index * 48, color: 'red', trajectory: 1, speed: 1,
      })),
    })
    const conflicted = await createProjectSnapshot(controller.getSnapshot().session)
    await controller.restore(clean, '/clean.pwnme')
    render(<EditorWorkspace score={score} projectSession={controller} />)
    expect(screen.queryByText(/Too many simultaneous projectiles/)).toBeNull()
    await act(async () => { await controller.restore(conflicted, '/conflicted.pwnme') })
    expect(screen.getByText(/Too many simultaneous projectiles/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close projectile capacity warning' }))
    expect(screen.queryByText(/Too many simultaneous projectiles/)).toBeNull()
    await act(async () => { await controller.restore(conflicted, '/conflicted.pwnme') })
    expect(screen.getByText(/Too many simultaneous projectiles/)).toBeTruthy()
    await act(async () => { await controller.restore(clean, '/clean.pwnme') })
    expect(screen.queryByText(/Too many simultaneous projectiles/)).toBeNull()
  })

  it('keeps restored view data clean when the current window needs a different visible scale', async () => {
    const score = previewScore as NormalizedScore
    const controller = new ProjectSession(createInitialEditorSession(score, {
      kind: 'musicxml', bytes: new Uint8Array([1]),
    }))
    controller.dispatch({ type: 'set-view', zoom: 0.2, horizontalScroll: 50 })
    const snapshot = await createProjectSnapshot(controller.getSnapshot().session)
    await controller.restore(snapshot, '/project.pwnme')
    render(<EditorWorkspace score={score} projectSession={controller} />)
    expect(controller.getSnapshot().session.view).toEqual({ zoom: 0.2, horizontalScroll: 50 })
    expect(controller.isDirty()).toBe(false)
    expect(screen.getByRole('scrollbar', { name: 'Horizontal timeline scroll' }).getAttribute('aria-valuemax')).toBe('0')
  })

  it('renders five tracks in the specified order', () => {
    render(
      <EditorWorkspace
        score={previewScore as NormalizedScore}
        browserFixture
      />,
    )
    expect(screen.getByTestId('track-projectiles')).toBeTruthy()
    expect(screen.getByTestId('track-pulse1')).toBeTruthy()
    expect(screen.getByTestId('track-pulse2')).toBeTruthy()
    expect(screen.getByTestId('track-triangle')).toBeTruthy()
    expect(screen.getByTestId('track-noise')).toBeTruthy()
    expect(screen.getAllByRole('group').map((track) => track.getAttribute('aria-label')))
      .toEqual(['Projectiles track', 'Pulse 1 track', 'Pulse 2 track', 'Triangle track', 'Noise track'])
  })

  it('updates the displayed notes when staff assignment changes', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const pulseOne = screen.getByTestId('track-pulse1')
    expect(within(pulseOne).getAllByRole('img').length).toBeGreaterThan(0)
    fireEvent.change(screen.getByRole('combobox', { name: 'Pulse 1 staff assignment' }), {
      target: { value: 'P-extra' },
    })
    expect(within(pulseOne).getAllByRole('img').map((note) => note.getAttribute('aria-label')))
      .toEqual(expect.arrayContaining([
        expect.stringContaining('MIDI 79'),
        expect.stringContaining('MIDI 76'),
      ]))
  })

  it('does not make already assigned parts available in another channel', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const options = within(screen.getByTestId('controls-pulse2'))
      .getAllByRole('option')
    expect(options.find((option) => option.getAttribute('value') === 'P-lead')?.hasAttribute('disabled'))
      .toBe(true)
  })

  it('changes instrument and preview toggle state without changing the source', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const pulseOneControls = screen.getByTestId('controls-pulse1')
    const duty = within(pulseOneControls).getByRole('combobox', { name: 'Pulse 1 duty cycle' })
    fireEvent.change(duty, {
      target: { value: '25' },
    })
    expect((duty as HTMLSelectElement).value).toBe('25')
    fireEvent.click(screen.getByRole('button', { name: 'Mute Pulse 1' }))
    expect(screen.getByRole('button', { name: 'Mute Pulse 1' }).getAttribute('aria-pressed'))
      .toBe('true')
    expect(previewScore.parts[1].notes[0].onsetTick).toBe(0)
  })

  it('uses compact accessible mute and solo buttons in every track header', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    for (const label of ['Pulse 1', 'Pulse 2', 'Triangle', 'Noise']) {
      const controls = screen.getByRole('region', { name: `${label} controls` })
      const mute = within(controls).getByRole('button', { name: `Mute ${label}` })
      const solo = within(controls).getByRole('button', { name: `Solo ${label}` })
      expect(mute.textContent).toBe('M')
      expect(solo.textContent).toBe('S')
      expect(mute.closest('header')).toBe(solo.closest('header'))
      fireEvent.click(solo)
      expect(solo.getAttribute('aria-pressed')).toBe('true')
    }
  })

  it('makes Mute and Solo mutually exclusive on the same track', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const mute = screen.getByRole('button', { name: 'Mute Pulse 1' })
    const solo = screen.getByRole('button', { name: 'Solo Pulse 1' })
    fireEvent.click(mute)
    fireEvent.click(solo)
    expect(mute.getAttribute('aria-pressed')).toBe('false')
    expect(solo.getAttribute('aria-pressed')).toBe('true')
    expect(solo.classList.contains('solo-toggle')).toBe(true)
    fireEvent.click(mute)
    expect(mute.getAttribute('aria-pressed')).toBe('true')
    expect(solo.getAttribute('aria-pressed')).toBe('false')
  })

  it('displays the envelope choices while preserving their values', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const envelope = screen.getByRole('combobox', { name: 'Noise envelope' }) as HTMLSelectElement
    expect(envelope.value).toBe('hardwareDecay')
    expect(within(envelope).getByRole('option', { name: 'Decay' }).getAttribute('value')).toBe('hardwareDecay')
    const sustain = within(envelope).getByRole('option', { name: 'Sustain' })
    expect(sustain.getAttribute('value')).toBe('constant')
    fireEvent.change(envelope, { target: { value: 'constant' } })
    expect(envelope.value).toBe('constant')
  })

  it('keeps note heights equal and all pitches visible when an assigned range changes', () => {
    const source = previewScore as NormalizedScore
    const score: NormalizedScore = {
      ...source,
      parts: source.parts.map((part) => part.id !== 'P-extra' ? part : {
        ...part,
        notes: [
          { ...part.notes[0], id: 'low', midiPitch: 36 },
          { ...part.notes[0], id: 'high', midiPitch: 83 },
        ],
      }),
    }
    render(<EditorWorkspace score={score} />)
    const lanes = ['pulse1', 'pulse2', 'triangle', 'noise']
      .map((channel) => screen.getByTestId(`track-${channel}`))
    function rectangles() {
      return lanes.flatMap((lane) => Array.from(lane.querySelectorAll('.note-readonly rect')))
    }
    function expectEqualHeights() {
      const heights = rectangles().map((rect) => Number(rect.getAttribute('height')))
      expect(new Set(heights).size).toBe(1)
      return heights[0]
    }
    const initialHeight = expectEqualHeights()
    fireEvent.change(screen.getByRole('combobox', { name: 'Pulse 1 staff assignment' }), {
      target: { value: 'P-extra' },
    })
    expect(expectEqualHeights()).toBeLessThan(initialHeight)
    for (const rect of rectangles()) {
      const top = Number(rect.getAttribute('y'))
      const height = Number(rect.getAttribute('height'))
      expect(top).toBeGreaterThanOrEqual(0)
      expect(top + height).toBeLessThanOrEqual(140)
    }
  })

  it('enables Play while stopped and keeps Stop disabled until playback starts', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const controls = within(screen.getByLabelText('Playback controls'))
    const rewind = controls.getByRole('button', { name: 'Rewind to beginning' }) as HTMLButtonElement
    const play = controls.getByRole('button', { name: 'Play' }) as HTMLButtonElement
    const stop = controls.getByRole('button', { name: 'Stop' }) as HTMLButtonElement
    expect(controls.getAllByRole('button')).toEqual([rewind, play, stop, controls.getByRole('button', { name: 'Master Volume' })])
    expect(rewind.disabled).toBe(false)
    expect(play.disabled).toBe(false)
    expect(stop.disabled).toBe(true)
    expect(play.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
    expect(stop.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
    const ruler = screen.getByTestId('timeline-ruler')
    fireEvent.click(ruler, { clientX: 48, clientY: 15 })
    expect(screen.getByTestId('position-display').textContent).toContain('86 ticks')
  })

  it.each(['button', 'keyboard'] as const)('rewinds with the %s while stopped without starting audio', (method) => {
    const score = previewScore as NormalizedScore
    const project = new ProjectSession(createInitialEditorSession(score))
    project.dispatch({ type: 'set-playhead', tick: 144 })
    const { context, options } = playbackFixtures()
    render(<EditorWorkspace score={score} projectSession={project} playbackOptions={options} />)
    const revision = project.getSnapshot().revision

    if (method === 'button') fireEvent.click(screen.getByRole('button', { name: 'Rewind to beginning' }))
    else fireEvent.keyDown(screen.getByRole('button', { name: 'Play' }), { key: 'w' })

    expect(project.getSnapshot().session.playheadTick).toBe(0)
    expect(project.getSnapshot().revision).toBe(revision)
    expect(context.sources).toHaveLength(0)
  })

  it.each(['button', 'keyboard'] as const)('rewinds with the %s during playback and restores the Play start on Stop', async (method) => {
    const score = previewScore as NormalizedScore
    const project = new ProjectSession(createInitialEditorSession(score))
    project.dispatch({ type: 'set-playhead', tick: 144 })
    const { context, options, sources } = playbackFixtures()
    render(<EditorWorkspace score={score} projectSession={project} playbackOptions={options} />)
    const revision = project.getSnapshot().revision

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Play' })); await Promise.resolve() })
    const initialSources = [...context.sources]
    if (method === 'button') fireEvent.click(screen.getByRole('button', { name: 'Rewind to beginning' }))
    else fireEvent.keyDown(screen.getByRole('button', { name: 'Stop' }), { key: 'w' })

    expect(project.getSnapshot().session.playheadTick).toBe(0)
    expect(initialSources.every((source) => source.stopped)).toBe(true)
    expect(sources).toHaveLength(2)
    expect(context.closeCount).toBe(0)
    expect(project.getSnapshot().revision).toBe(revision)
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(project.getSnapshot().session.playheadTick).toBe(144)
  })

  it('rewinds during startup without changing the original playback start', async () => {
    const score = previewScore as NormalizedScore
    const project = new ProjectSession(createInitialEditorSession(score))
    project.dispatch({ type: 'set-playhead', tick: 144 })
    const { context, options, sources } = playbackFixtures()
    let resume!: () => void
    context.resumeGate = new Promise<void>((resolve) => { resume = resolve })
    render(<EditorWorkspace score={score} projectSession={project} playbackOptions={options} />)

    fireEvent.click(screen.getByRole('button', { name: 'Play' }))
    fireEvent.keyDown(document.body, { key: 'w' })
    expect(project.getSnapshot().session.playheadTick).toBe(0)
    await act(async () => { resume(); await Promise.resolve() })
    expect(sources).toHaveLength(1)
    expect(project.getSnapshot().session.playheadTick).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(project.getSnapshot().session.playheadTick).toBe(144)
  })

  it('does not rewind for W in text fields, dialogs, or modified shortcuts', () => {
    const score = previewScore as NormalizedScore
    const project = new ProjectSession(createInitialEditorSession(score))
    project.dispatch({ type: 'set-playhead', tick: 144 })
    const workspace = <EditorWorkspace score={score} projectSession={project} />
    const view = render(<>{workspace}<input aria-label="Test input" /></>)

    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Test input' }), { key: 'w' })
    fireEvent.keyDown(document.body, { key: 'w', metaKey: true })
    view.rerender(<>{workspace}<div role="dialog" aria-label="Test dialog" /></>)
    fireEvent.keyDown(document.body, { key: 'w' })
    expect(project.getSnapshot().session.playheadTick).toBe(144)
  })

  it('connects Play and Stop without duplicating playback across rerenders', async () => {
    const score = previewScore as NormalizedScore
    const project = new ProjectSession(createInitialEditorSession(score))
    project.dispatch({ type: 'set-playhead', tick: 96 })
    const { context, options } = playbackFixtures()
    const view = render(
      <EditorWorkspace score={score} projectSession={project} playbackOptions={options} />,
    )
    const play = screen.getByRole('button', { name: 'Play' }) as HTMLButtonElement
    const stop = screen.getByRole('button', { name: 'Stop' }) as HTMLButtonElement

    await act(async () => { fireEvent.click(play); await Promise.resolve() })
    expect(play.disabled).toBe(true)
    expect(stop.disabled).toBe(false)
    expect(context.sources.length).toBeGreaterThan(0)
    expect(project.getSnapshot().session.playheadTick).toBe(96)
    const revision = project.getSnapshot().revision
    const undoStack = project.getSnapshot().session.undoStack
    const initialSources = [...context.sources]

    view.rerender(
      <EditorWorkspace score={score} projectSession={project} playbackOptions={options} />,
    )
    expect(context.sources.length).toBeGreaterThan(0)
    await act(async () => {
      fireEvent.click(screen.getByTestId('timeline-ruler'), { clientX: 400, clientY: 15 })
    })
    const forwardTick = project.getSnapshot().session.playheadTick
    expect(forwardTick).toBeGreaterThan(96)
    expect(initialSources.every((source) => source.stopped)).toBe(true)
    expect(project.getSnapshot().revision).toBe(revision)
    expect(project.getSnapshot().session.undoStack).toBe(undoStack)
    const forwardSources = [...context.sources].slice(initialSources.length)

    await act(async () => {
      fireEvent.click(screen.getByTestId('timeline-ruler'), { clientX: 100, clientY: 15 })
    })
    expect(project.getSnapshot().session.playheadTick).toBeLessThan(forwardTick)
    expect(forwardSources.every((source) => source.stopped)).toBe(true)

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop' })) })
    expect(project.getSnapshot().session.playheadTick).toBe(96)
    expect(context.sources.every((source) => source.stopped)).toBe(true)
  })

  it('uses Space to start and stop playback without scrolling or repeating', async () => {
    const score = previewScore as NormalizedScore
    const project = new ProjectSession(createInitialEditorSession(score))
    project.dispatch({ type: 'set-playhead', tick: 96 })
    const { context, options } = playbackFixtures()
    render(<EditorWorkspace score={score} projectSession={project} playbackOptions={options} />)

    const start = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    expect(document.activeElement).toBe(screen.getByRole('main'))
    await act(async () => { document.activeElement?.dispatchEvent(start); await Promise.resolve() })
    expect(start.defaultPrevented).toBe(true)
    expect(context.sources.length).toBeGreaterThan(0)
    expect((screen.getByRole('button', { name: 'Stop' }) as HTMLButtonElement).disabled).toBe(false)

    const repeat = new KeyboardEvent('keydown', { key: ' ', repeat: true, bubbles: true, cancelable: true })
    act(() => { document.body.dispatchEvent(repeat) })
    expect(repeat.defaultPrevented).toBe(true)
    expect(context.closeCount).toBe(0)

    const stop = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    act(() => { document.body.dispatchEvent(stop) })
    expect(stop.defaultPrevented).toBe(true)
    expect(context.closeCount).toBe(1)
    expect(context.sources.every((source) => source.stopped)).toBe(true)
    expect(project.getSnapshot().session.playheadTick).toBe(96)
  })

  it('lets Space cancel playback while the audio context is starting', async () => {
    const { context, options } = playbackFixtures()
    let resume!: () => void
    context.resumeGate = new Promise<void>((resolve) => { resume = resolve })
    render(<EditorWorkspace score={previewScore as NormalizedScore} playbackOptions={options} />)

    act(() => { fireEvent.keyDown(document.body, { key: ' ' }) })
    expect((screen.getByRole('button', { name: 'Stop' }) as HTMLButtonElement).disabled).toBe(false)
    act(() => { fireEvent.keyDown(document.body, { key: ' ' }) })
    await act(async () => { resume(); await Promise.resolve() })

    expect(context.closeCount).toBe(1)
    expect(context.sources).toHaveLength(0)
    expect((screen.getByRole('button', { name: 'Play' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('does not intercept Space in controls, dialogs, or modified shortcuts', () => {
    const { context, options } = playbackFixtures()
    const workspace = <EditorWorkspace score={previewScore as NormalizedScore} playbackOptions={options} />
    const view = render(<>{workspace}<input aria-label="Test input" /></>)
    const mute = screen.getByRole('button', { name: 'Mute Pulse 1' })
    const tempo = screen.getByRole('combobox', { name: 'Tempo' })
    const input = screen.getByRole('textbox', { name: 'Test input' })
    for (const target of [mute, tempo, input]) {
      const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
      act(() => { target.dispatchEvent(event) })
      expect(event.defaultPrevented).toBe(false)
    }
    const modified = new KeyboardEvent('keydown', { key: ' ', ctrlKey: true, bubbles: true, cancelable: true })
    act(() => { document.body.dispatchEvent(modified) })
    expect(modified.defaultPrevented).toBe(false)

    view.rerender(<>{workspace}<div role="dialog" aria-label="Test dialog" /></>)
    const openDialog = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    act(() => { document.body.dispatchEvent(openDialog) })
    expect(openDialog.defaultPrevented).toBe(false)

    view.rerender(<EditorWorkspace score={previewScore as NormalizedScore} playbackOptions={options} informationOpen />)
    const dialogEvent = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    act(() => { document.body.dispatchEvent(dialogEvent) })
    expect(dialogEvent.defaultPrevented).toBe(false)
    expect(context.sources).toHaveLength(0)

    view.unmount()
    const afterUnmount = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    act(() => { document.body.dispatchEvent(afterUnmount) })
    expect(afterUnmount.defaultPrevented).toBe(false)
  })

  it('replaces active playback immediately when Mute and Solo controls change', async () => {
    const score = previewScore as NormalizedScore
    const project = new ProjectSession(createInitialEditorSession(score))
    project.dispatch({ type: 'set-playhead', tick: 96 })
    const { options, sources } = playbackFixtures()
    render(<EditorWorkspace score={score} projectSession={project} playbackOptions={options} />)
    const revision = project.getSnapshot().revision

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Play' }))
      await Promise.resolve()
    })
    const mute = screen.getByRole('button', { name: 'Mute Pulse 1' })
    const solo = screen.getByRole('button', { name: 'Solo Pulse 1' })
    expect(mute.hasAttribute('disabled')).toBe(false)
    expect(solo.hasAttribute('disabled')).toBe(false)

    await act(async () => { fireEvent.click(mute) })
    expect(mute.getAttribute('aria-pressed')).toBe('true')
    expect(sources).toHaveLength(2)
    expect(sources[1].audibility?.pulse1).toBe(false)

    await act(async () => { fireEvent.click(solo) })
    expect(solo.getAttribute('aria-pressed')).toBe('true')
    expect(mute.getAttribute('aria-pressed')).toBe('false')
    expect(sources).toHaveLength(3)
    expect(sources[2].audibility).toEqual({
      pulse1: true,
      pulse2: false,
      triangle: false,
      noise: false,
    })

    await act(async () => { fireEvent.click(mute) })
    expect(mute.getAttribute('aria-pressed')).toBe('true')
    expect(solo.getAttribute('aria-pressed')).toBe('false')
    expect(sources).toHaveLength(4)
    expect(sources[3].audibility).toEqual({
      pulse1: false,
      pulse2: true,
      triangle: true,
      noise: true,
    })
    expect(project.getSnapshot().revision).toBe(revision)

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop' })) })
    expect(project.getSnapshot().session.playheadTick).toBe(96)
  })

  it('disposes playback resources when the workspace unmounts', async () => {
    const { context, options } = playbackFixtures()
    const view = render(
      <EditorWorkspace score={previewScore as NormalizedScore} playbackOptions={options} />,
    )
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Play' }))
      await Promise.resolve()
    })
    view.unmount()
    expect(context.closeCount).toBe(1)
    expect(context.sources.every((source) => source.stopped)).toBe(true)
  })

  it('limits button and wheel zoom-out to the full song', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const zoomOut = screen.getByRole('button', { name: 'Zoom out' })
    for (let i = 0; i < 30; i++) fireEvent.click(zoomOut)
    const note = screen.getByRole('img', { name: /G4.*onset 48/ }).querySelector('rect')
    expect(Number(note?.getAttribute('x'))).toBeCloseTo(48 * 800 / 1536)
    const scrollbar = screen.getByRole('scrollbar', { name: 'Horizontal timeline scroll' })
    expect(scrollbar.getAttribute('aria-valuemax')).toBe('0')
    expect(scrollbar.classList.contains('timeline-scroll-fit')).toBe(true)
    fireEvent.wheel(screen.getByTestId('timeline-viewport'), { ctrlKey: true, deltaY: 10000, clientX: 400 })
    expect(Number(note?.getAttribute('x'))).toBeCloseTo(48 * 800 / 1536)
  })

  it('sizes and synchronizes the scrollbar with the visible timeline', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const scrollbar = screen.getByRole('scrollbar', { name: 'Horizontal timeline scroll' })
    const content = scrollbar.firstElementChild as HTMLElement
    const initialWidth = parseFloat(content.style.width)
    const initialMax = Number(scrollbar.getAttribute('aria-valuemax'))
    expect(initialWidth).toBeCloseTo((800 + initialMax) / 800 * 100)

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    const max = Number(scrollbar.getAttribute('aria-valuemax'))
    expect(scrollbar.classList.contains('timeline-scroll-fit')).toBe(false)
    expect(parseFloat(content.style.width)).toBeCloseTo((800 + max) / 800 * 100)
    expect(parseFloat(content.style.width)).toBeGreaterThan(initialWidth)

    Object.defineProperties(scrollbar, {
      clientWidth: { configurable: true, value: 600 },
      scrollWidth: { configurable: true, value: 1200 },
    })
    scrollbar.scrollLeft = 300
    fireEvent.scroll(scrollbar)
    expect(Number(scrollbar.getAttribute('aria-valuenow'))).toBeCloseTo(max / 2)
    const note = screen.getByRole('img', { name: /D4.*onset 192/ }).querySelector('rect')
    expect(Number(note?.getAttribute('x'))).toBeCloseTo(192 * (800 + max) / 1536 - max / 2)

    fireEvent.keyDown(scrollbar, { key: 'End' })
    expect(Number(scrollbar.getAttribute('aria-valuenow'))).toBeCloseTo(max)
    expect(scrollbar.scrollLeft).toBeCloseTo(600)
    fireEvent.keyDown(scrollbar, { key: 'Home' })
    expect(Number(scrollbar.getAttribute('aria-valuenow'))).toBe(0)
    fireEvent.wheel(screen.getByTestId('timeline-viewport'), { deltaY: 40 })
    expect(Number(scrollbar.getAttribute('aria-valuenow'))).toBeCloseTo(40)
    expect(scrollbar.scrollLeft).toBeCloseTo(40 / max * 600)
  })
})
