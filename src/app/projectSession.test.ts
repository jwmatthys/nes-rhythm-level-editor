import { describe, expect, it } from 'vitest'
import preview from './fixtures/preview-score.json'
import type { NormalizedScore, ProjectileEvent } from '../domain/types'
import { createInitialEditorSession } from './editorSession'
import { createProjectSnapshot, ProjectSession, restoreProjectSnapshot } from './projectSession'
import type { ProjectFileTransport } from './projectPersistence'
import { deserializeProjectContainer } from './projectContainer'

const score = preview as NormalizedScore
const projectile: ProjectileEvent = {
  id: 'one', arrivalTick: 96, color: 'blue', trajectory: 4, speed: 2,
}

function create(kind: 'musicxml' | 'mxl' = 'musicxml') {
  const bytes = new Uint8Array([0x50, 0x4b, 0, 0xff, 13, 10])
  const session = new ProjectSession(createInitialEditorSession(score, { kind, bytes }))
  return { session, bytes }
}

function memoryFiles() {
  let bytes = new Uint8Array()
  const files: ProjectFileTransport = {
    async read() { return bytes.slice() },
    async write(_path, data) { bytes = data.slice() },
  }
  return files
}

describe('project session integration', () => {
  it('treats a metadata edit as one transaction and tracks restored content', async () => {
    const { session, bytes } = create()
    const files = memoryFiles()
    await session.save('/metadata.pwnme', files)
    const before = session.getSnapshot()
    session.dispatch({ type: 'set-metadata', metadata: { ...before.session.metadata }, difficulty: before.session.difficulty })
    expect(session.getSnapshot().revision).toBe(before.revision)
    expect(session.getSnapshot().session.undoStack).toHaveLength(0)
    session.dispatch({ type: 'set-tempo', tempo: 180 })
    const edited = { title: 'Meteor', composer: 'Author', description: 'Details' }
    session.dispatch({ type: 'set-metadata', metadata: edited, difficulty: 'hard' })
    expect(session.getSnapshot().session.undoStack).toHaveLength(2)
    expect(session.isDirty()).toBe(true)
    session.dispatch({ type: 'undo' })
    expect(session.getSnapshot().session).toMatchObject({ metadata: before.session.metadata, difficulty: 'easy', tempo: 180 })
    session.dispatch({ type: 'redo' })
    expect(session.getSnapshot().session).toMatchObject({ metadata: edited, difficulty: 'hard', tempo: 180 })
    expect(session.getSnapshot()).toMatchObject({ projectId: before.projectId, path: '/metadata.pwnme' })
    expect(session.getSnapshot().session.source?.bytes).toEqual(bytes)
    session.dispatch({ type: 'undo' })
    session.dispatch({ type: 'undo' })
    expect(session.isDirty()).toBe(false)
  })

  it('preserves a unique project identity across save, reopen, and save as', async () => {
    const first = create().session
    const second = create().session
    expect(first.getSnapshot().projectId).not.toBe(second.getSnapshot().projectId)
    const files = memoryFiles()
    const identity = first.getSnapshot().projectId
    await first.save('/one.pwnme', files)
    const reopened = await ProjectSession.open('/one.pwnme', files)
    expect(reopened.getSnapshot()).toMatchObject({ projectId: identity, legacyProject: false })
    await reopened.save('/two.pwnme', files)
    expect((await ProjectSession.open('/two.pwnme', files)).getSnapshot().projectId).toBe(identity)
  })

  it('identifies legacy projects and protects the original during copy migration', async () => {
    const original = create().session
    const legacy = await createProjectSnapshot(original.getSnapshot().session)
    const files = memoryFiles()
    const { serializeProjectContainer } = await import('./projectContainer')
    await files.write('/old.pwnme', await serializeProjectContainer(legacy))
    const opened = await ProjectSession.open('/old.pwnme', files)
    expect(opened.getSnapshot().legacyProject).toBe(true)
    let protectedPath: string | undefined
    const copy: ProjectFileTransport = {
      read: files.read,
      async write(path, bytes, originalPath) {
        protectedPath = originalPath
        await files.write(path, bytes)
      },
    }
    await opened.save('/new.pwnme', copy)
    expect(protectedPath).toBe('/old.pwnme')
    expect(opened.getSnapshot().legacyProject).toBe(false)
    opened.dispatch({ type: 'set-metadata', metadata: { title: 'Upgraded', composer: 'Author' }, difficulty: 'hard' })
    await opened.save('/new.pwnme', files)
    const reopened = await ProjectSession.open('/new.pwnme', files)
    expect(reopened.getSnapshot().projectId).toBe(opened.getSnapshot().projectId)
    expect(reopened.getSnapshot().session).toMatchObject({ metadata: { title: 'Upgraded', composer: 'Author' }, difficulty: 'hard' })
  })

  it.each(['musicxml', 'mxl'] as const)('captures and restores persistent data and %s bytes', async (kind) => {
    const { session, bytes } = create(kind)
    bytes[0] = 0
    session.dispatch({ type: 'assign-part', channel: 'triangle', partId: 'P-extra' })
    session.dispatch({ type: 'set-pulse-duty', channel: 'pulse1', duty: 25 })
    session.dispatch({ type: 'set-tempo', tempo: 180 })
    session.dispatch({ type: 'set-projectiles', projectiles: [projectile], selection: ['one'], trajectory: 4 })
    session.dispatch({ type: 'set-metadata', metadata: { title: 'Title', composer: 'Composer', description: 'Notes' }, difficulty: 'hard' })
    session.dispatch({ type: 'toggle-mute', channel: 'pulse1' })
    session.dispatch({ type: 'toggle-solo', channel: 'pulse2' })
    session.dispatch({ type: 'set-playhead', tick: 144 })
    session.dispatch({ type: 'set-view', zoom: 2, horizontalScroll: 50 })
    const snapshot = await createProjectSnapshot(session.getSnapshot().session)
    expect(snapshot.source).toEqual({ kind, bytes: new Uint8Array([0x50, 0x4b, 0, 0xff, 13, 10]) })
    expect(snapshot.project).toMatchObject({
      tempo: 180, channels: { triangle: { assignedPartId: 'P-extra' }, pulse1: { duty: 25 } },
      metadata: { title: 'Title', composer: 'Composer', description: 'Notes' }, difficulty: 'hard',
      previewTracks: {
        pulse1: { muted: false, solo: false },
        pulse2: { muted: false, solo: false },
      },
      view: { playheadTick: 0, zoom: 2, horizontalScroll: 50 },
      projectiles: [projectile],
    })
    const legacySnapshot = structuredClone(snapshot)
    legacySnapshot.project = {
      ...legacySnapshot.project,
      previewTracks: {
        ...legacySnapshot.project.previewTracks,
        pulse1: {
          ...legacySnapshot.project.previewTracks.pulse1,
          muted: true,
          solo: true,
        },
        pulse2: {
          ...legacySnapshot.project.previewTracks.pulse2,
          solo: true,
        },
      },
    }
    const restored = await restoreProjectSnapshot(legacySnapshot)
    expect(restored.score).toEqual(score)
    expect(restored.previewTracks).toMatchObject({
      pulse1: { muted: false, solo: false },
      pulse2: { muted: false, solo: false },
      triangle: { muted: false, solo: false },
      noise: { muted: false, solo: false },
    })
    expect(restored.selectedProjectileIds).toEqual([])
    expect(restored.undoStack).toEqual([])
    expect(restored.redoStack).toEqual([])
    expect(restored.playheadTick).toBe(0)
    expect(restored.lastTrajectory).toBe(1)
    expect(await createProjectSnapshot(restored)).toEqual(snapshot)
    snapshot.source.bytes[0] = 0
    expect(restored.source?.bytes[0]).toBe(0x50)
  })

  it('rejects invalid snapshots and failed reads without replacing the session', async () => {
    const { session } = create()
    session.dispatch({ type: 'set-tempo', tempo: 180 })
    const before = session.getSnapshot()
    const snapshot = await createProjectSnapshot(before.session)
    snapshot.project.tempo = 123
    await expect(session.restore(snapshot, '/project.pwnme')).rejects.toMatchObject({ code: 'invalid_project' })
    expect(session.getSnapshot()).toBe(before)
    const files: ProjectFileTransport = {
      async read() { throw new Error('inaccessible') },
      async write() { throw new Error('unexpected') },
    }
    await expect(session.load('/missing.pwnme', files)).rejects.toThrow('inaccessible')
    expect(session.getSnapshot()).toBe(before)
  })

  it('tracks persistent edits, undo/redo and non-undoable settings against saved content', async () => {
    const { session } = create()
    const files = memoryFiles()
    expect(session.isDirty()).toBe(true)
    await session.save('/a.pwnme', files)
    expect(session.isDirty()).toBe(false)
    const saved = session.getSnapshot().savedRevision
    session.dispatch({ type: 'select-projectiles', ids: [] })
    expect(session.getSnapshot().revision).toBe(saved)
    session.dispatch({ type: 'set-tempo', tempo: 180 })
    expect(session.isDirty()).toBe(true)
    session.dispatch({ type: 'undo' })
    expect(session.isDirty()).toBe(false)
    expect(session.getSnapshot().revision).toBeGreaterThan(saved!)
    session.dispatch({ type: 'redo' })
    expect(session.isDirty()).toBe(true)
    session.dispatch({ type: 'undo' })
    const revision = session.getSnapshot().revision
    session.dispatch({ type: 'toggle-mute', channel: 'pulse1' })
    session.dispatch({ type: 'toggle-solo', channel: 'pulse1' })
    expect(session.getSnapshot().session.previewTracks.pulse1).toMatchObject({ muted: false, solo: true })
    expect(session.getSnapshot().revision).toBe(revision)
    expect(session.isDirty()).toBe(false)
    session.dispatch({ type: 'set-view', zoom: 2, horizontalScroll: 50 })
    expect(session.isDirty()).toBe(true)
  })

  it('keeps playhead movement transient and saves historical playhead fields at zero', async () => {
    const { session } = create()
    const files = memoryFiles()
    await session.save('/playhead.pwnme', files)
    const saved = session.getSnapshot()

    session.dispatch({ type: 'set-playhead', tick: 144 })

    expect(session.getSnapshot().session.playheadTick).toBe(144)
    expect(session.getSnapshot().revision).toBe(saved.revision)
    expect(session.getSnapshot().session.undoStack).toEqual(saved.session.undoStack)
    expect(session.getSnapshot().session.redoStack).toEqual(saved.session.redoStack)
    expect(session.isDirty()).toBe(false)
    const snapshot = await createProjectSnapshot(session.getSnapshot().session)
    expect(snapshot.project.view.playheadTick).toBe(0)
    expect((await restoreProjectSnapshot(snapshot)).playheadTick).toBe(0)
  })

  it('marks only the captured revision saved when editing continues during an asynchronous save', async () => {
    const { session } = create()
    let release!: () => void
    let started!: () => void
    let written = new Uint8Array()
    const begun = new Promise<void>((resolve) => { started = resolve })
    const waiting = new Promise<void>((resolve) => { release = resolve })
    const files: ProjectFileTransport = {
      async read() { return written },
      async write(_path, bytes) { written = bytes.slice(); started(); await waiting },
    }
    session.dispatch({ type: 'set-tempo', tempo: 180 })
    const revision = session.getSnapshot().revision
    const saving = session.save('/a.pwnme', files)
    expect(session.getSnapshot().saving).toBe(true)
    await begun
    session.dispatch({ type: 'set-tempo', tempo: 210 })
    await expect(session.save('/a.pwnme', files)).rejects.toMatchObject({ code: 'invalid_request' })
    release()
    await saving
    expect((await deserializeProjectContainer(written)).project.tempo).toBe(180)
    expect(session.getSnapshot()).toMatchObject({ savedRevision: revision, saving: false, path: '/a.pwnme' })
    expect(session.isDirty()).toBe(true)
    session.dispatch({ type: 'undo' })
    expect(session.isDirty()).toBe(false)
  })

  it('preserves dirty state and path on failed saves', async () => {
    const { session } = create()
    const files = memoryFiles()
    await session.save('/original.pwnme', files)
    session.dispatch({ type: 'set-tempo', tempo: 180 })
    const savedRevision = session.getSnapshot().savedRevision
    const failing: ProjectFileTransport = {
      async read() { throw new Error('unexpected') },
      async write() { throw new Error('disk full') },
    }
    await expect(session.save('/other.pwnme', failing)).rejects.toThrow('disk full')
    expect(session.getSnapshot()).toMatchObject({ saving: false, path: '/original.pwnme', savedRevision })
    expect(session.isDirty()).toBe(true)
  })

  it('loads a fresh session without leaking selection or history', async () => {
    const first = create().session
    const second = create('mxl').session
    const files = memoryFiles()
    second.dispatch({ type: 'set-tempo', tempo: 210 })
    await second.save('/second.pwnme', files)
    first.dispatch({ type: 'set-projectiles', projectiles: [projectile], selection: ['one'] })
    await first.load('/second.pwnme', files)
    expect(first.getSnapshot().session).toMatchObject({
      tempo: 210, source: { kind: 'mxl' }, selectedProjectileIds: [], undoStack: [], redoStack: [],
    })
    expect(first.getSnapshot().path).toBe('/second.pwnme')
    expect(first.isDirty()).toBe(false)
  })

  it('does not replace edits made while a project is loading', async () => {
    const source = create().session
    const files = memoryFiles()
    await source.save('/source.pwnme', files)
    let release!: () => void
    const waiting = new Promise<void>((resolve) => { release = resolve })
    const slow: ProjectFileTransport = {
      async read(path) { await waiting; return files.read(path) },
      async write() { throw new Error('unexpected') },
    }
    const target = create().session
    const loading = target.load('/source.pwnme', slow)
    target.dispatch({ type: 'set-tempo', tempo: 180 })
    release()
    await expect(loading).rejects.toMatchObject({ code: 'invalid_request' })
    expect(target.getSnapshot().session.tempo).toBe(180)
    expect(target.isDirty()).toBe(true)
  })

  it('saves and restores projectile conflicts for later editing', async () => {
    const { session } = create()
    const projectiles: ProjectileEvent[] = Array.from({ length: 9 }, (_, index) => ({
      id: `conflict-${index}`, arrivalTick: index * 48, color: 'red', trajectory: 1, speed: 1,
    }))
    session.dispatch({ type: 'set-projectiles', projectiles })
    const files = memoryFiles()
    await session.save('/conflict.pwnme', files)
    const reopened = await ProjectSession.open('/conflict.pwnme', files)
    expect(reopened.getSnapshot().session.projectiles).toEqual(projectiles)
    expect(reopened.isDirty()).toBe(false)
  })
})
