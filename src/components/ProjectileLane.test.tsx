// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import previewScore from '../app/fixtures/preview-score.json'
import { createInitialEditorSession } from '../app/editorSession'
import { ProjectSession } from '../app/projectSession'
import * as projectileClipboard from '../app/projectileClipboard'
import type { NormalizedScore, ProjectileEvent } from '../domain/types'
import { EditorWorkspace } from './EditorWorkspace'
import { ProjectileLane } from './ProjectileLane'

class TestResizeObserver implements ResizeObserver {
  private readonly callback: ResizeObserverCallback
  constructor(callback: ResizeObserverCallback) { this.callback = callback }
  observe(target: Element) {
    this.callback([{ target, contentRect: { width: 800 } as DOMRectReadOnly } as ResizeObserverEntry], this)
  }
  unobserve = vi.fn()
  disconnect = vi.fn()
}

class TestPointerEvent extends MouseEvent {
  pointerId: number
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init)
    this.pointerId = init.pointerId ?? 1
  }
}

vi.stubGlobal('ResizeObserver', TestResizeObserver)
vi.stubGlobal('PointerEvent', TestPointerEvent)
Object.defineProperty(SVGElement.prototype, 'setPointerCapture', { value: vi.fn() })
Object.defineProperty(SVGElement.prototype, 'hasPointerCapture', { value: vi.fn(() => true) })
Object.defineProperty(SVGElement.prototype, 'releasePointerCapture', { value: vi.fn() })
beforeEach(() => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 54, width: 800, height: 54, toJSON: () => ({}),
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function clickAt(lane: HTMLElement, x: number, y = 20) {
  fireEvent.pointerDown(lane, { pointerId: 1, clientX: x, clientY: y, button: 0 })
  fireEvent.pointerUp(lane, { pointerId: 1, clientX: x, clientY: y, button: 0 })
}

describe('projectile lane', () => {
  it('discards a pending paste and gesture if playback starts and stops before they finish', async () => {
    const score = previewScore as NormalizedScore
    const project = new ProjectSession(createInitialEditorSession(score))
    const text = projectileClipboard.encodeProjectileClipboard([
      { id: 'one', arrivalTick: 96, color: 'blue', trajectory: 4, speed: 2 },
    ])!
    let resolveClipboard!: (value: string) => void
    vi.spyOn(projectileClipboard, 'readProjectileClipboard').mockReturnValue(
      new Promise((resolve) => { resolveClipboard = resolve }),
    )
    render(<EditorWorkspace score={score} projectSession={project} />)
    const lane = screen.getByTestId('track-projectiles')
    fireEvent.pointerDown(lane, { pointerId: 1, clientX: 25, clientY: 20, button: 0 })
    fireEvent.keyDown(lane, { key: 'v', metaKey: true })
    fireEvent.click(screen.getByRole('button', { name: 'Play' }))
    fireEvent.pointerUp(lane, { pointerId: 1, clientX: 25, clientY: 20, button: 0 })
    await act(async () => { resolveClipboard(text); await Promise.resolve() })
    expect(project.getSnapshot().session.projectiles).toEqual([])
    expect(project.getSnapshot().session.undoStack).toEqual([])
  })

  it('creates, toggles, selects, and undoes a projectile', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    const red = within(lane).getByRole('button', { name: /red projectile at tick 48/ })
    expect(red.getAttribute('aria-pressed')).toBe('true')
    fireEvent.pointerDown(red, { pointerId: 1, clientX: 25, clientY: 20, button: 0 })
    fireEvent.pointerUp(lane, { pointerId: 1, clientX: 25, clientY: 20, button: 0 })
    expect(within(lane).getByRole('button', { name: /blue projectile at tick 48/ })).toBeTruthy()
    fireEvent.keyDown(lane, { key: 'z', metaKey: true })
    expect(within(lane).getByRole('button', { name: /red projectile at tick 48/ })).toBeTruthy()
    fireEvent.keyDown(lane, { key: 'Delete' })
    expect(within(lane).queryByRole('button')).toBeNull()
  })

  it('places consecutive projectiles with single clicks even when a group is selected', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    clickAt(lane, 75)
    const first = within(lane).getByRole('button', { name: /tick 48/ })
    const second = within(lane).getByRole('button', { name: /tick 144/ })
    expect(first.getAttribute('aria-pressed')).toBe('false')
    expect(second.getAttribute('aria-pressed')).toBe('true')

    fireEvent.pointerDown(first, { pointerId: 1, clientX: 25, clientY: 20, button: 0, shiftKey: true })
    fireEvent.pointerUp(lane, { pointerId: 1, clientX: 25, clientY: 20, button: 0 })
    expect(within(lane).getAllByRole('button', { pressed: true })).toHaveLength(2)
    clickAt(lane, 125)
    expect(within(lane).getAllByRole('button')).toHaveLength(3)
    expect(within(lane).getByRole('button', { name: /tick 240/ }).getAttribute('aria-pressed')).toBe('true')
    expect(within(lane).getAllByRole('button', { pressed: true })).toHaveLength(1)
    fireEvent.keyDown(lane, { key: 'z', ctrlKey: true })
    expect(within(lane).queryByRole('button', { name: /tick 240/ })).toBeNull()
    expect(within(lane).getAllByRole('button')).toHaveLength(2)
  })

  it('preserves the selection when a blank click snaps to an occupied position', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    clickAt(lane, 25, 10)
    expect(within(lane).getAllByRole('button')).toHaveLength(1)
    expect(within(lane).getByRole('button', { name: /tick 48/ }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('Position is occupied.')).toBeTruthy()
  })

  it('clears selection with Escape without deleting a projectile', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    const marker = within(lane).getByRole('button', { name: /tick 48/ })
    fireEvent.pointerDown(marker, { pointerId: 1, clientX: 25, clientY: 20, button: 0 })
    fireEvent.pointerMove(lane, { pointerId: 1, clientX: 75, clientY: 20 })
    fireEvent.keyDown(lane, { key: 'Escape' })
    fireEvent.pointerUp(lane, { pointerId: 1, clientX: 75, clientY: 20 })
    expect(marker.getAttribute('aria-pressed')).toBe('true')
    expect(within(lane).getByRole('button', { name: /tick 48/ })).toBeTruthy()
    fireEvent.keyDown(lane, { key: 'Escape' })
    expect(marker.getAttribute('aria-pressed')).toBe('false')
  })

  it('moves a marker as one transaction and cancels a pointer gesture', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    const marker = within(lane).getByRole('button', { name: /tick 48/ })
    fireEvent.pointerDown(marker, { pointerId: 1, clientX: 25, clientY: 20, button: 0 })
    fireEvent.pointerMove(lane, { pointerId: 1, clientX: 75, clientY: 20 })
    fireEvent.pointerUp(lane, { pointerId: 1, clientX: 75, clientY: 20, button: 0 })
    expect(within(lane).getByRole('button', { name: /red projectile at tick 144/ })).toBeTruthy()
    fireEvent.keyDown(lane, { key: 'z', ctrlKey: true })
    const restored = within(lane).getByRole('button', { name: /tick 48/ })
    fireEvent.pointerDown(restored, { pointerId: 1, clientX: 25, clientY: 20, button: 0 })
    fireEvent.pointerMove(lane, { pointerId: 1, clientX: 75, clientY: 20 })
    fireEvent.pointerCancel(lane, { pointerId: 1 })
    expect(within(lane).getByRole('button', { name: /tick 48/ })).toBeTruthy()
  })

  it.each([-10, 64])('deletes a dragged selection on release at y=%i and restores it with undo', (y) => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    clickAt(lane, 75)
    clickAt(lane, 125)
    const first = within(lane).getByRole('button', { name: /tick 48/ })
    fireEvent.pointerDown(first, { pointerId: 1, clientX: 25, clientY: 20, button: 0, shiftKey: true })
    fireEvent.pointerUp(lane, { pointerId: 1, clientX: 25, clientY: 20, button: 0 })
    expect(within(lane).getAllByRole('button', { pressed: true })).toHaveLength(2)

    fireEvent.pointerDown(first, { pointerId: 1, clientX: 25, clientY: 20, button: 0 })
    fireEvent.pointerMove(lane, { pointerId: 1, clientX: 25, clientY: y })
    fireEvent.pointerUp(lane, { pointerId: 1, clientX: 25, clientY: y })
    expect(within(lane).getAllByRole('button')).toHaveLength(1)
    expect(within(lane).getByRole('button', { name: /tick 144/ })).toBeTruthy()
    fireEvent.keyDown(lane, { key: 'z', ctrlKey: true })
    expect(within(lane).getAllByRole('button')).toHaveLength(3)
  })

  it('does not delete on cancellation or when a drag returns to the track', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    const marker = within(lane).getByRole('button', { name: /tick 48/ })
    fireEvent.pointerDown(marker, { pointerId: 1, clientX: 25, clientY: 20, button: 0 })
    fireEvent.pointerMove(lane, { pointerId: 1, clientX: 25, clientY: -10 })
    fireEvent.pointerCancel(lane, { pointerId: 1 })
    fireEvent.pointerUp(lane, { pointerId: 1, clientX: 25, clientY: -10 })
    expect(within(lane).getByRole('button', { name: /tick 48/ })).toBeTruthy()
    fireEvent.pointerDown(marker, { pointerId: 1, clientX: 25, clientY: 20, button: 0 })
    fireEvent.pointerMove(lane, { pointerId: 1, clientX: 25, clientY: 64 })
    fireEvent.pointerMove(lane, { pointerId: 1, clientX: 25, clientY: 20 })
    fireEvent.pointerUp(lane, { pointerId: 1, clientX: 25, clientY: 20 })
    expect(within(lane).getByRole('button', { name: /tick 48/ })).toBeTruthy()
  })

  it('uses the rendered lane bounds for off-track deletion', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 100, left: 0, top: 100, right: 800, bottom: 140, width: 800, height: 40, toJSON: () => ({}),
    })
    const marker = within(lane).getByRole('button', { name: /tick 48/ })
    fireEvent.pointerDown(marker, { pointerId: 1, clientX: 25, clientY: 120, button: 0 })
    fireEvent.pointerUp(lane, { pointerId: 1, clientX: 25, clientY: 145 })
    expect(within(lane).queryByRole('button')).toBeNull()
  })

  it('exposes keyboard-selectable trajectory and speed controls', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    const marker = within(lane).getByRole('button', { name: /tick 48/ })
    fireEvent.contextMenu(marker, { clientX: 100, clientY: 100 })
    const menu = screen.getByRole('dialog', { name: 'Projectile settings' })
    expect(within(menu).queryByRole('button', { name: 'Delete' })).toBeNull()
    const wheel = within(menu).getByRole('group', { name: 'Trajectory' })
    expect(within(wheel).getAllByRole('button')).toHaveLength(8)
    expect(within(menu).getByText('Speed')).toBeTruthy()
    const keyboardChoice = within(wheel).getByRole('button', { name: 'Trajectory 2, 67.5 degrees' })
    fireEvent.pointerEnter(keyboardChoice)
    expect(within(lane).getByRole('button', { name: /trajectory 1, speed 1/ })).toBeTruthy()
    fireEvent.keyDown(keyboardChoice, { key: 'Enter' })
    expect(keyboardChoice.getAttribute('aria-pressed')).toBe('true')
    expect(within(lane).getByRole('button', { name: /trajectory 2, speed 1/ })).toBeTruthy()
    fireEvent.click(within(menu).getByRole('button', { name: 'Trajectory 3, 112.5 degrees' }))
    fireEvent.click(within(menu).getByRole('button', { name: 'Speed 4' }))
    expect(within(lane).getByRole('button', { name: /trajectory 3, speed 4/ })).toBeTruthy()
    fireEvent.keyDown(within(menu).getByRole('button', { name: 'Speed 4' }), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Projectile settings' })).toBeNull()
    expect(document.activeElement).toBe(marker)
    expect(marker.getAttribute('aria-pressed')).toBe('true')
  })

  it('dismisses the settings on an outside click without editing the lane', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    const marker = within(lane).getByRole('button', { name: /red projectile at tick 48/ })
    fireEvent.contextMenu(marker, { clientX: 100, clientY: 100 })
    fireEvent.click(screen.getByTestId('projectile-menu-dismiss-layer'), { clientX: 75, clientY: 20 })
    expect(screen.queryByRole('dialog', { name: 'Projectile settings' })).toBeNull()
    expect(within(lane).getAllByRole('button')).toHaveLength(1)
    expect(within(lane).getByRole('button', { name: /red projectile at tick 48/ })).toBeTruthy()
    clickAt(lane, 75)
    expect(within(lane).getByRole('button', { name: /red projectile at tick 144/ })).toBeTruthy()
  })

  it('dismisses the settings on an outside context click', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    const marker = within(lane).getByRole('button', { name: /red projectile at tick 48/ })
    fireEvent.contextMenu(marker, { clientX: 100, clientY: 100 })
    fireEvent.contextMenu(screen.getByTestId('projectile-menu-dismiss-layer'), { clientX: 25, clientY: 20 })
    expect(screen.queryByRole('dialog', { name: 'Projectile settings' })).toBeNull()
    expect(within(lane).getByRole('button', { name: /red projectile at tick 48/ })).toBeTruthy()
  })

  it('opens projectile settings on macOS Command-click without changing the projectile', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    const marker = within(lane).getByRole('button', { name: /red projectile at tick 48/ })
    fireEvent.pointerDown(marker, { pointerId: 1, clientX: 25, clientY: 20, button: 0, metaKey: true })
    fireEvent.pointerMove(lane, { pointerId: 1, clientX: 75, clientY: 20, metaKey: true })
    fireEvent.pointerUp(lane, { pointerId: 1, clientX: 75, clientY: 20, button: 0, metaKey: true })
    expect(screen.getByRole('dialog', { name: 'Projectile settings' })).toBeTruthy()
    expect(within(lane).getByRole('button', { name: /red projectile at tick 48/ })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    fireEvent.keyDown(lane, { key: 'z', metaKey: true })
    expect(within(lane).queryByRole('button')).toBeNull()
  })

  it('preserves ordinary Meta-click behavior outside macOS', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    const marker = within(lane).getByRole('button', { name: /red projectile at tick 48/ })
    fireEvent.pointerDown(marker, { pointerId: 1, clientX: 25, clientY: 20, button: 0, metaKey: true })
    fireEvent.pointerUp(lane, { pointerId: 1, clientX: 25, clientY: 20, button: 0, metaKey: true })
    expect(screen.queryByRole('dialog', { name: 'Projectile settings' })).toBeNull()
    expect(within(lane).getByRole('button', { name: /blue projectile at tick 48/ })).toBeTruthy()
  })

  it('shows and hides the trajectory indicator for either projectile color', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    const red = within(lane).getByRole('button', { name: /red projectile/ })
    fireEvent.pointerEnter(red)
    expect(red.querySelector('.trajectory-arrow')).toBeTruthy()
    fireEvent.pointerLeave(red)
    expect(red.querySelector('.trajectory-arrow')).toBeNull()
    fireEvent.pointerEnter(red)
    fireEvent.pointerDown(red, { pointerId: 1, clientX: 25, clientY: 20, button: 0 })
    fireEvent.pointerUp(lane, { pointerId: 1, clientX: 25, clientY: 20, button: 0 })
    const blue = within(lane).getByRole('button', { name: /blue projectile/ })
    expect(blue.querySelector('.trajectory-arrow')).toBeTruthy()
  })

  it('shows a concise capacity warning and selects the affected projectiles', () => {
    const projectiles: ProjectileEvent[] = Array.from({ length: 9 }, (_, index) => ({
      id: `projectile-${index}-1234567890abcdef`, arrivalTick: index * 48,
      color: 'red', trajectory: 1, speed: 1,
    }))
    const session = { ...createInitialEditorSession(previewScore as NormalizedScore), projectiles }
    const dispatch = vi.fn()
    render(<ProjectileLane session={session} dispatch={dispatch}
      viewport={{ scrollX: 0, pixelsPerTick: 0.6, viewportWidth: 800, durationTicks: 1536 }} lines={[]} />)
    const warning = screen.getByRole('button', { name: '⚠ Too many simultaneous projectiles.' })
    expect(screen.getByRole('status').textContent).not.toContain(projectiles[0].id)
    expect(screen.getByTestId('track-projectiles').querySelectorAll('.projectile-warning-badge')).toHaveLength(9)
    const badge = screen.getByTestId('track-projectiles').querySelector('.projectile-warning-badge')
    expect(badge?.getAttribute('x')).toBe('0')
    expect(badge?.getAttribute('text-anchor')).toBe('middle')
    fireEvent.click(warning)
    expect(dispatch).toHaveBeenCalledWith({ type: 'select-projectiles', ids: projectiles.map((item) => item.id) })
  })

  it('dismisses the capacity box but retains badges until the problem resolves and recurs', () => {
    const projectiles: ProjectileEvent[] = Array.from({ length: 9 }, (_, index) => ({
      id: `projectile-${index}`, arrivalTick: index * 48,
      color: 'red', trajectory: 1, speed: 1,
    }))
    const session = { ...createInitialEditorSession(previewScore as NormalizedScore), projectiles }
    const viewport = { scrollX: 0, pixelsPerTick: 0.6, viewportWidth: 800, durationTicks: 1536 }
    const dispatch = vi.fn()
    const { rerender } = render(<ProjectileLane session={session} dispatch={dispatch} viewport={viewport} lines={[]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Close projectile capacity warning' }))
    expect(screen.queryByText(/Too many simultaneous projectiles/)).toBeNull()
    expect(screen.getByTestId('track-projectiles').querySelectorAll('.projectile-warning-badge')).toHaveLength(9)
    rerender(<ProjectileLane session={{ ...session, projectiles: [...projectiles] }} dispatch={dispatch} viewport={viewport} lines={[]} />)
    expect(screen.queryByText(/Too many simultaneous projectiles/)).toBeNull()
    rerender(<ProjectileLane session={{ ...session, projectiles: projectiles.slice(0, 8) }} dispatch={dispatch} viewport={viewport} lines={[]} />)
    rerender(<ProjectileLane session={session} dispatch={dispatch} viewport={viewport} lines={[]} />)
    expect(screen.getByText(/Too many simultaneous projectiles/)).toBeTruthy()
  })

  it('keeps other diagnostics visible when a capacity warning is dismissed', () => {
    const projectiles: ProjectileEvent[] = Array.from({ length: 10 }, (_, index) => ({
      id: `projectile-${index}`, arrivalTick: Math.min(index, 8) * 48,
      color: 'red', trajectory: 1, speed: 1,
    }))
    const session = { ...createInitialEditorSession(previewScore as NormalizedScore), projectiles }
    render(<ProjectileLane session={session} dispatch={vi.fn()}
      viewport={{ scrollX: 0, pixelsPerTick: 0.6, viewportWidth: 800, durationTicks: 1536 }} lines={[]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Close projectile capacity warning' }))
    expect(screen.getByRole('button', { name: '⚠ Only one projectile may occupy an authored arrival tick.' })).toBeTruthy()
    expect(screen.getByTestId('track-projectiles').querySelectorAll('.projectile-warning-badge')).toHaveLength(10)
  })

  it('keeps other diagnostics distinct without displaying projectile IDs', () => {
    const projectiles: ProjectileEvent[] = ['abcdef012345', 'fedcba543210'].map((id) => ({
      id, arrivalTick: 48, color: 'blue', trajectory: 1, speed: 1,
    }))
    const session = { ...createInitialEditorSession(previewScore as NormalizedScore), projectiles }
    render(<ProjectileLane session={session} dispatch={vi.fn()}
      viewport={{ scrollX: 0, pixelsPerTick: 0.6, viewportWidth: 800, durationTicks: 1536 }} lines={[]} />)
    const status = screen.getByRole('status')
    expect(within(status).getByRole('button', { name: '⚠ Only one projectile may occupy an authored arrival tick.' })).toBeTruthy()
    expect(status.textContent).not.toContain(projectiles[0].id)
    expect(status.textContent).not.toContain(projectiles[1].id)
  })

  it('shift-selects and moves a group without changing the spacing', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    clickAt(lane, 75)
    const first = within(lane).getByRole('button', { name: /tick 48/ })
    fireEvent.pointerDown(first, { pointerId: 1, clientX: 25, clientY: 20, button: 0, shiftKey: true })
    fireEvent.pointerUp(lane, { pointerId: 1, clientX: 25, clientY: 20, button: 0 })
    expect(within(lane).getAllByRole('button', { pressed: true })).toHaveLength(2)
    fireEvent.keyDown(lane, { key: 'ArrowRight' })
    expect(within(lane).getByRole('button', { name: /tick 96/ })).toBeTruthy()
    expect(within(lane).getByRole('button', { name: /tick 192/ })).toBeTruthy()
    fireEvent.keyDown(lane, { key: 'z', ctrlKey: true })
    expect(within(lane).getByRole('button', { name: /tick 48/ })).toBeTruthy()
    expect(within(lane).getByRole('button', { name: /tick 144/ })).toBeTruthy()
  })

  it('rectangle-selects and drags a group over an occupied position as one undoable edit', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    clickAt(lane, 75)
    clickAt(lane, 125)
    fireEvent.pointerDown(lane, { pointerId: 1, clientX: 0, clientY: 10, button: 0 })
    fireEvent.pointerMove(lane, { pointerId: 1, clientX: 80, clientY: 45 })
    fireEvent.pointerUp(lane, { pointerId: 1, clientX: 80, clientY: 45 })
    expect(within(lane).getAllByRole('button', { pressed: true })).toHaveLength(2)
    const first = within(lane).getByRole('button', { name: /tick 48/ })
    fireEvent.pointerDown(first, { pointerId: 1, clientX: 25, clientY: 20, button: 0 })
    fireEvent.pointerMove(lane, { pointerId: 1, clientX: 75, clientY: 20 })
    fireEvent.pointerUp(lane, { pointerId: 1, clientX: 75, clientY: 20 })
    expect(within(lane).queryByRole('button', { name: /tick 48/ })).toBeNull()
    expect(within(lane).getAllByRole('button')).toHaveLength(2)
    fireEvent.keyDown(lane, { key: 'z', ctrlKey: true })
    expect(within(lane).getAllByRole('button')).toHaveLength(3)
    expect(within(lane).getByRole('button', { name: /tick 48/ })).toBeTruthy()
    fireEvent.keyDown(lane, { key: 'z', ctrlKey: true, shiftKey: true })
    expect(within(lane).getAllByRole('button')).toHaveLength(2)
  })

  it('copies and pastes at the playhead, undoing an overwritten projectile', async () => {
    let clipboard = ''
    vi.spyOn(projectileClipboard, 'writeProjectileClipboard').mockImplementation(async (text) => { clipboard = text })
    vi.spyOn(projectileClipboard, 'readProjectileClipboard').mockImplementation(async () => clipboard)
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    fireEvent.keyDown(lane, { key: 'c', ctrlKey: true })
    await waitFor(() => expect(clipboard).toContain('pw-projectile-clipboard'))
    clickAt(lane, 75)
    const originalId = within(lane).getByRole('button', { name: /tick 144/ }).getAttribute('data-projectile-id')
    fireEvent.keyDown(lane, { key: 'v', ctrlKey: true })
    await waitFor(() => expect(within(lane).getByRole('button', { name: /tick 144/ }).getAttribute('data-projectile-id')).not.toBe(originalId))
    fireEvent.keyDown(lane, { key: 'z', ctrlKey: true })
    expect(within(lane).getByRole('button', { name: /tick 144/ }).getAttribute('data-projectile-id')).toBe(originalId)
  })

  it('reports malformed clipboard data without changing projectiles', async () => {
    vi.spyOn(projectileClipboard, 'readProjectileClipboard').mockResolvedValue('not JSON')
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    fireEvent.keyDown(lane, { key: 'v', metaKey: true })
    expect(await screen.findByText('Clipboard does not contain valid projectile data.')).toBeTruthy()
    expect(within(lane).getAllByRole('button')).toHaveLength(1)
  })

  it('keeps form-control arrow keys from nudging selected projectiles', () => {
    render(<EditorWorkspace score={previewScore as NormalizedScore} />)
    const lane = screen.getByTestId('track-projectiles')
    clickAt(lane, 25)
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Tempo' }), { key: 'ArrowRight' })
    expect(within(lane).getByRole('button', { name: /tick 48/ })).toBeTruthy()
  })
})
