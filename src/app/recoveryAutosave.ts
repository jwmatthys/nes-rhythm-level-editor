import { createProjectSnapshot, projectFingerprint, type ProjectSession } from './projectSession'
import { nativeRecoveryTransport, readRecovery, writeRecovery, type RecoveryTransport } from './recoveryStorage'

export const AUTOSAVE_DELAY_MS = 30_000

export interface ProtectedRecovery {
  snapshotId: string
  fingerprint: string
  revision: number
  originalPath: string | null
}

export class RecoveryAutosave {
  private readonly projectId: string
  private readonly generation: number
  private readonly unsubscribe: () => void
  private seenRevision: number
  private timer: ReturnType<typeof setTimeout> | null = null
  private inFlight: Promise<void> | null = null
  private paused = false
  private stopped = false
  private protectedRecovery: ProtectedRecovery | null
  private readonly session: ProjectSession
  private readonly onError: (error: unknown) => void
  private readonly transport: RecoveryTransport
  private readonly delay: number

  constructor(
    session: ProjectSession,
    onError: (error: unknown) => void,
    transport: RecoveryTransport = nativeRecoveryTransport,
    protectedRecovery: ProtectedRecovery | null = null,
    delay = AUTOSAVE_DELAY_MS,
  ) {
    this.session = session
    this.onError = onError
    this.transport = transport
    this.delay = delay
    const state = session.getSnapshot()
    this.projectId = state.projectId
    this.generation = state.generation
    this.seenRevision = state.revision
    this.protectedRecovery = protectedRecovery
    this.unsubscribe = session.subscribe(() => this.changed())
    if (session.isDirty() && protectedRecovery === null) this.schedule()
  }

  private changed(): void {
    const state = this.session.getSnapshot()
    if (this.stopped || state.projectId !== this.projectId || state.generation !== this.generation) return
    if (state.revision === this.seenRevision) return
    this.seenRevision = state.revision
    this.cancelTimer()
    if (this.session.isDirty()) this.schedule()
  }

  private cancelTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }

  private schedule(): void {
    if (this.stopped || this.paused) return
    this.cancelTimer()
    this.timer = setTimeout(() => {
      this.timer = null
      if (this.inFlight) {
        void this.inFlight.then(() => {
          if (!this.stopped && !this.paused && this.timer === null && this.session.isDirty()) {
            this.inFlight = this.capture().finally(() => { this.inFlight = null })
          }
        })
        return
      }
      this.inFlight = this.capture().finally(() => { this.inFlight = null })
    }, this.delay)
  }

  private async capture(): Promise<void> {
    if (this.stopped || this.paused || !this.session.isDirty()) return
    const state = this.session.getSnapshot()
    if (state.projectId !== this.projectId || state.generation !== this.generation) return
    const fingerprint = projectFingerprint(state.session)
    if (fingerprint === this.protectedRecovery?.fingerprint) {
      this.protectedRecovery.revision = state.revision
      return
    }
    let attemptedId: string | null = null
    try {
      const snapshot = await createProjectSnapshot(state.session, this.projectId)
      if (this.stopped || this.paused) return
      const current = this.session.getSnapshot()
      if (current.projectId !== this.projectId || current.generation !== this.generation) return
      const snapshotId = crypto.randomUUID()
      attemptedId = snapshotId
      const originalPath = state.path ?? this.protectedRecovery?.originalPath ?? null
      await writeRecovery({
        projectId: this.projectId,
        snapshotId,
        revision: state.revision,
        createdAt: new Date().toISOString(),
        originalPath,
        title: state.session.metadata.title,
      }, this.protectedRecovery?.snapshotId ?? null, snapshot, this.transport)
      this.protectedRecovery = { snapshotId, fingerprint, revision: state.revision, originalPath }
    } catch (error) {
      this.onError(error)
      if (attemptedId) {
        try {
          const current = await readRecovery(this.projectId, this.transport)
          if (current.metadata.snapshotId === attemptedId) {
            this.protectedRecovery = {
              snapshotId: attemptedId, fingerprint: '', revision: state.revision,
              originalPath: current.metadata.originalPath,
            }
          }
        } catch (readError) {
          console.error('Could not inspect recovery after a failed write:', readError)
        }
      }
      if (!this.stopped && !this.paused && this.session.isDirty()) this.schedule()
    }
  }

  async saved(revision: number): Promise<void> {
    this.paused = true
    this.cancelTimer()
    try {
      await this.inFlight
      if (this.protectedRecovery && this.protectedRecovery.revision <= revision) {
        await this.transport.delete(this.projectId, this.protectedRecovery.snapshotId)
        this.protectedRecovery = null
      }
    } catch (error) {
      this.onError(error)
    } finally {
      this.paused = false
      if (!this.stopped && this.session.isDirty()) this.schedule()
    }
  }

  async stop(discard = false): Promise<ProtectedRecovery | null> {
    this.stopped = true
    this.cancelTimer()
    this.unsubscribe()
    await this.inFlight
    if (discard && this.protectedRecovery) {
      await this.transport.delete(this.projectId, this.protectedRecovery.snapshotId)
      this.protectedRecovery = null
    }
    return this.protectedRecovery
  }
}
