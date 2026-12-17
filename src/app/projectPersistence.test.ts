import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import originalMusicXml from '../../importer/test_fixtures/single-part.musicxml?raw'
import preview from './fixtures/preview-score.json'
import { createInitialEditorSession } from './editorSession'
import { loadProjectFile, saveProjectFile } from './projectPersistence'
import type { ProjectContainer } from './projectContainer'
import type { NormalizedScore } from '../domain/types'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

function fixture(kind: 'musicxml' | 'mxl' = 'mxl'): ProjectContainer {
  const score = preview as NormalizedScore
  const session = createInitialEditorSession(score)
  const musicXml = strToU8(originalMusicXml)
  const source = kind === 'mxl'
    ? zipSync({
      'META-INF/container.xml': strToU8(
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="score.musicxml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>',
      ),
      'score.musicxml': musicXml,
    }, { level: 6, mtime: new Date(2000, 0, 1) })
    : musicXml
  return {
    project: {
      score,
      tempo: 180,
      channels: session.channels,
      projectiles: [{ id: 'event', arrivalTick: 48, color: 'blue', trajectory: 2, speed: 3 }],
      metadata: { title: 'Test', composer: 'Author' },
      difficulty: 'easy',
      previewTracks: session.previewTracks,
      view: { playheadTick: 48, horizontalScroll: 50, zoom: 2 },
    },
    source: { kind, bytes: source },
  }
}

describe('project file service', () => {
  beforeEach(() => { invoke.mockReset() })

  it.each(['musicxml', 'mxl'] as const)('saves and loads a project with exact %s source bytes', async (kind) => {
    const path = '/user/音 score.pwnme'
    let stored = new Uint8Array()
    invoke.mockImplementation(async (command: string, args: unknown, options?: { headers: Record<string, string> }) => {
      if (command === 'write_project_file') {
        expect(options?.headers['project-path']).toBe(encodeURIComponent(path))
        if (!(args instanceof Uint8Array)) throw new Error('Expected binary project data')
        stored = new Uint8Array(args)
        return undefined
      }
      expect(command).toBe('read_project_file')
      expect(args).toEqual({ path })
      return stored.slice().buffer
    })
    const project = fixture(kind)
    await saveProjectFile(path, project)
    expect(await loadProjectFile(path)).toEqual(project)
    expect(invoke).toHaveBeenCalledTimes(2)
  })

  it('rejects invalid projects before calling native write', async () => {
    const project = fixture()
    project.project = { ...project.project, tempo: 123 }
    await expect(saveProjectFile('/user/score.pwnme', project)).rejects.toMatchObject({
      code: 'invalid_project',
    })
    expect(invoke).not.toHaveBeenCalled()
  })

  it('rejects corrupt and unsupported files without returning a project', async () => {
    invoke.mockResolvedValueOnce(new Uint8Array([1, 2, 3]).buffer)
    await expect(loadProjectFile('/user/score.pwnme')).rejects.toMatchObject({ code: 'invalid_project' })

    let archive = new Uint8Array()
    invoke.mockImplementationOnce(async (_command: string, bytes: Uint8Array) => {
      archive = new Uint8Array(bytes)
    })
    await saveProjectFile('/user/score.pwnme', fixture())
    const entries = unzipSync(archive)
    const manifest: Record<string, unknown> = JSON.parse(strFromU8(entries['manifest.json']))
    manifest.formatVersion = 3
    entries['manifest.json'] = strToU8(JSON.stringify(manifest))
    invoke.mockResolvedValueOnce(zipSync(entries, { level: 0, mtime: new Date(2000, 0, 1) }).buffer)
    await expect(loadProjectFile('/user/score.pwnme')).rejects.toMatchObject({ code: 'unsupported_version' })
  })

  it('returns structured native errors for missing, inaccessible and uncertain writes', async () => {
    invoke.mockRejectedValueOnce({ code: 'not_found', message: 'File not found' })
    await expect(loadProjectFile('/missing.pwnme')).rejects.toMatchObject({
      code: 'not_found', message: 'File not found',
    })
    invoke.mockRejectedValueOnce({ code: 'permission_denied', message: 'Access denied' })
    await expect(saveProjectFile('/locked.pwnme', fixture())).rejects.toMatchObject({
      code: 'permission_denied', message: 'Access denied',
    })
    invoke.mockRejectedValueOnce({
      code: 'durability_uncertain',
      message: 'The project was replaced, but directory synchronization failed.',
    })
    await expect(saveProjectFile('/project.pwnme', fixture())).rejects.toMatchObject({
      code: 'durability_uncertain',
    })
  })
})
