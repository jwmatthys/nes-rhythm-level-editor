// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { message, open, save } from '@tauri-apps/plugin-dialog'
import preview from './app/fixtures/preview-score.json'
import { importMusicXmlWithSource } from './importer/musicXmlImporter'
import { deserializeProjectContainer, serializeProjectContainer } from './app/projectContainer'
import { createInitialEditorSession } from './app/editorSession'
import { createProjectSnapshot, ProjectSession } from './app/projectSession'
import type { NormalizedScore } from './domain/types'
import App from './App'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  setTitle: vi.fn(),
  setSize: vi.fn(),
  center: vi.fn(),
  isFocused: vi.fn(),
  setWebviewFocus: vi.fn(),
  setResizable: vi.fn(),
  isFullscreen: vi.fn(),
  setFullscreen: vi.fn(),
  isMaximized: vi.fn(),
  unmaximize: vi.fn(),
  destroy: vi.fn(),
  onCloseRequested: vi.fn(),
  listen: vi.fn(),
}))
vi.mock('@tauri-apps/api/core', async (original) => ({
  ...await original<typeof import('@tauri-apps/api/core')>(),
  isTauri: () => true,
  invoke: mocks.invoke,
}))
vi.mock('@tauri-apps/api/window', async (original) => ({
  ...await original<typeof import('@tauri-apps/api/window')>(),
  getCurrentWindow: () => ({
    setTitle: mocks.setTitle,
    setSize: mocks.setSize,
    center: mocks.center,
    isFocused: mocks.isFocused,
    setResizable: mocks.setResizable,
    isFullscreen: mocks.isFullscreen,
    setFullscreen: mocks.setFullscreen,
    isMaximized: mocks.isMaximized,
    unmaximize: mocks.unmaximize,
    destroy: mocks.destroy,
    onCloseRequested: mocks.onCloseRequested,
  }),
}))
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ setFocus: mocks.setWebviewFocus }),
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
let recoveryFiles: Map<string, Uint8Array>
let recentPaths: string[]

function recoveryRecord(metadata: object, bytes: Uint8Array): Uint8Array {
  const header = new TextEncoder().encode(JSON.stringify(metadata))
  const record = new Uint8Array(4 + header.length + bytes.length)
  new DataView(record.buffer).setUint32(0, header.length, true)
  record.set(header, 4)
  record.set(bytes, 4 + header.length)
  return record
}

async function addRecovery(tempo = 180): Promise<string> {
  const project = new ProjectSession(createInitialEditorSession(preview as NormalizedScore, {
    kind: 'mxl', bytes: new Uint8Array([0x50, 0x4b, 0xff]),
  }))
  project.dispatch({ type: 'set-tempo', tempo })
  const state = project.getSnapshot()
  const snapshot = await createProjectSnapshot(state.session, state.projectId)
  recoveryFiles.set(state.projectId, recoveryRecord({
    projectId: state.projectId, snapshotId: crypto.randomUUID(), revision: state.revision,
    createdAt: '2026-01-01T00:00:00.000Z', originalPath: '/missing.pwnme', title: state.session.metadata.title,
  }, await serializeProjectContainer(snapshot)))
  return state.projectId
}

beforeEach(() => {
  window.localStorage.clear()
  files = new Map()
  recoveryFiles = new Map()
  recentPaths = []
  mocks.onCloseRequested.mockResolvedValue(vi.fn())
  mocks.listen.mockResolvedValue(vi.fn())
  mocks.setTitle.mockResolvedValue(undefined)
  mocks.setSize.mockResolvedValue(undefined)
  mocks.center.mockResolvedValue(undefined)
  mocks.isFocused.mockResolvedValue(true)
  mocks.setWebviewFocus.mockResolvedValue(undefined)
  mocks.setResizable.mockResolvedValue(undefined)
  mocks.isFullscreen.mockResolvedValue(false)
  mocks.setFullscreen.mockResolvedValue(undefined)
  mocks.isMaximized.mockResolvedValue(false)
  mocks.unmaximize.mockResolvedValue(undefined)
  mocks.destroy.mockResolvedValue(undefined)
  mocks.invoke.mockImplementation(async (command: string, args: unknown, options?: { headers: Record<string, string> }) => {
    if (command === 'initialize_recent_projects') return
    if (command === 'set_playback_menu_locked') return
    if (command === 'record_recent_project' && typeof args === 'object' && args !== null && 'path' in args) {
      const path = String(args.path)
      recentPaths = [path, ...recentPaths.filter((entry) => entry !== path)].slice(0, 10)
      return
    }
    if (command === 'select_recent_project' && typeof args === 'object' && args !== null && 'index' in args) {
      return recentPaths[Number(args.index)]
    }
    if (command === 'remove_recent_project' && typeof args === 'object' && args !== null && 'path' in args) {
      recentPaths = recentPaths.filter((entry) => entry !== String(args.path))
      return
    }
    if (command === 'clear_recent_projects') { recentPaths = []; return }
    if (command === 'list_recoveries') return [...recoveryFiles.keys()]
    if (command === 'read_recovery' && typeof args === 'object' && args !== null && 'id' in args) {
      const contents = recoveryFiles.get(String(args.id))
      if (!contents) throw new Error('Recovery unavailable')
      return contents.slice().buffer
    }
    if (command === 'delete_recovery' && typeof args === 'object' && args !== null && 'id' in args) {
      recoveryFiles.delete(String(args.id))
      return
    }
    if (command === 'write_recovery' && args instanceof Uint8Array) {
      const metadata = JSON.parse(decodeURIComponent(options!.headers['recovery-metadata']))
      recoveryFiles.set(metadata.projectId, recoveryRecord(metadata, args))
      return
    }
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
  fireEvent.click(await screen.findByRole('button', { name: 'New Project' }))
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
  if (!actions[name]) throw new Error(`Unknown native menu action: ${name}`)
  chooseMenuAction(actions[name])
}

function chooseMenuAction(action: string) {
  const handler = mocks.listen.mock.calls.find(([event]) => event === 'project-menu-action')?.[1]
  if (!handler) throw new Error('Native menu handler is not installed')
  act(() => { handler({ payload: action }) })
}

async function firstSave(path = '/first.pwnme') {
  vi.mocked(save).mockResolvedValueOnce(path)
  chooseFileAction('Save Project')
  await waitFor(() => expect(files.has(path)).toBe(true))
  await waitFor(() => expect(screen.getByText(path.split('/').pop()!)).toBeTruthy())
}

describe('playback project command lock', () => {
  it('blocks native menu actions during startup while still allowing window close', async () => {
    const original = globalThis.AudioContext
    const close = vi.fn(async () => {})
    vi.stubGlobal('AudioContext', class {
      state: AudioContextState = 'suspended'
      resume() { return new Promise<void>(() => {}) }
      close = close
    })
    try {
      await importProject()
      fireEvent.click(screen.getByRole('button', { name: 'Play' }))
      await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('set_playback_menu_locked', { locked: true }))
      const opens = vi.mocked(open).mock.calls.length
      for (const action of ['project-new', 'project-open', 'recent-open-0', 'project-save', 'project-save-as', 'project-welcome', 'project-information']) {
        chooseMenuAction(action)
      }
      expect(open).toHaveBeenCalledTimes(opens)
      expect(save).not.toHaveBeenCalled()
      expect(screen.queryByRole('dialog', { name: 'Project Information' })).toBeNull()
      expect(screen.getByRole('combobox', { name: 'Tempo' }).hasAttribute('disabled')).toBe(true)
      vi.mocked(message).mockResolvedValueOnce('Cancel')
      const closeHandler = mocks.onCloseRequested.mock.calls[0][0]
      act(() => { closeHandler({ preventDefault: vi.fn() }) })
      await waitFor(() => expect(message).toHaveBeenCalled())
      expect(close).toHaveBeenCalledOnce()
      expect(mocks.destroy).not.toHaveBeenCalled()
      await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('set_playback_menu_locked', { locked: false }))
    } finally {
      vi.stubGlobal('AudioContext', original)
    }
  })

  it('does not start playback while a project operation is pending', async () => {
    await importProject()
    let cancel!: (path: null) => void
    vi.mocked(open).mockReturnValueOnce(new Promise((resolve) => { cancel = resolve }))
    chooseMenuAction('project-open')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Play' }).hasAttribute('disabled')).toBe(true))
    fireEvent.keyDown(document.body, { key: ' ' })
    expect(screen.getByRole('button', { name: 'Stop' }).hasAttribute('disabled')).toBe(true)
    await act(async () => { cancel(null); await Promise.resolve() })
    expect(screen.getByRole('button', { name: 'Play' }).hasAttribute('disabled')).toBe(false)
  })
})

describe('Windows project shortcuts', () => {
  beforeEach(() => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function shortcut(key: string, options: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', {
      key, ctrlKey: true, bubbles: true, cancelable: true, ...options,
    })
    fireEvent(window, event)
    return event
  }

  it.each([
    ['n', 'MusicXML'],
    ['o', 'NES Music Level Editor Project'],
  ])('opens the correct picker with Ctrl+%s', async (key, filterName) => {
    vi.mocked(open).mockResolvedValueOnce(null)
    render(<App />)
    await screen.findByRole('button', { name: 'New Project' })
    expect(shortcut(key).defaultPrevented).toBe(true)
    await waitFor(() => expect(open).toHaveBeenCalledOnce())
    expect(vi.mocked(open).mock.calls[0][0]).toMatchObject({
      filters: [{ name: filterName }],
    })
  })

  it('saves and saves as through the existing project workflow', async () => {
    const tempo = await importProject()
    vi.mocked(save).mockResolvedValueOnce('/first.pwnme')
    expect(shortcut('s').defaultPrevented).toBe(true)
    await waitFor(() => expect(files.has('/first.pwnme')).toBe(true))
    await waitFor(() => expect(screen.getByText('first.pwnme')).toBeTruthy())
    fireEvent.change(tempo, { target: { value: '180' } })
    expect(shortcut('s').defaultPrevented).toBe(true)
    await waitFor(async () => expect((await deserializeProjectContainer(files.get('/first.pwnme')!)).project.tempo).toBe(180))
    vi.mocked(save).mockResolvedValueOnce('/second.pwnme')
    expect(shortcut('S', { shiftKey: true }).defaultPrevented).toBe(true)
    await waitFor(() => expect(files.has('/second.pwnme')).toBe(true))
    expect(vi.mocked(save).mock.calls[1][0]).toMatchObject({ title: 'Save Project As' })
  })

  it('protects unsaved changes on Ctrl+Q', async () => {
    await importProject()
    vi.mocked(message).mockResolvedValueOnce('Cancel').mockResolvedValueOnce('Discard Changes')
    expect(shortcut('q').defaultPrevented).toBe(true)
    await waitFor(() => expect(message).toHaveBeenCalledOnce())
    expect(mocks.destroy).not.toHaveBeenCalled()
    expect(shortcut('q').defaultPrevented).toBe(true)
    await waitFor(() => expect(mocks.destroy).toHaveBeenCalledOnce())
  })

  it('respects the project information dialog while handling shortcuts', async () => {
    await importProject()
    chooseMenuAction('project-information')
    const title = screen.getByLabelText('Title')
    const saveEvent = new KeyboardEvent('keydown', {
      key: 's', ctrlKey: true, bubbles: true, cancelable: true,
    })
    fireEvent(title, saveEvent)
    expect(saveEvent.defaultPrevented).toBe(true)
    expect(save).not.toHaveBeenCalled()
    const quitEvent = new KeyboardEvent('keydown', {
      key: 'q', ctrlKey: true, bubbles: true, cancelable: true,
    })
    fireEvent(title, quitEvent)
    expect(screen.queryByRole('dialog', { name: 'Project Information' })).toBeNull()
    expect(mocks.destroy).not.toHaveBeenCalled()
  })

  it('ignores repeated keys and unrelated modifier combinations', async () => {
    render(<App />)
    await screen.findByRole('button', { name: 'New Project' })
    expect(shortcut('n', { repeat: true }).defaultPrevented).toBe(true)
    expect(shortcut('n', { altKey: true }).defaultPrevented).toBe(false)
    expect(shortcut('n', { shiftKey: true }).defaultPrevented).toBe(false)
    expect(shortcut('n', { metaKey: true }).defaultPrevented).toBe(false)
    expect(open).not.toHaveBeenCalled()
  })

  it('does not add the Windows handler on other platforms', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    render(<App />)
    await screen.findByRole('button', { name: 'New Project' })
    expect(shortcut('n').defaultPrevented).toBe(false)
    expect(open).not.toHaveBeenCalled()
  })
})

describe('project information', () => {
  it('validates, commits one undoable change, and preserves metadata through Save As and reopen', async () => {
    await importProject()
    await firstSave()
    const original = await deserializeProjectContainer(files.get('/first.pwnme')!)
    chooseMenuAction('project-information')
    const dialog = screen.getByRole('dialog', { name: 'Project Information' })
    const title = within(dialog).getByLabelText('Title') as HTMLInputElement
    const composer = within(dialog).getByLabelText('Composer/Author') as HTMLInputElement
    expect(title.value).toBe('Untitled')
    expect(composer.value).toBe('Unknown')
    expect(document.activeElement).toBe(title)
    fireEvent.change(title, { target: { value: '   ' } })
    fireEvent.change(composer, { target: { value: ' ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }))
    expect(within(dialog).getByText('Enter a title.')).toBeTruthy()
    expect(within(dialog).getByText('Enter a composer or author.')).toBeTruthy()
    expect(document.title).toBe('Untitled | NES Music Level Editor')
    fireEvent.change(title, { target: { value: 'x'.repeat(201) } })
    fireEvent.change(within(dialog).getByLabelText('Description'), { target: { value: 'x'.repeat(4001) } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }))
    expect(within(dialog).getByText('Use at most 200 characters.')).toBeTruthy()
    expect(within(dialog).getByText('Use at most 4000 characters.')).toBeTruthy()
    fireEvent.change(title, { target: { value: '  Fugue — 水  ' } })
    fireEvent.change(composer, { target: { value: '  J. Bach  ' } })
    fireEvent.change(within(dialog).getByLabelText('Level Difficulty'), { target: { value: 'extreme' } })
    fireEvent.change(within(dialog).getByLabelText('Description'), { target: { value: 'Notes\nSecond line' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }))
    expect(screen.queryByRole('dialog', { name: 'Project Information' })).toBeNull()
    expect(document.title).toBe('Fugue — 水 * | NES Music Level Editor')
    await waitFor(() => expect(mocks.setTitle).toHaveBeenLastCalledWith('Fugue — 水 * | NES Music Level Editor'))
    fireEvent.keyDown(screen.getByRole('main'), { key: 'z', metaKey: true })
    expect(document.title).toBe('Untitled | NES Music Level Editor')
    fireEvent.keyDown(screen.getByRole('main'), { key: 'z', metaKey: true, shiftKey: true })
    expect(document.title).toBe('Fugue — 水 * | NES Music Level Editor')
    vi.mocked(save).mockResolvedValueOnce('/metadata.pwnme')
    chooseFileAction('Save As')
    await waitFor(() => expect(files.has('/metadata.pwnme')).toBe(true))
    const saved = await deserializeProjectContainer(files.get('/metadata.pwnme')!)
    expect(saved.project).toMatchObject({
      metadata: { title: 'Fugue — 水', composer: 'J. Bach', description: 'Notes\nSecond line' },
      difficulty: 'extreme',
    })
    expect(saved.projectId).toBe(original.projectId)
    expect(saved.source.bytes).toEqual(original.source.bytes)
    vi.mocked(open).mockResolvedValueOnce('/first.pwnme')
    chooseFileAction('Open Project')
    await waitFor(() => expect(document.title).toBe('Untitled | NES Music Level Editor'))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Untitled' }) as HTMLButtonElement).disabled).toBe(false))
    vi.mocked(open).mockResolvedValueOnce('/metadata.pwnme')
    chooseFileAction('Open Project')
    await waitFor(() => expect(document.title).toBe('Fugue — 水 | NES Music Level Editor'))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Fugue — 水' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Fugue — 水' }))
    expect((screen.getByLabelText('Composer/Author') as HTMLInputElement).value).toBe('J. Bach')
    expect((screen.getByLabelText('Level Difficulty') as HTMLSelectElement).value).toBe('extreme')
    expect((screen.getByLabelText('Description') as HTMLTextAreaElement).value).toBe('Notes\nSecond line')
  })

  it('keeps drafts local, handles Escape, cancel and unchanged saves, and traps focus', async () => {
    await importProject()
    await firstSave()
    const projectTitle = screen.getByRole('button', { name: 'Untitled' })
    projectTitle.focus()
    fireEvent.click(projectTitle)
    let dialog = screen.getByRole('dialog', { name: 'Project Information' })
    const first = within(dialog).getByRole('button', { name: 'Close Project Information' })
    const last = within(dialog).getByRole('button', { name: 'Save Changes' })
    last.focus()
    fireEvent.keyDown(last, { key: 'Tab' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Draft' } })
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(document.title).toBe('Untitled | NES Music Level Editor')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Untitled' })))
    fireEvent.click(screen.getByRole('button', { name: 'Untitled' }))
    dialog = screen.getByRole('dialog', { name: 'Project Information' })
    expect((within(dialog).getByLabelText('Title') as HTMLInputElement).value).toBe('Untitled')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }))
    expect(document.title).toBe('Untitled | NES Music Level Editor')
    fireEvent.keyDown(screen.getByRole('main'), { key: 'z', metaKey: true })
    expect(document.title).toBe('Untitled | NES Music Level Editor')
    fireEvent.click(screen.getByRole('button', { name: 'Untitled' }))
    dialog = screen.getByRole('dialog', { name: 'Project Information' })
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Discard me' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(document.title).toBe('Untitled | NES Music Level Editor')
    fireEvent.click(screen.getByRole('button', { name: 'Untitled' }))
    dialog = screen.getByRole('dialog', { name: 'Project Information' })
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Close draft' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close Project Information' }))
    expect(document.title).toBe('Untitled | NES Music Level Editor')
  })
})

describe('startup recovery', () => {
  it('restores a dirty project and requires Save As before retiring its snapshot', async () => {
    const id = await addRecovery()
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Project Recovery' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'New Project' })).toBeNull()
    expect(await screen.findByText('Original file: missing.pwnme')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Recover' }))
    const tempo = await screen.findByRole('combobox', { name: 'Tempo' }) as HTMLSelectElement
    expect(tempo.value).toBe('180')
    expect(screen.getByText('Untitled *')).toBeTruthy()
    expect(recoveryFiles.has(id)).toBe(true)
    vi.mocked(save).mockResolvedValueOnce('/recovered.pwnme')
    chooseFileAction('Save Project')
    await waitFor(() => expect(files.has('/recovered.pwnme')).toBe(true))
    await waitFor(() => expect(recoveryFiles.has(id)).toBe(false))
    expect(vi.mocked(save).mock.calls[0][0]).toMatchObject({ title: 'Save Project As' })
    expect((await deserializeProjectContainer(files.get('/recovered.pwnme')!)).source.bytes)
      .toEqual(new Uint8Array([0x50, 0x4b, 0xff]))
  })

  it('preserves unresolved data on close and deletes only an explicitly discarded candidate', async () => {
    const first = await addRecovery()
    const second = await addRecovery(210)
    render(<App />)
    await screen.findByRole('button', { name: 'Discard Recovery' })
    const closeRequested = mocks.onCloseRequested.mock.calls[0][0]
    await act(async () => { closeRequested({ preventDefault: vi.fn() }) })
    expect(mocks.destroy).toHaveBeenCalledOnce()
    expect(recoveryFiles.size).toBe(2)
    fireEvent.click(screen.getByRole('button', { name: 'Discard Recovery' }))
    await waitFor(() => expect(recoveryFiles.size).toBe(1))
    expect(recoveryFiles.has(first) !== recoveryFiles.has(second)).toBe(true)
    expect(screen.getByRole('heading', { name: 'Project Recovery' })).toBeTruthy()
  })

  it('saves an earlier recovery before opening a second one', async () => {
    const first = await addRecovery()
    const second = await addRecovery(210)
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Recover' }))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Recover' }) as HTMLButtonElement).disabled).toBe(false))
    vi.mocked(save).mockResolvedValueOnce(null).mockResolvedValueOnce('/first-recovered.pwnme')
    fireEvent.click(screen.getByRole('button', { name: 'Recover' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(recoveryFiles.size).toBe(2)
    await waitFor(() => expect((screen.getByRole('button', { name: 'Recover' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Recover' }))
    await screen.findByRole('combobox', { name: 'Tempo' })
    expect(files.has('/first-recovered.pwnme')).toBe(true)
    expect(recoveryFiles.size).toBe(1)
    expect(recoveryFiles.has(first) !== recoveryFiles.has(second)).toBe(true)
    expect(screen.getByText('Untitled *')).toBeTruthy()
  })

  it('preserves both candidates if saving an earlier recovery fails', async () => {
    const first = await addRecovery()
    const second = await addRecovery(210)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Recover' }))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Recover' }) as HTMLButtonElement).disabled).toBe(false))
    vi.mocked(save).mockResolvedValueOnce('/first-recovered.pwnme')
    mocks.invoke.mockRejectedValueOnce({ code: 'permission_denied', message: 'denied' })
    fireEvent.click(screen.getByRole('button', { name: 'Recover' }))
    expect(await screen.findByText('The recovery could not be restored. Its data has been preserved.')).toBeTruthy()
    expect(recoveryFiles.has(first)).toBe(true)
    expect(recoveryFiles.has(second)).toBe(true)
    expect(files.has('/first-recovered.pwnme')).toBe(false)
    log.mockRestore()
  })

  it('preserves a validated candidate when session restoration fails', async () => {
    const id = await addRecovery()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const restore = vi.spyOn(ProjectSession.prototype, 'restore').mockRejectedValueOnce(new Error('restore failed'))
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Recover' }))
    expect(await screen.findByText('The recovery could not be restored. Its data has been preserved.')).toBeTruthy()
    expect(recoveryFiles.has(id)).toBe(true)
    expect(screen.getByRole('heading', { name: 'Project Recovery' })).toBeTruthy()
    restore.mockRestore()
    log.mockRestore()
  })

  it('keeps damaged recovery data when discard fails', async () => {
    const id = crypto.randomUUID()
    recoveryFiles.set(id, new Uint8Array([1, 2, 3]))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<App />)
    expect(await screen.findByText('This recovery is damaged or unavailable.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Recover' }) as HTMLButtonElement).disabled).toBe(true)
    mocks.invoke.mockRejectedValueOnce({ code: 'permission_denied', message: 'denied' })
    fireEvent.click(screen.getByRole('button', { name: 'Discard Recovery' }))
    expect(await screen.findByText('The recovery could not be discarded. Its data has been preserved.')).toBeTruthy()
    expect(recoveryFiles.has(id)).toBe(true)
    log.mockRestore()
  })
})

describe('manual project workflow', () => {
  it('requires an upgraded copy before editing a legacy project', async () => {
    const original = new ProjectSession(createInitialEditorSession(preview as NormalizedScore, {
      kind: 'musicxml', bytes: new Uint8Array([1, 2, 3]),
    }))
    const legacy = await serializeProjectContainer(await createProjectSnapshot(original.getSnapshot().session))
    files.set('/legacy.pwnme', legacy.slice())
    vi.mocked(open).mockResolvedValueOnce('/legacy.pwnme')
    vi.mocked(message).mockResolvedValueOnce('Save a Copy')
    vi.mocked(save).mockResolvedValueOnce('/copy.pwnme')
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open Project' }))
    await screen.findByRole('combobox', { name: 'Tempo' })
    expect(files.get('/legacy.pwnme')).toEqual(legacy)
    const upgraded = await deserializeProjectContainer(files.get('/copy.pwnme')!)
    expect(upgraded.projectId).toBeDefined()
    await waitFor(() => expect(recentPaths).toEqual(['/copy.pwnme']))
    const write = mocks.invoke.mock.calls.find(([command]) => command === 'write_project_file')
    expect(write?.[2].headers['protected-project-path']).toBe(encodeURIComponent('/legacy.pwnme'))
  })

  it('does not open or modify a legacy project when its upgrade is cancelled', async () => {
    const original = new ProjectSession(createInitialEditorSession(preview as NormalizedScore, {
      kind: 'musicxml', bytes: new Uint8Array([1, 2, 3]),
    }))
    const legacy = await serializeProjectContainer(await createProjectSnapshot(original.getSnapshot().session))
    files.set('/legacy.pwnme', legacy.slice())
    vi.mocked(open).mockResolvedValueOnce('/legacy.pwnme')
    vi.mocked(message).mockResolvedValueOnce('Cancel')
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open Project' }))
    await waitFor(() => expect(message).toHaveBeenCalledOnce())
    expect(screen.getByRole('button', { name: 'Open Project' })).toBeTruthy()
    expect(files.get('/legacy.pwnme')).toEqual(legacy)
    expect(save).not.toHaveBeenCalled()
    expect(recentPaths).toEqual([])
  })

  describe('recent project workflow', () => {
    it('records saves, reopens through the existing workflow, and protects dirty edits', async () => {
      await importProject()
      await firstSave('/one.pwnme')
      vi.mocked(save).mockResolvedValueOnce('/two.pwnme')
      chooseFileAction('Save As')
      await waitFor(() => expect(recentPaths).toEqual(['/two.pwnme', '/one.pwnme']))
      chooseMenuAction('recent-open-1')
      await waitFor(() => expect(recentPaths).toEqual(['/one.pwnme', '/two.pwnme']))
      const tempo = screen.getByRole('combobox', { name: 'Tempo' }) as HTMLSelectElement
      fireEvent.change(tempo, { target: { value: '180' } })
      vi.mocked(message).mockResolvedValueOnce('Cancel')
      chooseMenuAction('recent-open-1')
      await waitFor(() => expect(message).toHaveBeenCalledOnce())
      expect(tempo.value).toBe('180')
      expect(recentPaths).toEqual(['/one.pwnme', '/two.pwnme'])
      expect(screen.getByText(/one\.pwnme · Modified/)).toBeTruthy()
    })

    it('offers to remove a missing project without changing the session or recovery', async () => {
      const tempo = await importProject()
      await firstSave()
      fireEvent.change(tempo, { target: { value: '180' } })
      const id = await addRecovery()
      recentPaths.unshift('/missing.pwnme')
      vi.mocked(message).mockResolvedValueOnce('Keep').mockResolvedValueOnce('Remove')
      chooseMenuAction('recent-open-0')
      await waitFor(() => expect(message).toHaveBeenCalledOnce())
      expect(recentPaths[0]).toBe('/missing.pwnme')
      await waitFor(() => expect(screen.getByRole('combobox', { name: 'Tempo' })).toBe(tempo))
      chooseMenuAction('recent-open-0')
      await waitFor(() => expect(recentPaths).not.toContain('/missing.pwnme'))
      expect(tempo.value).toBe('180')
      expect(recoveryFiles.has(id)).toBe(true)
    })

    it('keeps corrupt projects listed and clears only recent history', async () => {
      const tempo = await importProject()
      await firstSave()
      const id = await addRecovery()
      files.set('/damaged.pwnme', new Uint8Array([1, 2, 3]))
      recentPaths.unshift('/damaged.pwnme')
      chooseMenuAction('recent-open-0')
      expect((await screen.findByRole('alert')).textContent).toContain('not a valid project file')
      expect(recentPaths).toContain('/damaged.pwnme')
      expect(screen.getByRole('combobox', { name: 'Tempo' })).toBe(tempo)
      chooseMenuAction('recent-clear')
      await waitFor(() => expect(recentPaths).toEqual([]))
      expect(files.has('/first.pwnme')).toBe(true)
      expect(recoveryFiles.has(id)).toBe(true)
    })

    it('reports registry failures without reporting a successful project save as failed', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      await importProject()
      vi.mocked(save).mockResolvedValueOnce('/saved.pwnme')
      const original = mocks.invoke.getMockImplementation()!
      mocks.invoke.mockImplementation((command, ...args) =>
        command === 'record_recent_project' ? Promise.reject(new Error('unavailable')) : original(command, ...args))
      chooseFileAction('Save Project')
      expect(await screen.findByText('Recent Projects could not be updated. Your project is unaffected.')).toBeTruthy()
      expect(files.has('/saved.pwnme')).toBe(true)
      expect(screen.getByText('saved.pwnme')).toBeTruthy()
      log.mockRestore()
    })
  })

  it('uses native project menu commands without an editor File button', async () => {
    vi.mocked(open).mockResolvedValueOnce('/source.musicxml')
    render(<App />)
    await screen.findByRole('button', { name: 'New Project' })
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

  it('switches between a resizable editor and the fixed welcome size', async () => {
    await importProject()
    await waitFor(() => expect(mocks.setWebviewFocus).toHaveBeenCalledOnce())
    expect(mocks.setResizable).toHaveBeenNthCalledWith(1, true)
    expect(mocks.setSize).toHaveBeenNthCalledWith(1, expect.objectContaining({ width: 1280, height: 800 }))
    expect(mocks.setResizable.mock.invocationCallOrder[0]).toBeLessThan(mocks.setSize.mock.invocationCallOrder[0])
    expect(mocks.setSize.mock.invocationCallOrder[0]).toBeLessThan(mocks.center.mock.invocationCallOrder[0])
    expect(mocks.center.mock.invocationCallOrder[0]).toBeLessThan(mocks.setWebviewFocus.mock.invocationCallOrder[0])
    expect(document.activeElement).toBe(screen.getByRole('main'))

    mocks.isFullscreen.mockResolvedValue(true)
    mocks.isMaximized.mockResolvedValue(true)
    vi.mocked(message).mockResolvedValueOnce('Discard Changes')
    chooseFileAction('Welcome Screen')
    await screen.findByRole('button', { name: 'New Project' })
    await waitFor(() => expect(mocks.setResizable).toHaveBeenCalledTimes(2))
    expect(mocks.setFullscreen).toHaveBeenCalledWith(false)
    expect(mocks.unmaximize).toHaveBeenCalledOnce()
    expect(mocks.setSize).toHaveBeenNthCalledWith(2, expect.objectContaining({ width: 584, height: 540 }))
    expect(mocks.setResizable).toHaveBeenNthCalledWith(2, false)
    expect(mocks.center).toHaveBeenCalledOnce()
    expect(mocks.setSize.mock.invocationCallOrder[1]).toBeLessThan(mocks.setResizable.mock.invocationCallOrder[1])
  })

  it('keeps global volume across project transitions and application restart without modifying the project', async () => {
    await importProject()
    await firstSave()
    const saved = files.get('/first.pwnme')!.slice()
    const button = screen.getByRole('button', { name: 'Master Volume' })
    fireEvent.click(button)
    fireEvent.change(screen.getByRole('slider', { name: 'Master volume level' }), { target: { value: '35' } })
    expect(screen.getByRole('slider', { name: 'Master volume level' }).getAttribute('aria-valuetext')).toBe('35%')
    expect(screen.queryByText(/Modified/)).toBeNull()
    expect(files.get('/first.pwnme')).toEqual(saved)
    vi.mocked(open).mockResolvedValueOnce('/first.pwnme')
    chooseFileAction('Open Project')
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Master Volume' })).not.toBe(button))
    fireEvent.click(screen.getByRole('button', { name: 'Master Volume' }))
    expect((screen.getByRole('slider', { name: 'Master volume level' }) as HTMLInputElement).value).toBe('35')
    expect(screen.queryByText(/Modified/)).toBeNull()
    cleanup()
    vi.mocked(open).mockResolvedValueOnce('/first.pwnme')
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open Project' }))
    await screen.findByRole('combobox', { name: 'Tempo' })
    fireEvent.click(screen.getByRole('button', { name: 'Master Volume' }))
    expect((screen.getByRole('slider', { name: 'Master volume level' }) as HTMLInputElement).value).toBe('35')
    expect(files.get('/first.pwnme')).toEqual(saved)
  })

  it('reports preference storage failures without blocking the editor', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => { throw new Error('read failed') })
    await importProject()
    expect(screen.getByText('Master volume could not be saved or loaded. Playback is unaffected.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Master Volume' }))
    expect((screen.getByRole('slider', { name: 'Master volume level' }) as HTMLInputElement).value).toBe('100')
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('write failed') })
    fireEvent.change(screen.getByRole('slider', { name: 'Master volume level' }), { target: { value: '35' } })
    fireEvent(window, new Event('pagehide'))
    expect(log).toHaveBeenCalledTimes(2)
    expect((screen.getByRole('slider', { name: 'Master volume level' }) as HTMLInputElement).value).toBe('35')
    read.mockRestore()
    write.mockRestore()
    log.mockRestore()
  })

  it('serializes window transitions when returning while the editor resize is pending', async () => {
    let finishResize!: () => void
    mocks.setSize.mockReturnValueOnce(new Promise<void>((resolve) => { finishResize = resolve }))
    await importProject()
    await waitFor(() => expect(mocks.setSize).toHaveBeenCalledTimes(1))
    vi.mocked(message).mockResolvedValueOnce('Discard Changes')
    chooseFileAction('Welcome Screen')
    await screen.findByRole('button', { name: 'New Project' })
    expect(mocks.setResizable).toHaveBeenCalledTimes(1)
    await act(async () => { finishResize(); await Promise.resolve() })
    await waitFor(() => expect(mocks.setResizable).toHaveBeenLastCalledWith(false))
    expect(mocks.setSize).toHaveBeenLastCalledWith(expect.objectContaining({ width: 584, height: 540 }))
    expect(mocks.setWebviewFocus).not.toHaveBeenCalled()
  })

  it('restores focus when replacing a project without resizing again', async () => {
    await importProject()
    await waitFor(() => expect(mocks.setWebviewFocus).toHaveBeenCalledOnce())
    vi.mocked(open).mockResolvedValueOnce('/another.musicxml')
    vi.mocked(message).mockResolvedValueOnce('Discard Changes')
    chooseFileAction('New Project')
    await waitFor(() => expect(mocks.setWebviewFocus).toHaveBeenCalledTimes(2))
    expect(document.activeElement).toBe(screen.getByRole('main'))
    expect(mocks.center).toHaveBeenCalledOnce()
  })

  it('does not restore native focus if the window is no longer active', async () => {
    mocks.isFocused.mockResolvedValue(false)
    await importProject()
    await waitFor(() => expect(mocks.isFocused).toHaveBeenCalledOnce())
    expect(mocks.setWebviewFocus).not.toHaveBeenCalled()
  })

  it('does not restore native focus over a dialog opened during resizing', async () => {
    let finishCenter!: () => void
    mocks.center.mockReturnValueOnce(new Promise<void>((resolve) => { finishCenter = resolve }))
    await importProject()
    await waitFor(() => expect(mocks.center).toHaveBeenCalledOnce())
    chooseMenuAction('project-information')
    const title = screen.getByLabelText('Title')
    expect(document.activeElement).toBe(title)
    await act(async () => { finishCenter(); await Promise.resolve() })
    await waitFor(() => expect(mocks.setWebviewFocus).not.toHaveBeenCalled())
    expect(document.activeElement).toBe(title)
  })

  it('reports a failure to restore editor focus', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.setWebviewFocus.mockRejectedValueOnce(new Error('focus unavailable'))
    await importProject()
    expect((await screen.findByRole('alert')).textContent).toContain('Could not restore editor keyboard focus')
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })

  it('reports native window resizing failures', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.setResizable.mockRejectedValueOnce(new Error('window unavailable'))
    await importProject()
    expect((await screen.findByRole('alert')).textContent).toContain('Could not update the window size')
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })

  it('reports a failure to center the editor window', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.center.mockRejectedValueOnce(new Error('centering unavailable'))
    await importProject()
    expect((await screen.findByRole('alert')).textContent).toContain('window size or position')
    log.mockRestore()
  })

  it('prevents overlapping file dialogs', async () => {
    let cancel!: (value: null) => void
    vi.mocked(open).mockReturnValueOnce(new Promise<null>((resolve) => { cancel = resolve }))
    render(<App />)
    const button = await screen.findByRole('button', { name: 'New Project' })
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
    fireEvent.click(await screen.findByRole('button', { name: 'Open Project' }))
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
    fireEvent.click(await screen.findByRole('button', { name: 'New Project' }))
    await screen.findByRole('combobox', { name: 'Tempo' })
    vi.mocked(save).mockResolvedValueOnce('/bad.pwnme')
    chooseFileAction('Save Project')
    expect((await screen.findByRole('alert')).textContent).toContain('data is invalid')
    expect(mocks.invoke.mock.calls.filter(([command]) => command === 'write_project_file')).toHaveLength(0)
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
