import { describe, expect, it } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import preview from './fixtures/preview-score.json'
import { createInitialEditorSession } from './editorSession'
import { serializeProjectContainer } from './projectContainer'
import { createProjectSnapshot, ProjectSession } from './projectSession'
import { readRecovery, writeRecovery, type RecoveryMetadata, type RecoveryTransport } from './recoveryStorage'
import type { NormalizedScore, ProjectileEvent } from '../domain/types'

function memoryTransport() {
  const records = new Map<string, Uint8Array>()
  const transport: RecoveryTransport = {
    async list() { return [...records.keys()] },
    async read(id) {
      const record = records.get(id)
      if (!record) throw new Error('not found')
      return record.slice()
    },
    async write(metadata, _expected, bytes) {
      const header = new TextEncoder().encode(JSON.stringify(metadata))
      const record = new Uint8Array(4 + header.length + bytes.length)
      new DataView(record.buffer).setUint32(0, header.length, true)
      record.set(header, 4)
      record.set(bytes, 4 + header.length)
      records.set(metadata.projectId, record)
    },
    async delete(id) { records.delete(id) },
  }
  return { records, transport }
}

describe('validated recovery snapshots', () => {
  it('preserves complete project state, source bytes, and editable conflicts', async () => {
    const source = new Uint8Array([0x50, 0x4b, 0, 0xff])
    const session = new ProjectSession(createInitialEditorSession(preview as NormalizedScore, { kind: 'mxl', bytes: source }))
    const projectiles: ProjectileEvent[] = Array.from({ length: 9 }, (_, index) => ({
      id: `conflict-${index}`, arrivalTick: index * 48, color: 'red', trajectory: 1, speed: 1,
    }))
    session.dispatch({ type: 'assign-part', channel: 'triangle', partId: 'P-extra' })
    session.dispatch({ type: 'set-pulse-duty', channel: 'pulse1', duty: 25 })
    session.dispatch({ type: 'set-tempo', tempo: 180 })
    session.dispatch({ type: 'set-projectiles', projectiles, selection: ['conflict-0'] })
    session.dispatch({ type: 'set-metadata', metadata: { title: 'Title', composer: 'Author' }, difficulty: 'hard' })
    session.dispatch({ type: 'toggle-mute', channel: 'pulse1' })
    session.dispatch({ type: 'toggle-solo', channel: 'pulse2' })
    session.dispatch({ type: 'set-view', zoom: 2, horizontalScroll: 50 })
    const state = session.getSnapshot()
    const snapshot = await createProjectSnapshot(state.session, state.projectId)
    const metadata: RecoveryMetadata = {
      projectId: state.projectId, snapshotId: crypto.randomUUID(), revision: state.revision,
      createdAt: new Date().toISOString(), originalPath: '/missing/project.pwnme', title: 'Title',
    }
    const { transport } = memoryTransport()
    await writeRecovery(metadata, null, snapshot, transport)
    const recovered = await readRecovery(state.projectId, transport)
    expect(recovered.snapshot).toEqual(snapshot)
    expect(recovered.snapshot.source.bytes).toEqual(source)
    const restored = new ProjectSession(createInitialEditorSession(snapshot.project.score, snapshot.source))
    await restored.restore(recovered.snapshot, null)
    expect(restored.isDirty()).toBe(true)
    expect(restored.getSnapshot().session).toMatchObject({
      tempo: 180, projectiles, selectedProjectileIds: [], undoStack: [], redoStack: [],
      view: { zoom: 2, horizontalScroll: 50 },
    })
  })

  it('rejects corrupt containers and metadata without discarding them', async () => {
    const session = new ProjectSession(createInitialEditorSession(preview as NormalizedScore, {
      kind: 'musicxml', bytes: new Uint8Array([1, 2, 3]),
    }))
    const state = session.getSnapshot()
    const metadata: RecoveryMetadata = {
      projectId: state.projectId, snapshotId: crypto.randomUUID(), revision: 0,
      createdAt: new Date().toISOString(), originalPath: null, title: state.session.metadata.title,
    }
    const { records, transport } = memoryTransport()
    await writeRecovery(metadata, null, await createProjectSnapshot(state.session, state.projectId), transport)
    const record = records.get(state.projectId)!
    record[record.length - 1] ^= 0xff
    await expect(readRecovery(state.projectId, transport)).rejects.toThrow()
    expect(records.has(state.projectId)).toBe(true)
  })

  it('rejects unsupported container versions without discarding the recovery', async () => {
    const session = new ProjectSession(createInitialEditorSession(preview as NormalizedScore, {
      kind: 'musicxml', bytes: new Uint8Array([1, 2, 3]),
    }))
    const state = session.getSnapshot()
    const snapshot = await createProjectSnapshot(state.session, state.projectId)
    const entries = unzipSync(await serializeProjectContainer(snapshot))
    const manifest: Record<string, unknown> = JSON.parse(strFromU8(entries['manifest.json']))
    manifest.formatVersion = 3
    entries['manifest.json'] = strToU8(JSON.stringify(manifest))
    const { records, transport } = memoryTransport()
    await transport.write({
      projectId: state.projectId, snapshotId: crypto.randomUUID(), revision: 0,
      createdAt: new Date().toISOString(), originalPath: null, title: state.session.metadata.title,
    }, null, zipSync(entries, { level: 0, mtime: new Date(2000, 0, 1) }))
    await expect(readRecovery(state.projectId, transport)).rejects.toThrow('version')
    expect(records.has(state.projectId)).toBe(true)
  })
})
