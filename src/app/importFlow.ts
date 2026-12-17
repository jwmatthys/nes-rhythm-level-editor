import { createInitialEditorSession, type EditorSession } from './editorSession'
import type { ImportMusicXmlResult } from '../importer/musicXmlImporter'
import type { NormalizedScore } from '../domain/types'
import { validateNormalizedScore } from '../domain/validation'

export function createSessionFromImport(
  result: ImportMusicXmlResult,
): EditorSession | null {
  if (!result.success || !validateNormalizedScore(result.score).valid) return null
  return createInitialEditorSession(result.score)
}

export function createSessionFromBrowserFixture(
  score: NormalizedScore,
): EditorSession | null {
  if (!validateNormalizedScore(score).valid) return null
  return createInitialEditorSession(score)
}
