import { useEffect, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window'
import { message, open, save } from '@tauri-apps/plugin-dialog'
import previewScoreData from './app/fixtures/preview-score.json'
import { createSessionFromBrowserFixture, createSessionFromImport } from './app/importFlow'
import { createInitialEditorSession } from './app/editorSession'
import { projectFingerprint, ProjectSession } from './app/projectSession'
import { ProjectPersistenceError } from './app/projectPersistence'
import { UnsupportedProjectVersionError } from './app/projectContainer'
import { RecoveryAutosave, type ProtectedRecovery } from './app/recoveryAutosave'
import { nativeRecoveryTransport, readRecovery, type RecoveryCandidate } from './app/recoveryStorage'
import { projectErrorMessage, projectFilename } from './app/projectWorkflow'
import type { PlaybackNotice, PlaybackState } from './audio/playbackController'
import { EditorWorkspace } from './components/EditorWorkspace'
import { ProjectInformation } from './components/ProjectInformation'
import { importMusicXmlWithSource, type ImporterDiagnostic } from './importer/musicXmlImporter'
import type { NormalizedScore } from './domain/types'
import { APPLICATION_DESCRIPTION, APPLICATION_NAME } from './app/application'
import { MasterVolumePreference } from './app/masterVolumePreference'
import './App.css'

const PROJECT_FILTER = [{ name: 'NES Music Level Editor Project', extensions: ['pwnme'] }]
const WELCOME_SIZE = new LogicalSize(584, 540)
const EDITOR_SIZE = new LogicalSize(1280, 800)

interface RecoveryItem {
  id: string
  candidate: RecoveryCandidate | null
  error: string | null
  loaded: boolean
}

interface PendingRecovery {
  session: ProjectSession
  protectedRecovery: ProtectedRecovery
}

function formatDiagnostic(diagnostic: ImporterDiagnostic): string {
  const context = [
    diagnostic.partName,
    diagnostic.measureNumber !== undefined ? `measure ${diagnostic.measureNumber}` : undefined,
    diagnostic.musicalPosition !== undefined ? `tick ${diagnostic.musicalPosition}` : undefined,
  ].filter(Boolean).join(' · ')
  return context ? `${diagnostic.message} (${context})` : diagnostic.message
}

function App() {
  const [initialPreference] = useState(() => {
    let failed = false
    const preference = new MasterVolumePreference(() => window.localStorage, (cause) => {
      console.error('Master volume preference failed:', cause)
      failed = true
    })
    return { volume: preference.load(), failed }
  })
  const [preferenceWarning, setPreferenceWarning] = useState<string | null>(
    initialPreference.failed ? 'Master volume could not be saved or loaded. Playback is unaffected.' : null,
  )
  const [volumePreference] = useState(() => new MasterVolumePreference(
    () => window.localStorage,
    (cause) => {
      console.error('Master volume preference failed:', cause)
      setPreferenceWarning('Master volume could not be saved or loaded. Playback is unaffected.')
    },
  ))
  const [masterVolume, setMasterVolume] = useState(initialPreference.volume)
  const [session, setSession] = useState<ProjectSession | null>(null)
  const sessionRef = useRef<ProjectSession | null>(null)
  const [sessionVersion, setSessionVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [informationOpen, setInformationOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [playbackNotice, setPlaybackNotice] = useState<PlaybackNotice | null>(null)
  const [playbackState, setPlaybackState] = useState<PlaybackState>('stopped')
  const [recoveryWarning, setRecoveryWarning] = useState<string | null>(null)
  const [recentWarning, setRecentWarning] = useState<string | null>(null)
  const [recoveryItems, setRecoveryItems] = useState<RecoveryItem[] | null>(null)
  const [recoveryBusy, setRecoveryBusy] = useState(false)
  const [hasPendingRecovery, setHasPendingRecovery] = useState(false)
  const pendingRecovery = useRef<PendingRecovery | null>(null)
  const autosave = useRef<RecoveryAutosave | null>(null)
  const recoveredFirstSave = useRef(false)
  const recoveryHeading = useRef<HTMLHeadingElement | null>(null)
  const operation = useRef<'save' | 'replace' | null>(null)
  const queuedSave = useRef<ProjectSession | null>(null)
  const requestSaveRef = useRef<() => void>(() => {})
  const requestCloseRef = useRef<() => void>(() => {})
  const menuActionRef = useRef<(action: string) => void>(() => {})
  const windowSizeOperation = useRef(Promise.resolve())
  const menuSync = useRef(Promise.resolve())
  const windowShowsEditor = useRef(false)
  const desktop = isTauri()
  const browserFixtureEnabled = import.meta.env.DEV && !desktop
  const startupBlocked = desktop && (recoveryItems === null || recoveryItems.length > 0)

  useEffect(() => {
    if (!desktop) return
    const locked = playbackState !== 'stopped'
    menuSync.current = menuSync.current.then(() =>
      invoke<void>('set_playback_menu_locked', { locked }),
    ).catch((cause: unknown) => {
      console.error('Could not update playback menu availability:', cause)
      setError('Could not update menu availability. Project commands remain protected during playback.')
    })
  }, [desktop, playbackState])

  useEffect(() => {
    const flush = () => volumePreference.flush()
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [volumePreference])

  function changeMasterVolume(value: number) {
    setMasterVolume(value)
    volumePreference.set(value)
  }

  function recoveryError(cause: unknown) {
    console.error('Recovery operation failed:', cause)
    const code = typeof cause === 'object' && cause !== null && 'code' in cause ? cause.code : null
    const detail = code === 'storage_full'
      ? 'There is not enough storage space for recovery.'
      : code === 'permission_denied'
        ? 'Permission to use recovery storage was denied.'
        : code === 'durability_uncertain'
          ? 'Recovery storage durability is uncertain.'
          : 'Recovery protection is unavailable.'
    setRecoveryWarning(`${detail} Save your project manually and check storage access.`)
  }

  function recentError(cause: unknown) {
    console.error('Recent projects operation failed:', cause)
    setRecentWarning('Recent Projects could not be updated. Your project is unaffected.')
  }

  async function recordRecent(path: string) {
    if (!desktop) return
    try {
      await invoke('record_recent_project', { path })
    } catch (cause) {
      recentError(cause)
    }
  }

  function setActiveSession(next: ProjectSession | null, protectedRecovery: ProtectedRecovery | null = null) {
    setInformationOpen(false)
    setPlaybackNotice(null)
    setPlaybackState('stopped')
    sessionRef.current = next
    setSession(next)
    setSessionVersion((version) => version + 1)
    recoveredFirstSave.current = next !== null && protectedRecovery !== null && next.getSnapshot().path === null
    autosave.current = desktop && next
      ? new RecoveryAutosave(next, recoveryError, nativeRecoveryTransport, protectedRecovery)
      : null
  }

  useEffect(() => {
    if (session) return
    document.title = APPLICATION_NAME
    if (desktop) {
      void getCurrentWindow().setTitle(APPLICATION_NAME).catch((cause: unknown) => {
        console.error('Could not update the window title:', cause)
      })
    }
  }, [session, desktop])

  const hasSession = session !== null
  useEffect(() => {
    if (!desktop || windowShowsEditor.current === hasSession) return
    windowShowsEditor.current = hasSession
    windowSizeOperation.current = windowSizeOperation.current.then(async () => {
      const window = getCurrentWindow()
      if (hasSession) {
        await window.setResizable(true)
        await window.setSize(EDITOR_SIZE)
        await window.center()
      } else {
        if (await window.isFullscreen()) await window.setFullscreen(false)
        if (await window.isMaximized()) await window.unmaximize()
        await window.setSize(WELCOME_SIZE)
        await window.setResizable(false)
      }
    }).catch((cause: unknown) => {
      console.error('Could not update the window size or position:', cause)
      setError('Could not update the window size or position. Check your window settings.')
    })
  }, [desktop, hasSession])

  useEffect(() => {
    if (!desktop || !session) return
    const canRestoreFocus = () => sessionRef.current === session && !operation.current &&
      !document.querySelector('[role="dialog"], dialog[open]')
    windowSizeOperation.current = windowSizeOperation.current.then(async () => {
      if (!canRestoreFocus() || !await getCurrentWindow().isFocused() || !canRestoreFocus()) return
      await getCurrentWebview().setFocus()
    }).catch((cause: unknown) => {
      console.error('Could not restore editor keyboard focus:', cause)
      setError('Could not restore editor keyboard focus. Click the editor to continue.')
    })
  }, [desktop, session])

  useEffect(() => {
    if (!desktop) return
    void invoke('initialize_recent_projects').catch(recentError)
  }, [desktop])

  useEffect(() => {
    if (!desktop) return
    let disposed = false
    void nativeRecoveryTransport.list().then((ids) => {
      if (!disposed) setRecoveryItems(ids.map((id) => ({ id, candidate: null, error: null, loaded: false })))
    }).catch((cause) => {
      if (!disposed) {
        recoveryError(cause)
        setRecoveryItems([])
      }
    })
    return () => { disposed = true }
  }, [desktop])

  useEffect(() => () => {
    const active = autosave.current
    autosave.current = null
    if (active) void active.stop().catch((cause) => console.error('Could not stop recovery:', cause))
  }, [])

  useEffect(() => {
    const item = recoveryItems?.[0]
    if (!item || item.loaded) return
    let disposed = false
    void readRecovery(item.id).then((candidate) => {
      if (!disposed) setRecoveryItems((items) => items?.[0]?.id === item.id
        ? [{ ...item, candidate, loaded: true }, ...items.slice(1)]
        : items)
    }).catch((cause) => {
      console.error('Invalid recovery candidate:', cause)
      const error = cause instanceof UnsupportedProjectVersionError
        ? 'This recovery uses an unsupported project version.'
        : 'This recovery is damaged or unavailable.'
      if (!disposed) setRecoveryItems((items) => items?.[0]?.id === item.id
        ? [{ ...item, error, loaded: true }, ...items.slice(1)]
        : items)
    })
    return () => { disposed = true }
  }, [recoveryItems])

  useEffect(() => {
    if (recoveryItems?.[0]?.loaded) recoveryHeading.current?.focus()
  }, [recoveryItems])

  async function runOperation(
    kind: 'save' | 'replace',
    errorContext: 'open' | 'save' | 'import' | 'close',
    action: () => Promise<boolean>,
  ) {
    if (startupBlocked) return
    if (sessionRef.current?.isEditingLocked()) return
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
        title: saveAs || (current === sessionRef.current && recoveredFirstSave.current) ? 'Save Project As' : 'Save Project',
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
    await recordRecent(path)
    if (current === sessionRef.current) recoveredFirstSave.current = false
    const savedRevision = current.getSnapshot().savedRevision
    if (current === sessionRef.current && savedRevision !== null) {
      await autosave.current?.saved(savedRevision)
    }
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
      const previous = autosave.current
      const protectedRecovery = await previous?.stop()
      if (current && current.getSnapshot().revision !== confirmation.revision) {
        autosave.current = desktop
          ? new RecoveryAutosave(current, recoveryError, nativeRecoveryTransport, protectedRecovery ?? null)
          : null
        continue
      }
      const retained = next !== null && current !== null && protectedRecovery &&
        next.getSnapshot().projectId === current.getSnapshot().projectId
        ? {
          ...protectedRecovery,
          fingerprint: '',
          revision: Number.MAX_SAFE_INTEGER,
        }
        : null
      setActiveSession(next, retained)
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

  async function openProjectPath(path: string, recent: boolean): Promise<boolean> {
    let next: ProjectSession
    try {
      next = await ProjectSession.open(path)
    } catch (cause) {
      if (recent && cause instanceof ProjectPersistenceError &&
        (cause.code === 'not_found' || cause.code === 'permission_denied')) {
        const name = path.split(/[\\/]/).pop() || path
        const choice = await message(`“${name}” is missing or inaccessible. Remove it from Recent Projects?`, {
          title: 'Recent Project Unavailable',
          kind: 'warning',
          buttons: { ok: 'Remove', cancel: 'Keep' },
        })
        if (choice === 'Remove') {
          try {
            await invoke('remove_recent_project', { path })
          } catch (error) {
            recentError(error)
          }
        }
        return false
      }
      throw cause
    }
    let candidatePath = path
    if (next.getSnapshot().legacyProject) {
      const choice = await message(
        'This older project needs an upgraded copy before editing. The original will not be changed.',
        { title: 'Upgrade Project', kind: 'info', buttons: { ok: 'Save a Copy', cancel: 'Cancel' } },
      )
      if (choice !== 'Save a Copy') return false
      const copyPath = await save({
        title: 'Save Upgraded Project Copy',
        defaultPath: projectFilename(next.getSnapshot().session.metadata.title),
        filters: PROJECT_FILTER,
      })
      if (!copyPath) return false
      if (!/\.pwnme$/i.test(copyPath)) throw new ProjectPersistenceError('invalid_path', 'Invalid project extension.')
      await next.save(copyPath)
      candidatePath = copyPath
    }
    const replaced = await replaceAfterConfirmation(next, () => ProjectSession.open(candidatePath))
    if (replaced) await recordRecent(candidatePath)
    return replaced
  }

  function openProject(index?: number) {
    void runOperation('replace', 'open', async () => {
      const path = index === undefined
        ? await open({ multiple: false, filters: PROJECT_FILTER, title: 'Open Project' })
        : await invoke<string>('select_recent_project', { index })
      if (typeof path !== 'string') return false
      return openProjectPath(path, index !== undefined)
    })
  }

  function returnToWelcome() {
    void runOperation('replace', 'close', () => replaceAfterConfirmation(null))
  }

  function requestClose() {
    volumePreference.flush()
    sessionRef.current?.stopPlayback()
    if (startupBlocked) {
      void getCurrentWindow().destroy().catch((cause) => setError(projectErrorMessage(cause, 'close')))
      return
    }
    void runOperation('replace', 'close', async () => {
      const current = sessionRef.current
      while (current === sessionRef.current) {
        const confirmation = await confirmReplacement(current)
        if (!confirmation) return false
        if (current && current.getSnapshot().revision !== confirmation.revision) continue
        const protectedRecovery = await autosave.current?.stop()
        if (current && current.getSnapshot().revision !== confirmation.revision) {
          autosave.current = desktop
            ? new RecoveryAutosave(current, recoveryError, nativeRecoveryTransport, protectedRecovery ?? null)
            : null
          continue
        }
        await getCurrentWindow().destroy()
        return true
      }
      return false
    })
  }

  async function advanceRecovery(items: RecoveryItem[]) {
    setRecoveryItems(items)
    if (items.length === 0 && pendingRecovery.current) {
      const pending = pendingRecovery.current
      pendingRecovery.current = null
      setHasPendingRecovery(false)
      setActiveSession(pending.session, pending.protectedRecovery)
    }
  }

  async function recoverCandidate(item: RecoveryItem) {
    if (!item.candidate || recoveryBusy || !recoveryItems) return
    setRecoveryBusy(true)
    try {
      const previous = pendingRecovery.current
      if (previous?.session.isDirty()) {
        const path = await save({
          title: 'Save Recovered Project As',
          defaultPath: projectFilename(previous.session.getSnapshot().session.metadata.title),
          filters: PROJECT_FILTER,
        })
        if (!path) return
        if (!/\.pwnme$/i.test(path)) throw new ProjectPersistenceError('invalid_path', 'Invalid project extension.')
        await previous.session.save(path)
        await recordRecent(path)
        try {
          await nativeRecoveryTransport.delete(previous.session.getSnapshot().projectId, previous.protectedRecovery.snapshotId)
        } catch (cause) {
          recoveryError(cause)
        }
      }
      const snapshot = item.candidate.snapshot
      const next = new ProjectSession(createInitialEditorSession(snapshot.project.score, snapshot.source))
      await next.restore(snapshot, null)
      pendingRecovery.current = {
        session: next,
        protectedRecovery: {
          snapshotId: item.candidate.metadata.snapshotId,
          fingerprint: projectFingerprint(next.getSnapshot().session),
          revision: 0,
          originalPath: item.candidate.metadata.originalPath,
        },
      }
      setHasPendingRecovery(true)
      await advanceRecovery(recoveryItems.slice(1))
    } catch (cause) {
      console.error('Could not restore recovery:', cause)
      setRecoveryWarning('The recovery could not be restored. Its data has been preserved.')
    } finally {
      setRecoveryBusy(false)
    }
  }

  async function discardCandidate(item: RecoveryItem) {
    if (recoveryBusy || !recoveryItems) return
    setRecoveryBusy(true)
    try {
      await nativeRecoveryTransport.delete(item.id, item.candidate?.metadata.snapshotId ?? null)
      await advanceRecovery(recoveryItems.slice(1))
    } catch (cause) {
      console.error('Could not discard recovery:', cause)
      setRecoveryWarning('The recovery could not be discarded. Its data has been preserved.')
    } finally {
      setRecoveryBusy(false)
    }
  }

  useEffect(() => {
    requestSaveRef.current = () => requestSave()
    requestCloseRef.current = () => {
      if (informationOpen) setInformationOpen(false)
      else requestClose()
    }
    menuActionRef.current = (action) => {
      if (informationOpen || startupBlocked || sessionRef.current?.isEditingLocked()) return
      const recent = /^recent-open-(\d+)$/.exec(action)
      if (recent) {
        openProject(Number(recent[1]))
        return
      }
      switch (action) {
        case 'project-new': importFromNativeDialog(); break
        case 'project-open': openProject(); break
        case 'project-save':
        case 'project-save-as':
          if (!sessionRef.current) setError('Open or create a project before saving.')
          else requestSave(action === 'project-save-as')
          break
        case 'project-welcome': returnToWelcome(); break
        case 'project-information':
          if (!sessionRef.current) setError('Open or create a project before editing project information.')
          else if (!operation.current) setInformationOpen(true)
          break
        case 'recent-clear':
          void runOperation('replace', 'open', async () => {
            try {
              await invoke('clear_recent_projects')
              return true
            } catch (cause) {
              recentError(cause)
              return false
            }
          })
          break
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

  useEffect(() => {
    if (!desktop || !navigator.platform.startsWith('Win')) return
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !event.ctrlKey || event.altKey || event.metaKey) return
      const key = event.key.toLowerCase()
      const action = key === 's' ? event.shiftKey ? 'project-save-as' : 'project-save'
        : event.shiftKey ? null
          : key === 'n' ? 'project-new'
            : key === 'o' ? 'project-open'
              : key === 'q' ? 'protected-quit' : null
      if (!action) return
      event.preventDefault()
      if (event.repeat) return
      if (action === 'protected-quit') requestCloseRef.current()
      else menuActionRef.current(action)
    }
    window.addEventListener('keydown', handleShortcut)
    return () => window.removeEventListener('keydown', handleShortcut)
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

  const warning = (
    <>
      {recoveryWarning && <aside className="recovery-warning" role="status">
        <span>{recoveryWarning}</span>
        <button type="button" onClick={() => setRecoveryWarning(null)}>Dismiss</button>
      </aside>}
      {recentWarning && <aside className="recovery-warning" role="status">
        <span>{recentWarning}</span>
        <button type="button" onClick={() => setRecentWarning(null)}>Dismiss</button>
      </aside>}
      {preferenceWarning && <aside className="recovery-warning" role="status">
        <span>{preferenceWarning}</span>
        <button type="button" onClick={() => setPreferenceWarning(null)}>Dismiss</button>
      </aside>}
    </>
  )

  if (startupBlocked) {
    const item = recoveryItems?.[0]
    return (
      <main className="welcome-screen">
        <section className="welcome-card" role="dialog" aria-modal="true" aria-labelledby="recovery-title">
          <h1 id="recovery-title" ref={recoveryHeading} tabIndex={-1}>Project Recovery</h1>
          {!item || !item.loaded ? <p role="status">Checking for recoverable projects…</p> : (
            <>
              <p>{item.candidate?.metadata.title || 'Unknown project'}</p>
              <p>Original file: {item.candidate?.metadata.originalPath?.split(/[\\/]/).pop() || 'Not available'}</p>
              <p>Original file availability: Unknown</p>
              {item.candidate && <p>Recovered: {new Date(item.candidate.metadata.createdAt).toLocaleString()}</p>}
              {hasPendingRecovery && <p>Recovering this project requires saving the previous recovery first.</p>}
              {item.error && <p role="alert">{item.error}</p>}
              <div className="browser-actions">
                <button type="button" className="primary-button" disabled={recoveryBusy || !item.candidate} onClick={() => void recoverCandidate(item)}>Recover</button>
                <button type="button" className="secondary-button" disabled={recoveryBusy} onClick={() => void discardCandidate(item)}>Discard Recovery</button>
              </div>
            </>
          )}
          {warning}
        </section>
      </main>
    )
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
          informationOpen={informationOpen}
          informationDisabled={busy}
          canStartPlayback={() => !operation.current && !informationOpen}
          onPlaybackStateChange={setPlaybackState}
          onProjectInformation={() => {
            if (!session.isEditingLocked() && !operation.current) setInformationOpen(true)
          }}
          onPlaybackNotice={setPlaybackNotice}
          masterVolume={masterVolume}
          onMasterVolumeChange={changeMasterVolume}
        />
        {informationOpen && <ProjectInformation project={session} editingLocked={playbackState !== 'stopped'} onClose={() => setInformationOpen(false)} />}
        {warning}
        {playbackNotice && (
          <div
            className="import-error-overlay"
            role={playbackNotice.severity === 'error' ? 'alert' : 'status'}
          >
            <strong>{playbackNotice.severity === 'error' ? 'Audio playback failed' : 'Playback notice'}</strong>
            <p>{playbackNotice.message}</p>
            <button type="button" onClick={() => setPlaybackNotice(null)}>Dismiss</button>
          </div>
        )}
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
            <button type="button" className="secondary-button" onClick={() => openProject()} disabled={busy}>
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
        {warning}
        {busy && <p className="busy-indicator" role="status">Working…</p>}
        {error && <section className="import-diagnostics" role="alert"><strong>Project operation failed</strong><p>{error}</p></section>}
      </section>
    </main>
  )
}

export default App
