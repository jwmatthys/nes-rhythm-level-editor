// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { message, open, save } from '@tauri-apps/plugin-dialog'
import preview from './app/fixtures/preview-score.json'
import { importMusicXmlWithSource } from './importer/musicXmlImporter'
import { deserializeProjectContainer } from './app/projectContainer'
import { createInitialEditorSession } from './app/editorSession'
import { ProjectSession } from './app/projectSession'
import type { NormalizedScore } from './domain/types'
import App from './App'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  setTitle: vi.fn(),
  destroy: vi.fn(),
  onCloseRequested: vi.fn(),
  listen: vi.fn(),
}))
vi.mock('@tauri-apps/api/core', async (original) => ({
  ...await original<typeof import('@tauri-apps/api/core')>(),
  isTauri: () => true,
  invoke: mocks.invoke,
}))
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    setTitle: mocks.setTitle, destroy: mocks.destroy, onCloseRequested: mocks.onCloseRequested,
  }),
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn(), message: vi.fn() }))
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

let files: Map<string, Uint8Array>
beforeEach(() => {
  files = new Map()
  mocks.onCloseRequested.mockResolvedValue(vi.fn())
  mocks.listen.mockResolvedValue(vi.fn())
  mocks.setTitle.mockResolvedValue(undefined)
  mocks.destroy.mockResolvedValue(undefined)
  mocks.invoke.mockImplementation(async (command: string, args: unknown, options?: { headers: Record<string, string> }) => {
    if (command === 'write_project_file') {
      if (!(args instanceof Uint8Array)) throw new Error('Expected bytes')
      files.set(decodeURIComponent(options!.headers['project-path']), args.slice())
      return
    }
    if (command === 'read_project_file' && typeof args === 'object' && args !== null && 'path' in args) {
      const contents = files.get(String(args.path))
      if (!contents) throw { code: 'not_found', message: 'File unavailable' }
      return contents.slice().buffer
    }
    throw new Error(`Unexpected command ${command}`)
  })
  vi.mocked(importMusicXmlWithSource).mockResolvedValue({
    result: { success: true, score: preview as NormalizedScore },
    source: { kind: 'musicxml', bytes: new Uint8Array([1, 2, 3]) },
  })
})
afterEach(() => { cleanup(); vi.resetAllMocks() })

async function importProject() {
  vi.mocked(open).mockResolvedValueOnce('/source.musicxml')
  render(<App />)
  fireEvent.click(screen.getByRole('button', { name: 'New Project' }))
  return await screen.findByRole('combobox', { name: 'Tempo' }) as HTMLSelectElement
}

function chooseFileAction(name: string) {
  const actions: Record<string, string> = {
    'New Project': 'project-new',
    'Open Project': 'project-open',
    'Save Project': 'project-save',
    'Save As': 'project-save-as',
    'Welcome Screen': 'project-welcome',
  }
  const handler = mocks.listen.mock.calls.find(([event]) => event === 'project-menu-action')?.[1]
  if (!handler || !actions[name]) throw new Error(`Unknown native menu action: ${name}`)
  act(() => { handler({ payload: actions[name] }) })
}

async function firstSave(path = '/first.pwnme') {
  vi.mocked(save).mockResolvedValueOnce(path)
  chooseFileAction('Save Project')
  await waitFor(() => expect(files.has(path)).toBe(true))
  await waitFor(() => expect(screen.getByText(path.split('/').pop()!)).toBeTruthy())
}

describe('manual project workflow', () => {
  it('uses native project menu commands without an editor File button', async () => {
    vi.mocked(open).mockResolvedValueOnce('/source.musicxml')
    render(<App />)
    chooseFileAction('New Project')
    await screen.findByRole('combobox', { name: 'Tempo' })
    expect(screen.queryByText('File')).toBeNull()
    expect(document.title).toBe('Untitled * | NES Music Level Editor')
    expect(importMusicXmlWithSource).toHaveBeenCalledOnce()
  })

  it('keeps new project and welcome actions in the native menu with unsaved-change protection', async () => {
    const tempo = await importProject()
    expect(screen.queryByRole('button', { name: 'New Project' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Return to welcome screen' })).toBeNull()

    vi.mocked(open).mockResolvedValueOnce('/another.musicxml')
    vi.mocked(message).mockResolvedValueOnce('Cancel').mockResolvedValueOnce('Discard Changes')
    chooseFileAction('New Project')
    await waitFor(() => expect(message).toHaveBeenCalledOnce())
    expect(screen.getByRole('combobox', { name: 'Tempo' })).toBe(tempo)

    chooseFileAction('Welcome Screen')
    await screen.findByRole('button', { name: 'New Project' })
    expect(screen.getByRole('button', { name: 'Open Project' })).toBeTruthy()
    expect(message).toHaveBeenCalledTimes(2)
  })

  it('prevents overlapping file dialogs', async () => {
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

  it('saves the first time through the dialog, then reuses the path and preserves undo', async () => {
    const tempo = await importProject()
    fireEvent.change(tempo, { target: { value: '180' } })
    expect(screen.getByText('Untitled *')).toBeTruthy()
    await firstSave()
    expect(save).toHaveBeenCalledOnce()
    expect(vi.mocked(save).mock.calls[0][0]).toMatchObject({ defaultPath: 'Untitled.pwnme' })
    expect((await deserializeProjectContainer(files.get('/first.pwnme')!)).project.tempo).toBe(180)
    fireEvent.keyDown(tempo, { key: 'z', metaKey: true })
    // Undo is handled outside editable controls, so use the workspace.
    fireEvent.keyDown(screen.getByRole('main'), { key: 'z', metaKey: true })
    expect(tempo.value).toBe('120')
    chooseFileAction('Save Project')
    await waitFor(async () => expect((await deserializeProjectContainer(files.get('/first.pwnme')!)).project.tempo).toBe(120))
    expect(save).toHaveBeenCalledOnce()
  })

  it('keeps unsaved state when the first save is cancelled or writing fails', async () => {
    await importProject()
    vi.mocked(save).mockResolvedValueOnce(null)
    chooseFileAction('Save Project')
    await waitFor(() => expect(save).toHaveBeenCalledOnce())
    expect(files.size).toBe(0)
    expect(screen.getByText('Untitled *')).toBeTruthy()
    vi.mocked(save).mockResolvedValueOnce('/bad.pwnme')
    mocks.invoke.mockRejectedValueOnce({ code: 'permission_denied', message: 'private details' })
    chooseFileAction('Save Project')
    expect((await screen.findByRole('alert')).textContent).toContain('Permission denied')
    expect(screen.getByText('Untitled *')).toBeTruthy()
    expect(files.size).toBe(0)
  })

  it('saves a separate copy and keeps the original path on cancellation or failure', async () => {
    const tempo = await importProject()
    await firstSave()
    const original = files.get('/first.pwnme')!.slice()
    fireEvent.change(tempo, { target: { value: '180' } })
    vi.mocked(save).mockResolvedValueOnce(null)
    chooseFileAction('Save As')
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    expect(screen.getByText(/first\.pwnme · Modified/)).toBeTruthy()
    vi.mocked(save).mockResolvedValueOnce('/second.pwnme')
    chooseFileAction('Save As')
    await waitFor(() => expect(files.has('/second.pwnme')).toBe(true))
    await waitFor(() => expect(screen.getByText('second.pwnme')).toBeTruthy())
    expect(files.get('/first.pwnme')).toEqual(original)
    expect((await deserializeProjectContainer(files.get('/second.pwnme')!)).project.tempo).toBe(180)
  })

  it('refuses Save As to the current file and retains the original on failure', async () => {
    const tempo = await importProject()
    await firstSave()
    const original = files.get('/first.pwnme')!.slice()
    fireEvent.change(tempo, { target: { value: '180' } })
    vi.mocked(save).mockResolvedValueOnce('/FIRST.pwnme')
    chooseFileAction('Save As')
    expect((await screen.findByRole('alert')).textContent).toContain('different file')
    expect(files.get('/first.pwnme')).toEqual(original)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    vi.mocked(save).mockResolvedValueOnce('/second.pwnme')
    mocks.invoke.mockRejectedValueOnce({ code: 'io_error', message: 'disk failure' })
    chooseFileAction('Save As')
    expect((await screen.findByRole('alert')).textContent).toContain('Could not save')
    expect(files.get('/first.pwnme')).toEqual(original)
    expect(files.has('/second.pwnme')).toBe(false)
    expect(screen.getByText(/first\.pwnme · Modified/)).toBeTruthy()
  })

  it('opens saved data without the importer and rejects corrupt projects without replacing edits', async () => {
    const tempo = await importProject()
    fireEvent.change(tempo, { target: { value: '180' } })
    await firstSave()
    vi.mocked(open).mockResolvedValueOnce('/first.pwnme')
    chooseFileAction('Open Project')
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Tempo' })).not.toBe(tempo))
    expect((screen.getByRole('combobox', { name: 'Tempo' }) as HTMLSelectElement).value).toBe('180')
    expect(importMusicXmlWithSource).toHaveBeenCalledOnce()
    expect(screen.getByText('Untitled')).toBeTruthy()
    fireEvent.change(screen.getByRole('combobox', { name: 'Tempo' }), { target: { value: '210' } })
    files.set('/corrupt.pwnme', new Uint8Array([1, 2, 3]))
    vi.mocked(open).mockResolvedValueOnce('/corrupt.pwnme')
    chooseFileAction('Open Project')
    expect((await screen.findByRole('alert')).textContent).toContain('not a valid project file')
    expect((screen.getByRole('combobox', { name: 'Tempo' }) as HTMLSelectElement).value).toBe('210')
    expect(message).not.toHaveBeenCalled()
  })

  it('opens a self-contained MXL project directly from the welcome screen', async () => {
    const source = new Uint8Array([0x50, 0x4b, 0, 0xff])
    const stored = new ProjectSession(createInitialEditorSession(preview as NormalizedScore, { kind: 'mxl', bytes: source }))
    await stored.save('/existing.pwnme')
    vi.mocked(open).mockResolvedValueOnce('/existing.pwnme')
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Project' }))
    await screen.findByRole('combobox', { name: 'Tempo' })
    expect(screen.getByText('existing.pwnme')).toBeTruthy()
    expect(screen.getByText('Untitled')).toBeTruthy()
    expect(importMusicXmlWithSource).not.toHaveBeenCalled()
    expect((await deserializeProjectContainer(files.get('/existing.pwnme')!)).source.bytes).toEqual(source)
  })

  it.each(['Cancel', 'Discard Changes', 'Save'] as const)('handles %s when replacing a dirty project', async (choice) => {
    const tempo = await importProject()
    await firstSave()
    fireEvent.change(tempo, { target: { value: '180' } })
    vi.mocked(open).mockResolvedValueOnce('/first.pwnme')
    vi.mocked(message).mockResolvedValueOnce(choice)
    chooseFileAction('Open Project')
    await waitFor(() => expect(message).toHaveBeenCalledOnce())
    if (choice === 'Cancel') {
      expect(tempo.value).toBe('180')
      expect(screen.getByText(/first\.pwnme · Modified/)).toBeTruthy()
    } else {
      await waitFor(() => expect(screen.getByRole('combobox', { name: 'Tempo' })).not.toBe(tempo))
      const restored = screen.getByRole('combobox', { name: 'Tempo' }) as HTMLSelectElement
      expect(restored.value).toBe(choice === 'Save' ? '180' : '120')
      expect((await deserializeProjectContainer(files.get('/first.pwnme')!)).project.tempo)
        .toBe(choice === 'Save' ? 180 : 120)
    }
  })

  it('does not replace the current project when the requested save fails', async () => {
    const tempo = await importProject()
    await firstSave()
    fireEvent.change(tempo, { target: { value: '180' } })
    vi.mocked(open).mockResolvedValueOnce('/first.pwnme')
    vi.mocked(message).mockResolvedValueOnce('Save')
    mocks.invoke.mockImplementationOnce(async (command: string, args: { path: string }) => {
      expect(command).toBe('read_project_file')
      return files.get(args.path)!.slice().buffer
    }).mockRejectedValueOnce({ code: 'io_error', message: 'disk failure' })
    chooseFileAction('Open Project')
    expect((await screen.findByRole('alert')).textContent).toContain('Could not save')
    expect(tempo.value).toBe('180')
    expect(screen.getByText(/first\.pwnme · Modified/)).toBeTruthy()
  })

  it('asks again if the project changes while the unsaved-changes dialog is pending', async () => {
    const tempo = await importProject()
    await firstSave()
    fireEvent.change(tempo, { target: { value: '180' } })
    let answer!: (value: string) => void
    vi.mocked(message)
      .mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
      .mockResolvedValueOnce('Cancel')
    vi.mocked(open).mockResolvedValueOnce('/first.pwnme')
    chooseFileAction('Open Project')
    await waitFor(() => expect(message).toHaveBeenCalledOnce())
    fireEvent.change(tempo, { target: { value: '210' } })
    await act(async () => { answer('Discard Changes') })
    await waitFor(() => expect(message).toHaveBeenCalledTimes(2))
    expect(tempo.value).toBe('210')
    expect(screen.getByText(/first\.pwnme · Modified/)).toBeTruthy()
  })

  it('protects unsaved changes when the editor window closes', async () => {
    await importProject()
    await waitFor(() => expect(mocks.onCloseRequested).toHaveBeenCalled())
    const closeRequested = mocks.onCloseRequested.mock.calls[0][0]
    const event = { preventDefault: vi.fn() }
    vi.mocked(message).mockResolvedValueOnce('Cancel').mockResolvedValueOnce('Discard Changes')
    await act(async () => { closeRequested(event) })
    expect(event.preventDefault).toHaveBeenCalled()
    expect(mocks.destroy).not.toHaveBeenCalled()
    await act(async () => { closeRequested(event) })
    await waitFor(() => expect(mocks.destroy).toHaveBeenCalledOnce())
  })

  it('does not call native write for an invalid project snapshot', async () => {
    vi.mocked(open).mockResolvedValueOnce('/source.musicxml')
    vi.mocked(importMusicXmlWithSource).mockResolvedValueOnce({
      result: { success: true, score: preview as NormalizedScore },
      source: { kind: 'musicxml', bytes: new Uint8Array() },
    })
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'New Project' }))
    await screen.findByRole('combobox', { name: 'Tempo' })
    vi.mocked(save).mockResolvedValueOnce('/bad.pwnme')
    chooseFileAction('Save Project')
    expect((await screen.findByRole('alert')).textContent).toContain('data is invalid')
    expect(mocks.invoke).not.toHaveBeenCalled()
    expect(files.size).toBe(0)
  })

  it('queues a repeated save and writes the newer revision after the first write', async () => {
    const tempo = await importProject()
    await firstSave()
    let release!: () => void
    let started!: () => void
    const begun = new Promise<void>((resolve) => { started = resolve })
    const pending = new Promise<void>((resolve) => { release = resolve })
    mocks.invoke.mockImplementationOnce(async (_command: string, bytes: Uint8Array) => {
      started()
      await pending
      files.set('/first.pwnme', bytes.slice())
    })
    fireEvent.change(tempo, { target: { value: '180' } })
    chooseFileAction('Save Project')
    await begun
    fireEvent.change(tempo, { target: { value: '210' } })
    chooseFileAction('Save Project')
    await act(async () => { release() })
    await waitFor(async () => expect((await deserializeProjectContainer(files.get('/first.pwnme')!)).project.tempo).toBe(210))
    await waitFor(() => expect(screen.getByText('first.pwnme')).toBeTruthy())
  })
})
