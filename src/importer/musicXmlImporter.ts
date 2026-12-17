import { Command } from '@tauri-apps/plugin-shell'
import { invoke } from '@tauri-apps/api/core'
import type { ProjectContainer } from '../app/projectContainer'
import { validateNormalizedScore } from '../domain/validation'
import type {
  NormalizedScore,
  ValidationDiagnostic,
} from '../domain/types'

export interface ImporterDiagnostic {
  code: string
  severity: 'error' | 'warning'
  message: string
  partId?: string | null
  partName?: string | null
  measureNumber?: number
  musicalPosition?: number
}

export interface ImporterResponse {
  protocolVersion: 1
  success: boolean
  status: 'success' | 'failure'
  score: NormalizedScore | null
  diagnostics: readonly ImporterDiagnostic[]
}

export type ImportMusicXmlResult =
  | { success: true; score: NormalizedScore }
  | { success: false; diagnostics: readonly ImporterDiagnostic[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseImporterResponse(value: unknown): ImporterResponse | null {
  if (!isRecord(value)) return null
  if (value.protocolVersion !== 1 ||
    typeof value.success !== 'boolean' ||
    (value.status !== 'success' && value.status !== 'failure') ||
    !Array.isArray(value.diagnostics)) return null
  if (value.success) {
    if (!isRecord(value.score)) return null
  } else if (value.score !== null) {
    return null
  }
  for (const diagnostic of value.diagnostics) {
    if (!isRecord(diagnostic) ||
      typeof diagnostic.code !== 'string' ||
      typeof diagnostic.message !== 'string' ||
      (diagnostic.severity !== 'error' && diagnostic.severity !== 'warning')) {
      return null
    }
  }
  return value as unknown as ImporterResponse
}

export function convertAndValidateImporterResponse(
  value: unknown,
): ImportMusicXmlResult {
  const response = parseImporterResponse(value)
  if (!response) {
    return {
      success: false,
      diagnostics: [{
        code: 'MALFORMED_IMPORTER_RESPONSE',
        severity: 'error',
        message: 'The MusicXML importer returned malformed JSON.',
      }],
    }
  }
  if (!response.success || response.score === null) {
    return { success: false, diagnostics: response.diagnostics }
  }

  const score = response.score
  const validation = validateNormalizedScore(score)
  if (!validation.valid) {
    const diagnostics: readonly ImporterDiagnostic[] =
      validation.blockingErrors.map((diagnostic: ValidationDiagnostic) => ({
        code: diagnostic.code,
        severity: diagnostic.severity,
        message: diagnostic.message,
      }))
    return { success: false, diagnostics }
  }
  return { success: true, score }
}

export async function importMusicXml(
  inputPath: string,
): Promise<ImportMusicXmlResult> {
  try {
    const command = Command.sidecar(
      'binaries/pw-musicxml-importer',
      ['--input', inputPath, '--protocol-version', '1'],
    )
    const output = await command.execute()
    if (output.code !== 0) {
      return {
        success: false,
        diagnostics: [{
          code: 'IMPORTER_PROCESS_ERROR',
          severity: 'error',
          message: `The MusicXML importer exited with code ${output.code ?? 'unknown'}.`,
        }],
      }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(output.stdout)
    } catch {
      return {
        success: false,
        diagnostics: [{
          code: 'MALFORMED_IMPORTER_RESPONSE',
          severity: 'error',
          message: 'The MusicXML importer did not return valid JSON.',
        }],
      }
    }
    return convertAndValidateImporterResponse(parsed)
  } catch (error) {
    return {
      success: false,
      diagnostics: [{
        code: 'IMPORTER_PROCESS_ERROR',
        severity: 'error',
        message: typeof error === 'string'
          ? error
          : error instanceof Error
            ? error.message
            : 'The MusicXML importer could not be started.',
      }],
    }
  }
}

export async function importMusicXmlWithSource(path: string): Promise<{
  result: ImportMusicXmlResult
  source: ProjectContainer['source']
}> {
  const kind = path.toLowerCase().endsWith('.mxl') ? 'mxl' : 'musicxml'
  const buffer = await invoke<ArrayBuffer>('read_import_source', { path })
  if (!(buffer instanceof ArrayBuffer)) throw new Error('Native source read returned a non-binary response.')
  const bytes = new Uint8Array(buffer)
  const stagedPath = await invoke<string>('stage_import_source', bytes, {
    headers: { 'source-kind': kind },
  })
  try {
    return { result: await importMusicXml(stagedPath), source: { kind, bytes } }
  } finally {
    await invoke<void>('release_import_source', { path: stagedPath })
  }
}
