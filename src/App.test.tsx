// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ask, open } from '@tauri-apps/plugin-dialog'
import preview from './app/fixtures/preview-score.json'
import { importMusicXmlWithSource } from './importer/musicXmlImporter'
import type { NormalizedScore } from './domain/types'
import App from './App'

vi.mock('@tauri-apps/api/core', async (original) => ({
  ...await original<typeof import('@tauri-apps/api/core')>(),
  isTauri: () => true,
}))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), ask: vi.fn() }))
vi.mock('./importer/musicXmlImporter', () => ({ importMusicXmlWithSource: vi.fn() }))

class TestResizeObserver implements ResizeObserver {
  private readonly callback: ResizeObserverCallback
  constructor(callback: ResizeObserverCallback) { this.callback = callback }
  observe(target: Element) {
    this.callback([{ target, contentRect: { width: 800 } as DOMRectReadOnly } as ResizeObserverEntry], this)
  }
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', TestResizeObserver)
afterEach(() => { cleanup(); vi.resetAllMocks() })

describe('active project replacement', () => {
  it('does not open overlapping import dialogs', async () => {
    let cancel!: (value: null) => void
    vi.mocked(open).mockReturnValueOnce(new Promise<null>((resolve) => { cancel = resolve }))
    render(<App />)
    const button = screen.getByRole('button', { name: 'New Project' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(open).toHaveBeenCalledOnce()
    cancel(null)
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
  })

  it('keeps unsaved edits if replacement is cancelled', async () => {
    vi.mocked(open).mockResolvedValue('/source.musicxml')
    vi.mocked(importMusicXmlWithSource).mockResolvedValue({
      result: { success: true, score: preview as NormalizedScore },
      source: { kind: 'musicxml', bytes: new Uint8Array([1, 2, 3]) },
    })
    vi.mocked(ask).mockResolvedValue(false)
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'New Project' }))
    const tempo = await screen.findByRole('combobox', { name: 'Tempo' }) as HTMLSelectElement
    fireEvent.change(tempo, { target: { value: '180' } })
    fireEvent.click(screen.getByRole('button', { name: 'New Project' }))
    await waitFor(() => expect(ask).toHaveBeenCalledOnce())
    expect(tempo.value).toBe('180')
  })
})
