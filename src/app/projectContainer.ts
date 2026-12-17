import { strToU8, zipSync } from 'fflate'
import { deterministicStringify } from '../domain/serialization'
import type { EditorProjectData } from '../domain/types'
import { assertProjectData } from './projectData'

const FORMAT = 'pw-nes-editor-project'
const CURRENT_VERSION = 2
const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const MAX_SOURCE_BYTES = 100 * 1024 * 1024
const MAX_PROJECT_BYTES = 32 * 1024 * 1024
const MAX_MANIFEST_BYTES = 4096
const MAX_CONTAINER_BYTES = MAX_SOURCE_BYTES + MAX_PROJECT_BYTES + MAX_MANIFEST_BYTES + 4096
const MANIFEST = 'manifest.json'
const PROJECT = 'project.json'
const XML = 'source/original.musicxml'
const MXL = 'source/original.mxl'

export interface ProjectContainer {
  project: EditorProjectData
  source: { kind: 'musicxml' | 'mxl'; bytes: Uint8Array }
  projectId?: string
}

interface ManifestBase {
  format: typeof FORMAT
  source: typeof XML | typeof MXL
  sourceSha256: string
  projectSha256: string
}

type Manifest = ManifestBase & (
  | { formatVersion: 1 }
  | { formatVersion: typeof CURRENT_VERSION; projectId: string }
)

export class UnsupportedProjectVersionError extends Error {}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  return crc >>> 0
})

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff]
  return (crc ^ 0xffffffff) >>> 0
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function utf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

function parseJson(bytes: Uint8Array, name: string): unknown {
  try {
    return JSON.parse(utf8(bytes))
  } catch {
    throw new Error(`${name} is not valid UTF-8 JSON.`)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseManifest(value: unknown): Manifest {
  if (!isRecord(value)) {
    throw new Error('Project manifest is malformed.')
  }
  const manifest = value
  if (manifest.format !== FORMAT) throw new Error('Unsupported project format.')
  if (manifest.formatVersion !== 1 && manifest.formatVersion !== CURRENT_VERSION) {
    throw new UnsupportedProjectVersionError('Unsupported project format version.')
  }
  const keys = manifest.formatVersion === 1
    ? 'format,formatVersion,projectSha256,source,sourceSha256'
    : 'format,formatVersion,projectId,projectSha256,source,sourceSha256'
  if (Object.keys(manifest).sort().join(',') !== keys ||
    (manifest.formatVersion === CURRENT_VERSION &&
      (typeof manifest.projectId !== 'string' || !PROJECT_ID.test(manifest.projectId))) ||
    (manifest.source !== XML && manifest.source !== MXL) ||
    typeof manifest.sourceSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(manifest.sourceSha256) ||
    typeof manifest.projectSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(manifest.projectSha256)) {
    throw new Error('Project manifest is malformed.')
  }
  const base: ManifestBase = {
    format: FORMAT,
    source: manifest.source,
    sourceSha256: manifest.sourceSha256,
    projectSha256: manifest.projectSha256,
  }
  if (manifest.formatVersion === 1) return { ...base, formatVersion: 1 }
  if (typeof manifest.projectId !== 'string') throw new Error('Project manifest is malformed.')
  return { ...base, formatVersion: CURRENT_VERSION, projectId: manifest.projectId }
}

interface ZipEntry {
  name: string
  offset: number
  dataOffset: number
  size: number
  crc: number
}

function readEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  if (bytes.length > MAX_CONTAINER_BYTES || bytes.length < 22) {
    throw new Error('Project archive size is invalid.')
  }
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const end = bytes.length - 22
  const u16 = (offset: number) => data.getUint16(offset, true)
  const u32 = (offset: number) => data.getUint32(offset, true)
  if (u32(end) !== 0x06054b50 || u16(end + 4) !== 0 || u16(end + 6) !== 0 ||
    u16(end + 8) !== 3 || u16(end + 10) !== 3 || u16(end + 20) !== 0) {
    throw new Error('Project ZIP directory is malformed.')
  }
  const centralSize = u32(end + 12)
  const centralStart = u32(end + 16)
  if (centralStart + centralSize !== end) throw new Error('Project ZIP directory is malformed.')
  const entries: ZipEntry[] = []
  const names = new Set<string>()
  let cursor = centralStart
  for (let index = 0; index < 3; index++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50) throw new Error('Project ZIP directory is malformed.')
    const flags = u16(cursor + 8)
    const method = u16(cursor + 10)
    const crc = u32(cursor + 16)
    const compressed = u32(cursor + 20)
    const size = u32(cursor + 24)
    const nameLength = u16(cursor + 28)
    const extraLength = u16(cursor + 30)
    const commentLength = u16(cursor + 32)
    const disk = u16(cursor + 34)
    const offset = u32(cursor + 42)
    const next = cursor + 46 + nameLength + extraLength + commentLength
    if (next > end || flags !== 0 || method !== 0 || compressed !== size ||
      extraLength !== 0 || commentLength !== 0 || disk !== 0) {
      throw new Error('Unsupported project ZIP entry.')
    }
    const name = utf8(bytes.subarray(cursor + 46, cursor + 46 + nameLength))
    if (![MANIFEST, PROJECT, XML, MXL].includes(name) || names.has(name)) {
      throw new Error('Project ZIP contains an unsafe, unexpected, or duplicate entry.')
    }
    names.add(name)
    const limit = name === MANIFEST ? MAX_MANIFEST_BYTES : name === PROJECT ? MAX_PROJECT_BYTES : MAX_SOURCE_BYTES
    if (size > limit || offset + 30 > centralStart || u32(offset) !== 0x04034b50) {
      throw new Error('Project ZIP entry size or offset is invalid.')
    }
    const localNameLength = u16(offset + 26)
    const localExtraLength = u16(offset + 28)
    const dataOffset = offset + 30 + localNameLength + localExtraLength
    if (u16(offset + 6) !== flags || u16(offset + 8) !== method || u32(offset + 14) !== crc ||
      u32(offset + 18) !== size || u32(offset + 22) !== size || localExtraLength !== 0 ||
      dataOffset + size > centralStart ||
      utf8(bytes.subarray(offset + 30, offset + 30 + localNameLength)) !== name) {
      throw new Error('Project ZIP entry is malformed.')
    }
    entries.push({ name, offset, dataOffset, size, crc })
    cursor = next
  }
  if (cursor !== end) throw new Error('Project ZIP directory is malformed.')
  entries.sort((a, b) => a.offset - b.offset)
  let nextOffset = 0
  const result = new Map<string, Uint8Array>()
  for (const entry of entries) {
    if (entry.offset !== nextOffset) throw new Error('Project ZIP entries overlap or contain unexpected data.')
    const content = bytes.subarray(entry.dataOffset, entry.dataOffset + entry.size)
    if (crc32(content) !== entry.crc) throw new Error('Project ZIP entry failed its integrity check.')
    result.set(entry.name, content)
    nextOffset = entry.dataOffset + entry.size
  }
  if (nextOffset !== centralStart) throw new Error('Project ZIP contains unexpected data.')
  return result
}

export async function serializeProjectContainer(container: ProjectContainer): Promise<Uint8Array> {
  assertProjectData(container.project)
  if (container.projectId !== undefined && !PROJECT_ID.test(container.projectId)) {
    throw new Error('Project identifier is malformed.')
  }
  if ((container.source.kind !== 'musicxml' && container.source.kind !== 'mxl') ||
    !(container.source.bytes instanceof Uint8Array) || container.source.bytes.length === 0 ||
    container.source.bytes.length > MAX_SOURCE_BYTES) {
    throw new Error('Embedded MusicXML source is invalid or too large.')
  }
  const project = strToU8(deterministicStringify(container.project))
  if (project.length > MAX_PROJECT_BYTES) throw new Error('Project data exceeds the size limit.')
  const source = container.source.kind === 'mxl' ? MXL : XML
  const sourceBytes = container.source.bytes.slice()
  const base: ManifestBase = {
    format: FORMAT,
    source,
    sourceSha256: await sha256(sourceBytes),
    projectSha256: await sha256(project),
  }
  const manifest: Manifest = container.projectId === undefined
    ? { ...base, formatVersion: 1 }
    : { ...base, formatVersion: CURRENT_VERSION, projectId: container.projectId }
  return zipSync({
    [MANIFEST]: strToU8(deterministicStringify(manifest)),
    [PROJECT]: project,
    [source]: sourceBytes,
  }, { level: 0, mtime: new Date(2000, 0, 1) })
}

export async function deserializeProjectContainer(bytes: Uint8Array): Promise<ProjectContainer> {
  const entries = readEntries(bytes)
  const manifestBytes = entries.get(MANIFEST)
  const projectBytes = entries.get(PROJECT)
  if (!manifestBytes || !projectBytes) throw new Error('Project ZIP is missing required entries.')
  const manifest = parseManifest(parseJson(manifestBytes, MANIFEST))
  const source = entries.get(manifest.source)
  if (!source || source.length === 0 || entries.size !== 3) throw new Error('Project ZIP is missing its embedded source.')
  if (await sha256(source) !== manifest.sourceSha256 || await sha256(projectBytes) !== manifest.projectSha256) {
    throw new Error('Project contents failed their integrity check.')
  }
  const project = parseJson(projectBytes, PROJECT)
  assertProjectData(project)
  return {
    project,
    source: { kind: manifest.source === MXL ? 'mxl' : 'musicxml', bytes: source.slice() },
    ...(manifest.formatVersion === CURRENT_VERSION ? { projectId: manifest.projectId } : {}),
  }
}
