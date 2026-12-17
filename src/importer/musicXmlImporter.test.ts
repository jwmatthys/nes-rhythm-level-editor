import { Command } from '@tauri-apps/plugin-shell'
import * as core from '@tauri-apps/api/core'
import { describe, expect, it, vi } from 'vitest'
import {
  convertAndValidateImporterResponse,
  importMusicXml,
  importMusicXmlWithSource,
  parseImporterResponse,
} from './musicXmlImporter'

vi.mock('@tauri-apps/api/core', async (original) => ({
  ...await original<typeof import('@tauri-apps/api/core')>(),
  invoke: vi.fn(),
}))

function validScore() {
  return {
    parts: [{
      id: 'P1',
      displayName: 'Melody',
      notes: [{
        id: 'P1-note-1',
        sourcePartId: 'P1',
        onsetTick: 0,
        durationTicks: 96,
        midiPitch: 60,
      }],
      percussion: false,
      sourceMetadata: {
        musicXmlPartId: 'P1',
        musicXmlPartName: 'Melody',
      },
    }],
    timing: {
      bpm: 120,
      ticksPerQuarter: 96 as const,
      durationTicks: 96,
      timeSignatures: [{
        tick: 0,
        numerator: 4,
        denominator: 4 as const,
      }],
    },
  }
}

describe('MusicXML importer protocol', () => {
  it('accepts and validates a normalized successful response', () => {
    const response = {
      protocolVersion: 1,
      success: true,
      status: 'success',
      score: validScore(),
      diagnostics: [],
    }
    expect(parseImporterResponse(response)).not.toBeNull()
    expect(convertAndValidateImporterResponse(response).success).toBe(true)
  })

  it('preserves stable identifiers', () => {
    const result = convertAndValidateImporterResponse({
      protocolVersion: 1,
      success: true,
      status: 'success',
      score: validScore(),
      diagnostics: [],
    })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.score.parts[0].id).toBe('P1')
      expect(result.score.parts[0].notes[0].sourcePartId).toBe('P1')
    }
  })

  it('rejects malformed importer JSON', () => {
    expect(convertAndValidateImporterResponse({ success: true }).success).toBe(false)
  })

  it('rejects successful output that fails the Phase 2 validator', () => {
    const malformed = validScore()
    malformed.parts[0].notes[0].midiPitch = 35
    const result = convertAndValidateImporterResponse({
      protocolVersion: 1,
      success: true,
      status: 'success',
      score: malformed,
      diagnostics: [],
    })
    expect(result.success).toBe(false)
  })

  it('returns structured importer failures', () => {
    const result = convertAndValidateImporterResponse({
      protocolVersion: 1,
      success: false,
      status: 'failure',
      score: null,
      diagnostics: [{
        code: 'MALFORMED_XML',
        severity: 'error',
        message: 'Malformed MusicXML.',
      }],
    })
    expect(result).toEqual({
      success: false,
      diagnostics: [{
        code: 'MALFORMED_XML',
        severity: 'error',
        message: 'Malformed MusicXML.',
      }],
    })
  })

  it('surfaces string errors returned by the Tauri shell plugin', async () => {
    const execute = vi.spyOn(Command.prototype, 'execute')
      .mockRejectedValue('sidecar not allowed')
    try {
      expect(await importMusicXml('/path/with spaces.musicxml')).toEqual({
        success: false,
        diagnostics: [{
          code: 'IMPORTER_PROCESS_ERROR',
          severity: 'error',
          message: 'sidecar not allowed',
        }],
      })
    } finally {
      execute.mockRestore()
    }
  })

  it('imports the staged snapshot and retains the exact original bytes', async () => {
    const bytes = new Uint8Array([0x50, 0x4b, 0, 0xff])
    const invoke = vi.mocked(core.invoke)
      .mockResolvedValueOnce(bytes.buffer)
      .mockResolvedValueOnce('/private/staged.mxl')
      .mockResolvedValueOnce(undefined)
    const sidecar = vi.spyOn(Command, 'sidecar')
    const execute = vi.spyOn(Command.prototype, 'execute').mockResolvedValue({
      code: 0, signal: null, stderr: '', stdout: JSON.stringify({
        protocolVersion: 1, success: true, status: 'success', score: validScore(), diagnostics: [],
      }),
    })
    try {
      const imported = await importMusicXmlWithSource('/original.MXL')
      expect(imported.result.success).toBe(true)
      expect(imported.source).toEqual({ kind: 'mxl', bytes })
      expect(invoke).toHaveBeenNthCalledWith(1, 'read_import_source', { path: '/original.MXL' })
      expect(invoke).toHaveBeenNthCalledWith(2, 'stage_import_source', bytes, { headers: { 'source-kind': 'mxl' } })
      expect(sidecar).toHaveBeenCalledWith(
        'binaries/pw-musicxml-importer', ['--input', '/private/staged.mxl', '--protocol-version', '1'],
      )
      expect(invoke).toHaveBeenNthCalledWith(3, 'release_import_source', { path: '/private/staged.mxl' })
    } finally {
      invoke.mockReset()
      sidecar.mockRestore()
      execute.mockRestore()
    }
  })

  it('releases the staged source after an importer failure', async () => {
    const invoke = vi.mocked(core.invoke)
      .mockResolvedValueOnce(new Uint8Array([1]).buffer)
      .mockResolvedValueOnce('/private/staged.musicxml')
      .mockResolvedValueOnce(undefined)
    const execute = vi.spyOn(Command.prototype, 'execute').mockRejectedValue('failed')
    try {
      expect((await importMusicXmlWithSource('/original.xml')).result.success).toBe(false)
      expect(invoke).toHaveBeenLastCalledWith('release_import_source', { path: '/private/staged.musicxml' })
    } finally {
      invoke.mockReset()
      execute.mockRestore()
    }
  })
})
