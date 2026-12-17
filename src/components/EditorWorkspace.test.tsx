// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import previewScore from '../app/fixtures/preview-score.json'
import type { NormalizedScore } from '../domain/types'
import { EditorWorkspace } from './EditorWorkspace'
import { createInitialEditorSession } from '../app/editorSession'
import { createProjectSnapshot, ProjectSession } from '../app/projectSession'
import type {
  PlaybackAudioContext,
  PlaybackControllerOptions,
} from '../audio/playbackController'
import type { AudioBufferPort, AudioBufferSourcePort, SchedulerTimers } from '../audio/webAudioScheduler'
import type { GeneratedPcmBlock, PcmBlockSource } from '../audio/pcmGenerator'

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
  closeCount = 0
  #listeners = new Set<EventListener>()

  async resume(): Promise<void> {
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
    return {
      gain: {
        setValueAtTime() {},
        linearRampToValueAtTime() {},
      },
      connect: () => this.destination,
      disconnect() {},
    } as unknown as GainNode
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

  dispose(): void {}
}

function playbackFixtures() {
  const context = new TestAudioContext()
  const frames = new TestFrames()
  const options: Pick<
    PlaybackControllerOptions,
    'audioContextFactory' | 'generatorFactory' | 'animationFrames' | 'schedulerOptions'
  > = {
    audioContextFactory: () => context,
    generatorFactory: (compilation, _channels, rate) =>
      new TestPcmSource(rate, Number(compilation.durationFrames ?? 0)),
    animationFrames: frames,
    schedulerOptions: { timers: new TestTimers() },
  }
  return { context, frames, options }
}

describe('EditorWorkspace', () => {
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

  it('reflects mutually exclusive mute and solo buttons', () => {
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
    const play = controls.getByRole('button', { name: 'Play' }) as HTMLButtonElement
    const stop = controls.getByRole('button', { name: 'Stop' }) as HTMLButtonElement
    expect(play.disabled).toBe(false)
    expect(stop.disabled).toBe(true)
    expect(play.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
    expect(stop.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
    const ruler = screen.getByTestId('timeline-ruler')
    fireEvent.click(ruler, { clientX: 48, clientY: 15 })
    expect(screen.getByTestId('position-display').textContent).toContain('86 ticks')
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
