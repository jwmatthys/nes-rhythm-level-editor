import { useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import previewScoreData from './app/fixtures/preview-score.json'
import { createSessionFromBrowserFixture, createSessionFromImport } from './app/importFlow'
import type { EditorSession } from './app/editorSession'
import { EditorWorkspace } from './components/EditorWorkspace'
import { importMusicXml, type ImporterDiagnostic } from './importer/musicXmlImporter'
import type { NormalizedScore } from './domain/types'
import { APPLICATION_DESCRIPTION, APPLICATION_NAME } from './app/application'
import './App.css'

function formatDiagnostic(diagnostic: ImporterDiagnostic): string {
  const context = [
    diagnostic.partName,
    diagnostic.measureNumber !== undefined
      ? `measure ${diagnostic.measureNumber}`
      : undefined,
    diagnostic.musicalPosition !== undefined
      ? `tick ${diagnostic.musicalPosition}`
      : undefined,
  ].filter(Boolean).join(' · ')
  return context ? `${diagnostic.message} (${context})` : diagnostic.message
}

function App() {
  const [session, setSession] = useState<EditorSession | null>(null)
  const [sessionVersion, setSessionVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [diagnostics, setDiagnostics] = useState<readonly ImporterDiagnostic[]>([])
  const desktop = isTauri()
  const browserFixtureEnabled = import.meta.env.DEV && !desktop

  async function importFromNativeDialog() {
    setDiagnostics([])
    let path: string | null
    try {
      const selected = await open({
        multiple: false,
        filters: [{
          name: 'MusicXML',
          extensions: ['musicxml', 'xml', 'mxl'],
        }],
      })
      if (typeof selected !== 'string') return
      path = selected
    } catch (error) {
      setDiagnostics([{
        code: 'FILE_DIALOG_ERROR',
        severity: 'error',
        message: error instanceof Error
          ? error.message
          : 'The native file picker could not be opened.',
      }])
      return
    }

    setBusy(true)
    try {
      const result = await importMusicXml(path)
      const nextSession = createSessionFromImport(result)
      if (nextSession) {
        setSession(nextSession)
        setSessionVersion((version) => version + 1)
        setDiagnostics([])
      } else if (!result.success) {
        setDiagnostics(result.diagnostics)
      } else {
        setDiagnostics([{
          code: 'INVALID_NORMALIZED_SCORE',
          severity: 'error',
          message: 'Imported score failed domain validation.',
        }])
      }
    } finally {
      setBusy(false)
    }
  }

  function loadBrowserFixture() {
    const result = createSessionFromBrowserFixture(
      previewScoreData as NormalizedScore,
    )
    if (!result) {
      setDiagnostics([{
        code: 'INVALID_PREVIEW_FIXTURE',
        severity: 'error',
        message: 'The bundled browser preview fixture failed score validation.',
      }])
      return
    }
    setDiagnostics([])
    setSession(result)
    setSessionVersion((version) => version + 1)
  }

  if (session) {
    return (
      <>
        <EditorWorkspace
          key={sessionVersion}
          score={session.score}
          browserFixture={!desktop}
          onLoadAnother={desktop ? importFromNativeDialog : undefined}
        />
        {diagnostics.length > 0 && (
          <div className="import-error-overlay" role="alert">
            <strong>Import failed. The current score was not replaced.</strong>
            <ul>
              {diagnostics.map((diagnostic, index) => (
                <li key={`${diagnostic.code}-${index}`}>{formatDiagnostic(diagnostic)}</li>
              ))}
            </ul>
            <button type="button" onClick={() => setDiagnostics([])}>Dismiss</button>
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
          <button
            type="button"
            className="primary-button"
            onClick={importFromNativeDialog}
            disabled={busy}
          >
            {busy ? 'Importing score…' : 'New Project'}
          </button>
        ) : (
          <div className="browser-actions">
            <button type="button" className="primary-button" disabled>
              Import MusicXML in desktop app
            </button>
            {browserFixtureEnabled && (
              <button
                type="button"
                className="secondary-button"
                onClick={loadBrowserFixture}
              >
                Load normalized preview fixture
              </button>
            )}
          </div>
        )}
        {!desktop && (
          <p className="browser-note">
            Browser preview only. Native MusicXML import requires the desktop app.
          </p>
        )}
        {busy && <p className="busy-indicator" role="status">Validating and importing MusicXML…</p>}
        {diagnostics.length > 0 && (
          <section className="import-diagnostics" role="alert" aria-label="Import diagnostics">
            <strong>Import could not be completed</strong>
            <ul>
              {diagnostics.map((diagnostic, index) => (
                <li key={`${diagnostic.code}-${index}`}>
                  <span>{diagnostic.code}</span>
                  {formatDiagnostic(diagnostic)}
                </li>
              ))}
            </ul>
          </section>
        )}
      </section>
    </main>
  )
}

export default App
