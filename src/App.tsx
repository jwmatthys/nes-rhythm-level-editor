import { useEffect, useRef, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { message, open, save } from '@tauri-apps/plugin-dialog'
import previewScoreData from './app/fixtures/preview-score.json'
import { createSessionFromBrowserFixture, createSessionFromImport } from './app/importFlow'
import { ProjectSession } from './app/projectSession'
import { ProjectPersistenceError } from './app/projectPersistence'
import { projectErrorMessage, projectFilename } from './app/projectWorkflow'
import { EditorWorkspace } from './components/EditorWorkspace'
import { importMusicXmlWithSource, type ImporterDiagnostic } from './importer/musicXmlImporter'
import type { NormalizedScore } from './domain/types'
import { APPLICATION_DESCRIPTION, APPLICATION_NAME } from './app/application'
import './App.css'

const PROJECT_FILTER = [{ name: 'NES Music Level Editor Project', extensions: ['pwnme'] }]

function formatDiagnostic(diagnostic: ImporterDiagnostic): string {
  const context = [
    diagnostic.partName,
    diagnostic.measureNumber !== undefined ? `measure ${diagnostic.measureNumber}` : undefined,
    diagnostic.musicalPosition !== undefined ? `tick ${diagnostic.musicalPosition}` : undefined,
  ].filter(Boolean).join(' · ')
  return context ? `${diagnostic.message} (${context})` : diagnostic.message
}

function App() {
  const [session, setSession] = useState<ProjectSession | null>(null)
  const sessionRef = useRef<ProjectSession | null>(null)
  const [sessionVersion, setSessionVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const operation = useRef<'save' | 'replace' | null>(null)
  const queuedSave = useRef<ProjectSession | null>(null)
  const requestSaveRef = useRef<() => void>(() => {})
  const requestCloseRef = useRef<() => void>(() => {})
  const menuActionRef = useRef<(action: string) => void>(() => {})
  const desktop = isTauri()
  const browserFixtureEnabled = import.meta.env.DEV && !desktop

  function setActiveSession(next: ProjectSession | null) {
    sessionRef.current = next
    setSession(next)
    setSessionVersion((version) => version + 1)
  }

  async function runOperation(
    kind: 'save' | 'replace',
    errorContext: 'open' | 'save' | 'import' | 'close',
    action: () => Promise<boolean>,
  ) {
    if (operation.current) {
      if (kind === 'save' && operation.current === 'save') {
        queuedSave.current = sessionRef.current
      } else {
        setError('Wait for the current project operation to finish.')
      }
      return
    }
    operation.current = kind
    setBusy(true)
    setError(null)
    let completed = false
    try {
      completed = await action()
    } catch (cause) {
      setError(projectErrorMessage(cause, errorContext))
    } finally {
      operation.current = null
      setBusy(false)
      const queued = queuedSave.current
      queuedSave.current = null
      if (completed && queued && queued === sessionRef.current && queued.isDirty()) {
        requestSaveRef.current()
      }
    }
  }

  async function saveSession(current: ProjectSession, saveAs: boolean): Promise<boolean> {
    const state = current.getSnapshot()
    let path = saveAs ? null : state.path
    if (!path) {
      path = await save({
        title: saveAs ? 'Save Project As' : 'Save Project',
        defaultPath: state.path ?? projectFilename(state.session.metadata.title),
        filters: PROJECT_FILTER,
      })
      if (!path) return false
      if (!/\.pwnme$/i.test(path)) throw new ProjectPersistenceError('invalid_path', 'Invalid project extension.')
      const normalizedPath = (value: string) => value.replace(/\\/g, '/').normalize('NFC').toLowerCase()
      if (saveAs && state.path && normalizedPath(path) === normalizedPath(state.path)) {
        setError('Choose a different file for Save As.')
        return false
      }
    }
    await current.save(path)
    return true
  }

  function requestSave(saveAs = false) {
    void runOperation('save', 'save', async () => {
      const current = sessionRef.current
      return current ? saveSession(current, saveAs) : false
    })
  }

  async function confirmReplacement(current: ProjectSession | null): Promise<{ revision: number; saved: boolean } | null> {
    if (!current) return { revision: 0, saved: false }
    let saved = false
    while (current === sessionRef.current) {
      const revision = current.getSnapshot().revision
      if (!current.isDirty()) return { revision, saved }
      const choice = await message('Save changes before replacing the current project?', {
        title: 'Unsaved changes',
        kind: 'warning',
        buttons: { yes: 'Save', no: 'Discard Changes', cancel: 'Cancel' },
      })
      if (current.getSnapshot().revision !== revision) continue
      if (choice === 'Discard Changes') return { revision, saved }
      if (choice !== 'Save') return null
      try {
        if (!await saveSession(current, false)) return null
        saved = true
      } catch (cause) {
        setError(projectErrorMessage(cause, 'save'))
        return null
      }
      if (!current.isDirty()) return { revision: current.getSnapshot().revision, saved }
    }
    return null
  }

  async function replaceAfterConfirmation(
    next: ProjectSession | null,
    reload?: () => Promise<ProjectSession>,
  ): Promise<boolean> {
    const current = sessionRef.current
    while (current === sessionRef.current) {
      const confirmation = await confirmReplacement(current)
      if (!confirmation) return false
      if (confirmation.saved && reload) next = await reload()
      if (current && current.getSnapshot().revision !== confirmation.revision) continue
      setActiveSession(next)
      return true
    }
    return false
  }

  function importFromNativeDialog() {
    void runOperation('replace', 'import', async () => {
      const path = await open({
        multiple: false,
        filters: [{ name: 'MusicXML', extensions: ['musicxml', 'xml', 'mxl'] }],
      })
      if (typeof path !== 'string') return false
      const { result, source } = await importMusicXmlWithSource(path)
      const next = createSessionFromImport(result, source)
      if (!next) {
        setError(!result.success
          ? result.diagnostics.map(formatDiagnostic).join(' ') || 'The composition could not be imported.'
          : 'Imported score failed validation.')
        return false
      }
      return replaceAfterConfirmation(new ProjectSession(next))
    })
  }

  function openProject() {
    void runOperation('replace', 'open', async () => {
      const path = await open({ multiple: false, filters: PROJECT_FILTER, title: 'Open Project' })
      if (typeof path !== 'string') return false
      const next = await ProjectSession.open(path)
      return replaceAfterConfirmation(next, () => ProjectSession.open(path))
    })
  }

  function returnToWelcome() {
    void runOperation('replace', 'close', () => replaceAfterConfirmation(null))
  }

  function requestClose() {
    void runOperation('replace', 'close', async () => {
      const current = sessionRef.current
      while (current === sessionRef.current) {
        const confirmation = await confirmReplacement(current)
        if (!confirmation) return false
        if (current && current.getSnapshot().revision !== confirmation.revision) continue
        await getCurrentWindow().destroy()
        return true
      }
      return false
    })
  }

  useEffect(() => {
    requestSaveRef.current = () => requestSave()
    requestCloseRef.current = requestClose
    menuActionRef.current = (action) => {
      switch (action) {
        case 'project-new': importFromNativeDialog(); break
        case 'project-open': openProject(); break
        case 'project-save':
        case 'project-save-as':
          if (!sessionRef.current) setError('Open or create a project before saving.')
          else requestSave(action === 'project-save-as')
          break
        case 'project-welcome': returnToWelcome(); break
      }
    }
  })

  useEffect(() => {
    if (!desktop) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void getCurrentWindow().onCloseRequested((event) => {
      event.preventDefault()
      requestCloseRef.current()
    }).then((stop) => {
      if (disposed) stop()
      else unlisten = stop
    }).catch(() => setError('Could not enable unsaved-change protection for window closing.'))
    return () => { disposed = true; unlisten?.() }
  }, [desktop])

  useEffect(() => {
    if (!desktop) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void listen<string>('project-menu-action', (event) => menuActionRef.current(event.payload))
      .then((stop) => {
        if (disposed) stop()
        else unlisten = stop
      })
      .catch(() => setError('Could not enable native project menu commands.'))
    return () => { disposed = true; unlisten?.() }
  }, [desktop])

  function loadBrowserFixture() {
    const result = createSessionFromBrowserFixture(previewScoreData as NormalizedScore)
    if (!result) {
      setError('The bundled browser preview fixture failed score validation.')
      return
    }
    setError(null)
    setActiveSession(new ProjectSession(result))
  }

  if (session) {
    return (
      <>
        <EditorWorkspace
          key={sessionVersion}
          score={session.getSnapshot().session.score}
          projectSession={session}
          browserFixture={!desktop}
          showProjectStatus={desktop}
        />
        {error && (
          <div className="import-error-overlay" role="alert">
            <strong>Project operation failed</strong>
            <p>{error}</p>
            <button type="button" onClick={() => setError(null)}>Dismiss</button>
          </div>
        )}
      </>
    )
  }

  return (
    <main className="welcome-screen">
      <section className="welcome-card" aria-labelledby="app-title">
        <div className="welcome-mark" aria-hidden="true">PW</div>
        <p className="eyebrow">MUSIC · TIMELINE · NES</p>
        <h1 id="app-title">{APPLICATION_NAME}</h1>
        <p className="welcome-description">{APPLICATION_DESCRIPTION}</p>
        <p className="welcome-empty">
          Import a MusicXML score to view its notes across the four NES audio
          channels. Imported notes stay read-only.
        </p>
        {desktop ? (
          <div className="browser-actions">
            <button type="button" className="primary-button" onClick={importFromNativeDialog} disabled={busy}>
              New Project
            </button>
            <button type="button" className="secondary-button" onClick={openProject} disabled={busy}>
              Open Project
            </button>
          </div>
        ) : (
          <div className="browser-actions">
            <button type="button" className="primary-button" disabled>Import MusicXML in desktop app</button>
            {browserFixtureEnabled && (
              <button type="button" className="secondary-button" onClick={loadBrowserFixture}>
                Load normalized preview fixture
              </button>
            )}
          </div>
        )}
        {!desktop && <p className="browser-note">Browser preview only. Native MusicXML import requires the desktop app.</p>}
        {busy && <p className="busy-indicator" role="status">Working…</p>}
        {error && <section className="import-diagnostics" role="alert"><strong>Project operation failed</strong><p>{error}</p></section>}
      </section>
    </main>
  )
}

export default App
