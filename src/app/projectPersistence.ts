import { invoke } from '@tauri-apps/api/core'
import {
  deserializeProjectContainer,
  serializeProjectContainer,
  UnsupportedProjectVersionError,
  type ProjectContainer,
} from './projectContainer'

export type ProjectPersistenceErrorCode =
  | 'invalid_path'
  | 'same_file'
  | 'invalid_request'
  | 'permission_denied'
  | 'not_found'
  | 'too_large'
  | 'storage_full'
  | 'io_error'
  | 'durability_uncertain'
  | 'invalid_project'
  | 'unsupported_version'
  | 'native_error'

export class ProjectPersistenceError extends Error {
  readonly code: ProjectPersistenceErrorCode

  constructor(
    code: ProjectPersistenceErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'ProjectPersistenceError'
    this.code = code
  }
}

export interface ProjectFileTransport {
  read(path: string): Promise<Uint8Array>
  write(path: string, bytes: Uint8Array, protectedPath?: string): Promise<void>
}

const NATIVE_ERROR_CODES: readonly ProjectPersistenceErrorCode[] = [
  'invalid_path', 'same_file', 'invalid_request', 'permission_denied', 'not_found',
  'too_large', 'storage_full', 'io_error', 'durability_uncertain',
]

function nativeError(error: unknown): ProjectPersistenceError {
  if (error instanceof ProjectPersistenceError) return error
  if (typeof error === 'object' && error !== null && 'code' in error && 'message' in error &&
    typeof error.code === 'string' && typeof error.message === 'string') {
    const code = NATIVE_ERROR_CODES.find((item) => item === error.code)
    if (code) return new ProjectPersistenceError(code, error.message)
  }
  const message = error instanceof Error ? error.message : String(error)
  return new ProjectPersistenceError('native_error', `Native project operation failed: ${message}`)
}

const nativeProjectFiles: ProjectFileTransport = {
  async read(path) {
    try {
      const bytes = await invoke<ArrayBuffer>('read_project_file', { path })
      if (!(bytes instanceof ArrayBuffer)) {
        throw new Error('Native project read returned a non-binary response.')
      }
      return new Uint8Array(bytes)
    } catch (error) {
      throw nativeError(error)
    }
  },
  async write(path, bytes, protectedPath) {
    try {
      await invoke<void>('write_project_file', bytes, {
        headers: {
          'project-path': encodeURIComponent(path),
          ...(protectedPath === undefined ? {} : { 'protected-project-path': encodeURIComponent(protectedPath) }),
        },
      })
    } catch (error) {
      throw nativeError(error)
    }
  },
}

function invalidProject(error: unknown): ProjectPersistenceError {
  const message = error instanceof Error ? error.message : String(error)
  return new ProjectPersistenceError(
    error instanceof UnsupportedProjectVersionError ? 'unsupported_version' : 'invalid_project',
    message,
  )
}

export async function loadProjectFile(
  path: string,
  files: ProjectFileTransport = nativeProjectFiles,
): Promise<ProjectContainer> {
  let bytes: Uint8Array
  try {
    bytes = await files.read(path)
  } catch (error) {
    throw nativeError(error)
  }
  try {
    return await deserializeProjectContainer(bytes)
  } catch (error) {
    throw invalidProject(error)
  }
}

export async function saveProjectFile(
  path: string,
  project: ProjectContainer,
  files: ProjectFileTransport = nativeProjectFiles,
  protectedPath?: string,
): Promise<void> {
  let bytes: Uint8Array
  try {
    bytes = await serializeProjectContainer(project)
    await deserializeProjectContainer(bytes)
  } catch (error) {
    throw invalidProject(error)
  }
  try {
    await files.write(path, bytes, protectedPath)
  } catch (error) {
    throw nativeError(error)
  }
}
