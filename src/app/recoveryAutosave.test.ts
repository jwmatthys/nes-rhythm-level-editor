import { afterEach, describe, expect, it, vi } from 'vitest'
import preview from './fixtures/preview-score.json'
import { createInitialEditorSession } from './editorSession'
import { createProjectSnapshot, ProjectSession, restoreProjectSnapshot } from './projectSession'
import { deserializeProjectContainer } from './projectContainer'
import { RecoveryAutosave } from './recoveryAutosave'
import type { RecoveryMetadata, RecoveryTransport } from './recoveryStorage'
import type { NormalizedScore } from '../domain/types'

function setup() {
  const session = new ProjectSession(createInitialEditorSession(preview as NormalizedScore, {
    kind: 'mxl', bytes: new Uint8Array([0x50, 0x4b, 0, 0xff]),
  }))
  const writes: RecoveryMetadata[] = []
  let wake: (() => void) | null = null
  const transport: RecoveryTransport = {
    async list() { return [] },
    async read() { throw new Error('unexpected read') },
    async write(metadata) { writes.push(metadata); wake?.(); wake = null },
    async delete() {},
  }
  const written = () => new Promise<void>((resolve) => { wake = resolve })
  return { session, writes, transport, written }
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('recovery autosave scheduling', () => {
  it('autosaves metadata after the debounce without changing saved status or identity', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { session, transport } = setup()
    const original = session.getSnapshot()
    await session.restore(await createProjectSnapshot(original.session, original.projectId), '/saved.pwnme')
    let bytes: Uint8Array | undefined
    let complete!: () => void
    const written = new Promise<void>((resolve) => { complete = resolve })
    transport.write = async (_metadata, _expected, data) => { bytes = data.slice(); complete() }
    const autosave = new RecoveryAutosave(session, vi.fn(), transport)
    session.dispatch({ type: 'set-metadata', metadata: { title: 'Recovered', composer: 'Author', description: 'Notes' }, difficulty: 'intermediate' })
    await vi.advanceTimersByTimeAsync(29_999)
    expect(bytes).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    await written
    const snapshot = await deserializeProjectContainer(bytes!)
    const restored = await restoreProjectSnapshot(snapshot)
    expect(restored).toMatchObject({ metadata: { title: 'Recovered', composer: 'Author', description: 'Notes' }, difficulty: 'intermediate' })
    expect(snapshot.projectId).toBe(original.projectId)
    expect(snapshot.source.bytes).toEqual(original.session.source?.bytes)
    expect(session.isDirty()).toBe(true)
    expect(session.getSnapshot().path).toBe('/saved.pwnme')
    await autosave.stop()
  })

  it('does not autosave transient selection, Mute, or Solo changes in a clean project', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { session, writes, transport } = setup()
    const state = session.getSnapshot()
    await session.restore(await createProjectSnapshot(state.session, state.projectId), '/saved.pwnme')
    const autosave = new RecoveryAutosave(session, vi.fn(), transport)
    session.dispatch({ type: 'select-projectiles', ids: [] })
    session.dispatch({ type: 'toggle-mute', channel: 'pulse1' })
    session.dispatch({ type: 'toggle-solo', channel: 'noise' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(session.getSnapshot().revision).toBe(state.revision)
    expect(session.isDirty()).toBe(false)
    expect(writes).toHaveLength(0)
    await autosave.stop()
  })

  it('does not create recovery snapshots for playhead movement', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { session, writes, transport } = setup()
    const state = session.getSnapshot()
    await session.restore(await createProjectSnapshot(state.session, state.projectId), '/saved.pwnme')
    const autosave = new RecoveryAutosave(session, vi.fn(), transport)

    session.dispatch({ type: 'set-playhead', tick: 144 })
    await vi.advanceTimersByTimeAsync(60_000)

    expect(session.isDirty()).toBe(false)
    expect(writes).toHaveLength(0)
    await autosave.stop()
  })

  it('debounces persistent changes and ignores transient changes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { session, writes, transport, written } = setup()
    const autosave = new RecoveryAutosave(session, vi.fn(), transport)
    await vi.advanceTimersByTimeAsync(20_000)
    session.dispatch({ type: 'set-tempo', tempo: 180 })
    await vi.advanceTimersByTimeAsync(20_000)
    session.dispatch({ type: 'select-projectiles', ids: [] })
    expect(writes).toHaveLength(0)
    const first = written()
    await vi.advanceTimersByTimeAsync(10_000)
    await first
    expect(writes).toHaveLength(1)
    expect(writes[0].revision).toBe(session.getSnapshot().revision)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(writes).toHaveLength(1)
    await autosave.stop()
  })

  it('does not claim edits made during an asynchronous write were protected', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { session, transport } = setup()
    const writes: RecoveryMetadata[] = []
    let release!: () => void
    let began!: () => void
    let beganSecond!: () => void
    const started = new Promise<void>((resolve) => { began = resolve })
    const secondStarted = new Promise<void>((resolve) => { beganSecond = resolve })
    const waiting = new Promise<void>((resolve) => { release = resolve })
    transport.write = async (metadata) => {
      writes.push(metadata)
      if (writes.length === 1) { began(); await waiting }
      else beganSecond()
    }
    const autosave = new RecoveryAutosave(session, vi.fn(), transport)
    await vi.advanceTimersByTimeAsync(30_000)
    await started
    session.dispatch({ type: 'set-tempo', tempo: 180 })
    release()
    await vi.advanceTimersByTimeAsync(30_000)
    await secondStarted
    expect(writes.map((item) => item.revision)).toEqual([0, 1])
    await autosave.stop()
  })

  it('does not write again when undo restores already protected content', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { session, writes, transport, written } = setup()
    const autosave = new RecoveryAutosave(session, vi.fn(), transport)
    const first = written()
    await vi.advanceTimersByTimeAsync(30_000)
    await first
    session.dispatch({ type: 'set-tempo', tempo: 180 })
    session.dispatch({ type: 'undo' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(writes).toHaveLength(1)
    await autosave.stop()
  })

  it('retries failed writes without marking them protected', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { session, transport } = setup()
    let attempts = 0
    let failed!: () => void
    let succeeded!: () => void
    const failure = new Promise<void>((resolve) => { failed = resolve })
    const success = new Promise<void>((resolve) => { succeeded = resolve })
    transport.write = async () => {
      attempts += 1
      if (attempts === 1) throw new Error('disk full')
      succeeded()
    }
    const autosave = new RecoveryAutosave(session, () => failed(), transport)
    await vi.advanceTimersByTimeAsync(30_000)
    await failure
    await Promise.resolve()
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(30_000)
    await success
    expect(attempts).toBe(2)
    await autosave.stop()
  })

  it('does not delete a recovery containing edits newer than a manual save', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { session, writes, transport, written } = setup()
    const remove = vi.fn(async () => {})
    transport.delete = remove
    const autosave = new RecoveryAutosave(session, vi.fn(), transport)
    const first = written()
    await vi.advanceTimersByTimeAsync(30_000)
    await first
    session.dispatch({ type: 'set-tempo', tempo: 180 })
    const second = written()
    await vi.advanceTimersByTimeAsync(30_000)
    await second
    await autosave.saved(0)
    expect(remove).not.toHaveBeenCalled()
    await autosave.saved(1)
    expect(remove).toHaveBeenCalledWith(session.getSnapshot().projectId, writes[1].snapshotId)
    await autosave.stop()
  })

  it('waits for an in-flight write before allowing session replacement', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { session, transport } = setup()
    let release!: () => void
    let began!: () => void
    const started = new Promise<void>((resolve) => { began = resolve })
    const waiting = new Promise<void>((resolve) => { release = resolve })
    transport.write = async () => { began(); await waiting }
    const autosave = new RecoveryAutosave(session, vi.fn(), transport)
    await vi.advanceTimersByTimeAsync(30_000)
    await started
    let stopped = false
    const stopping = autosave.stop().then((protectedRecovery) => { stopped = true; return protectedRecovery })
    await Promise.resolve()
    expect(stopped).toBe(false)
    release()
    expect((await stopping)?.revision).toBe(0)
    expect(stopped).toBe(true)
  })
})
