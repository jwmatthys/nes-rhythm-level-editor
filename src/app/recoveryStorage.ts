import { invoke } from '@tauri-apps/api/core'
import { deserializeProjectContainer, serializeProjectContainer, type ProjectContainer } from './projectContainer'

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const MAX_METADATA = 32768

export interface RecoveryMetadata {
  projectId: string
  snapshotId: string
  revision: number
  createdAt: string
  originalPath: string | null
  title: string
}

export interface RecoveryCandidate {
  metadata: RecoveryMetadata
  snapshot: ProjectContainer
}

export interface RecoveryTransport {
  list(): Promise<string[]>
  read(id: string): Promise<Uint8Array>
  write(metadata: RecoveryMetadata, expected: string | null, bytes: Uint8Array): Promise<void>
  delete(id: string, expected: string | null): Promise<void>
}

export const nativeRecoveryTransport: RecoveryTransport = {
  list: () => invoke<string[]>('list_recoveries'),
  async read(id) {
    const bytes = await invoke<ArrayBuffer>('read_recovery', { id })
    if (!(bytes instanceof ArrayBuffer)) throw new Error('Recovery read did not return binary data.')
    return new Uint8Array(bytes)
  },
  write(metadata, expected, bytes) {
    return invoke<void>('write_recovery', bytes, {
      headers: {
        'recovery-metadata': encodeURIComponent(JSON.stringify(metadata)),
        ...(expected === null ? {} : { 'recovery-expected': expected }),
      },
    })
  },
  delete: (id, expected) => invoke<void>('delete_recovery', { id, expected }),
}

function parseMetadata(value: unknown, id: string): RecoveryMetadata {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Recovery metadata is malformed.')
  }
  const data = value as Record<string, unknown>
  if (Object.keys(data).sort().join(',') !== 'createdAt,originalPath,projectId,revision,snapshotId,title' ||
    data.projectId !== id || !ID.test(id) || typeof data.snapshotId !== 'string' || !ID.test(data.snapshotId) ||
    typeof data.revision !== 'number' || !Number.isSafeInteger(data.revision) || data.revision < 0 ||
    typeof data.createdAt !== 'string' || !Number.isFinite(Date.parse(data.createdAt)) ||
    !(data.originalPath === null || typeof data.originalPath === 'string') || typeof data.title !== 'string') {
    throw new Error('Recovery metadata is malformed.')
  }
  return {
    projectId: id, snapshotId: data.snapshotId, revision: data.revision,
    createdAt: data.createdAt, originalPath: data.originalPath, title: data.title,
  }
}

export async function readRecovery(id: string, transport: RecoveryTransport = nativeRecoveryTransport): Promise<RecoveryCandidate> {
  const bytes = await transport.read(id)
  if (bytes.length < 5) throw new Error('Recovery file is truncated.')
  const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true)
  if (size > MAX_METADATA || size + 4 >= bytes.length) throw new Error('Recovery metadata is malformed.')
  const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(4, size + 4)))
  const metadata = parseMetadata(data, id)
  const snapshot = await deserializeProjectContainer(bytes.subarray(size + 4))
  if (snapshot.projectId !== id) throw new Error('Recovery project identity does not match its metadata.')
  if (snapshot.project.metadata.title !== metadata.title) throw new Error('Recovery title does not match its project.')
  return { metadata, snapshot }
}

export async function writeRecovery(
  metadata: RecoveryMetadata,
  expected: string | null,
  snapshot: ProjectContainer,
  transport: RecoveryTransport = nativeRecoveryTransport,
): Promise<void> {
  parseMetadata(metadata, metadata.projectId)
  if (snapshot.projectId !== metadata.projectId) throw new Error('Recovery project identity does not match its metadata.')
  const bytes = await serializeProjectContainer(snapshot)
  const verified = await deserializeProjectContainer(bytes)
  if (verified.projectId !== metadata.projectId) throw new Error('Recovery project identity is invalid.')
  await transport.write(metadata, expected, bytes)
}
