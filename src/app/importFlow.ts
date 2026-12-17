import { createInitialEditorSession, type EditorSession } from './editorSession'
import type { ImportMusicXmlResult } from '../importer/musicXmlImporter'
import type { NormalizedScore } from '../domain/types'
import { validateNormalizedScore } from '../domain/validation'
import type { ProjectContainer } from './projectContainer'

export function createSessionFromImport(
  result: ImportMusicXmlResult,
  source: ProjectContainer['source'] | null = null,
): EditorSession | null {
  if (!result.success || !validateNormalizedScore(result.score).valid) return null
  return createInitialEditorSession(result.score, source)
}

export function createSessionFromBrowserFixture(
  score: NormalizedScore,
): EditorSession | null {
  if (!validateNormalizedScore(score).valid) return null
  return createInitialEditorSession(score)
}
