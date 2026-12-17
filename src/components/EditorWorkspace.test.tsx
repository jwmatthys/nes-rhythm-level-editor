// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import previewScore from '../app/fixtures/preview-score.json'
import type { NormalizedScore } from '../domain/types'
import { EditorWorkspace } from './EditorWorkspace'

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

describe('EditorWorkspace', () => {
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

  it('exposes static disabled playback and manual position controls', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    expect((within(screen.getByLabelText('Playback controls')).getByRole('button', { name: 'Play' }) as HTMLButtonElement).disabled)
      .toBe(true)
    const ruler = screen.getByTestId('timeline-ruler')
    fireEvent.click(ruler, { clientX: 48, clientY: 15 })
    expect(screen.getByTestId('position-display').textContent).toContain('86 ticks')
  })
})
