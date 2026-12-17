import { deterministicStringify } from '../domain/serialization'
import type { EditorProjectData } from '../domain/types'
import type { PlaybackController } from '../audio/playbackController'
import {
  createInitialEditorSession,
  editorSessionReducer,
  type EditorSession,
  type EditorSessionAction,
} from './editorSession'
import {
  deserializeProjectContainer,
  serializeProjectContainer,
  type ProjectContainer,
} from './projectContainer'
import { assertProjectData } from './projectData'
import {
  loadProjectFile,
  ProjectPersistenceError,
  saveProjectFile,
  type ProjectFileTransport,
} from './projectPersistence'

function projectData(session: EditorSession): EditorProjectData {
  return {
    score: session.score,
    tempo: session.tempo,
    channels: session.channels,
    projectiles: session.projectiles,
    metadata: session.metadata,
    difficulty: session.difficulty,
    previewTracks: persistedPreviewTracks(session.previewTracks),
    view: { ...session.view, playheadTick: 0 },
  }
}

function persistedPreviewTracks(
  tracks: EditorSession['previewTracks'],
): EditorProjectData['previewTracks'] {
  return {
    pulse1: { ...tracks.pulse1, muted: false, solo: false },
    pulse2: { ...tracks.pulse2, muted: false, solo: false },
    triangle: { ...tracks.triangle, muted: false, solo: false },
    noise: { ...tracks.noise, muted: false, solo: false },
  }
}

export function projectFingerprint(session: EditorSession): string {
  return deterministicStringify({
    tempo: session.tempo,
    channels: session.channels,
    projectiles: session.projectiles,
    metadata: session.metadata,
    difficulty: session.difficulty,
    previewTracks: persistedPreviewTracks(session.previewTracks),
    view: session.view,
  })
}

export async function createProjectSnapshot(session: EditorSession, projectId?: string): Promise<ProjectContainer> {
  if (!session.source) throw new Error('The original MusicXML source is unavailable.')
  const project = structuredClone(projectData(session))
  const source = { kind: session.source.kind, bytes: session.source.bytes.slice() }
  assertProjectData(project)
  return deserializeProjectContainer(await serializeProjectContainer({
    project, source, ...(projectId === undefined ? {} : { projectId }),
  }))
}

export async function restoreProjectSnapshot(snapshot: ProjectContainer): Promise<EditorSession> {
  const project = structuredClone(snapshot.project)
  const source = { kind: snapshot.source.kind, bytes: snapshot.source.bytes.slice() }
  const validated = await deserializeProjectContainer(await serializeProjectContainer({
    project, source, ...(snapshot.projectId === undefined ? {} : { projectId: snapshot.projectId }),
  }))
  const data = validated.project
  return {
    ...createInitialEditorSession(data.score, validated.source),
    tempo: data.tempo,
    channels: data.channels,
    projectiles: data.projectiles,
    metadata: data.metadata,
    difficulty: data.difficulty,
    previewTracks: persistedPreviewTracks(data.previewTracks),
    playheadTick: 0,
    view: { zoom: data.view.zoom, horizontalScroll: data.view.horizontalScroll },
    restoredView: true,
  }
}

export interface ProjectSessionState {
  session: EditorSession
  revision: number
  savedRevision: number | null
  savedFingerprint: string | null
  path: string | null
  saving: boolean
  generation: number
  projectId: string
  legacyProject: boolean
}

export class ProjectSession {
  private state: ProjectSessionState
  private generation = 0
  private readonly listeners = new Set<() => void>()
  private playback: PlaybackController | null = null
  private playbackGeneration = 0

  bindPlayback(playback: PlaybackController | null): void {
    this.playback = playback
  }

  playbackStarting(): void {
    this.playbackGeneration += 1
  }

  isEditingLocked(): boolean {
    return this.playback !== null && this.playback.state !== 'stopped'
  }

  editingToken(): number | null {
    return this.isEditingLocked() ? null : this.playbackGeneration
  }

  canCommitEditing(token: number | null): boolean {
    return token !== null && !this.isEditingLocked() && token === this.playbackGeneration
  }

  stopPlayback(): void {
    this.playback?.stop()
  }

  constructor(session: EditorSession) {
    this.state = {
      session,
      revision: 0,
      savedRevision: null,
      savedFingerprint: null,
      path: null,
      saving: false,
      generation: 0,
      projectId: crypto.randomUUID(),
      legacyProject: false,
    }
  }

  static async open(path: string, files?: ProjectFileTransport): Promise<ProjectSession> {
    const snapshot = await loadProjectFile(path, files)
    const session = new ProjectSession(createInitialEditorSession(snapshot.project.score, snapshot.source))
    await session.restore(snapshot, path)
    return session
  }

  getSnapshot = (): ProjectSessionState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private update(state: ProjectSessionState): void {
    this.state = state
    this.listeners.forEach((listener) => listener())
  }

  isDirty(): boolean {
    return this.state.savedFingerprint === null ||
      projectFingerprint(this.state.session) !== this.state.savedFingerprint
  }

  dispatch = (action: EditorSessionAction): void => {
    if (this.isEditingLocked() && action.type !== 'set-playhead' &&
      action.type !== 'select-projectiles' && action.type !== 'toggle-mute' &&
      action.type !== 'toggle-solo') return
    const previous = this.state.session
    const session = editorSessionReducer(previous, action)
    if (session === previous) return
    let changed: boolean
    switch (action.type) {
      case 'select-projectiles':
        changed = false
        break
      case 'set-playhead':
        changed = false
        break
      case 'set-view':
        changed = previous.view.zoom !== session.view.zoom ||
          previous.view.horizontalScroll !== session.view.horizontalScroll
        break
      case 'toggle-mute':
      case 'toggle-solo':
        changed = false
        break
      default:
        changed = projectFingerprint(previous) !== projectFingerprint(session)
    }
    this.update({
      ...this.state,
      session,
      revision: this.state.revision + (changed ? 1 : 0),
    })
  }

  async save(path: string, files?: ProjectFileTransport): Promise<void> {
    if (this.isEditingLocked()) {
      throw new ProjectPersistenceError('invalid_request', 'Stop playback before saving the project.')
    }
    if (this.state.saving) {
      throw new ProjectPersistenceError('invalid_request', 'A project save is already in progress.')
    }
    const { session, revision, projectId } = this.state
    const savedFingerprint = projectFingerprint(session)
    this.update({ ...this.state, saving: true })
    try {
      let snapshot: ProjectContainer
      try {
        snapshot = await createProjectSnapshot(session, projectId)
      } catch (error) {
        throw new ProjectPersistenceError('invalid_project', error instanceof Error ? error.message : String(error))
      }
      await saveProjectFile(path, snapshot, files, this.state.legacyProject ? this.state.path ?? undefined : undefined)
      this.update({ ...this.state, savedRevision: revision, savedFingerprint, path, legacyProject: false })
    } finally {
      this.update({ ...this.state, saving: false })
    }
  }

  private async replace(snapshot: ProjectContainer, path: string | null, revision: number, generation: number): Promise<void> {
    const token = this.editingToken()
    const session = await restoreProjectSnapshot(snapshot)
    if (!this.canCommitEditing(token) || this.state.saving || this.state.revision !== revision || this.generation !== generation) {
      throw new ProjectPersistenceError('invalid_request', 'The active project changed while the replacement was loading.')
    }
    this.generation += 1
    this.update({
      session,
      revision: 0,
      savedRevision: path === null ? null : 0,
      savedFingerprint: path === null ? null : projectFingerprint(session),
      path,
      saving: false,
      generation: this.generation,
      projectId: snapshot.projectId ?? crypto.randomUUID(),
      legacyProject: snapshot.projectId === undefined,
    })
  }

  async restore(snapshot: ProjectContainer, path: string | null = null): Promise<void> {
    if (this.isEditingLocked()) throw new ProjectPersistenceError('invalid_request', 'Stop playback before replacing the project.')
    if (this.state.saving) throw new ProjectPersistenceError('invalid_request', 'Cannot replace a project while saving.')
    const revision = this.state.revision
    const generation = this.generation
    try {
      await this.replace(snapshot, path, revision, generation)
    } catch (error) {
      if (error instanceof ProjectPersistenceError) throw error
      throw new ProjectPersistenceError('invalid_project', error instanceof Error ? error.message : String(error))
    }
  }

  async load(path: string, files?: ProjectFileTransport): Promise<void> {
    const token = this.editingToken()
    if (token === null) throw new ProjectPersistenceError('invalid_request', 'Stop playback before replacing the project.')
    if (this.state.saving) throw new ProjectPersistenceError('invalid_request', 'Cannot replace a project while saving.')
    const revision = this.state.revision
    const generation = this.generation
    const snapshot = await loadProjectFile(path, files)
    if (!this.canCommitEditing(token)) throw new ProjectPersistenceError('invalid_request', 'Playback started while the project was loading.')
    await this.replace(snapshot, path, revision, generation)
  }
}
