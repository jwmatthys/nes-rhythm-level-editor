import { strToU8, strFromU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import preview from './fixtures/preview-score.json'
import { createInitialEditorSession } from './editorSession'
import { deserializeProjectContainer, serializeProjectContainer, type ProjectContainer } from './projectContainer'
import type { EditorProjectData, NormalizedScore } from '../domain/types'

function fixture(kind: 'musicxml' | 'mxl' = 'musicxml'): ProjectContainer {
  const score = preview as NormalizedScore
  const session = createInitialEditorSession(score)
  return {
    project: {
      score,
      tempo: 180,
      channels: session.channels,
      projectiles: [
        { id: 'one', arrivalTick: 0, color: 'red', trajectory: 1, speed: 4 },
        { id: 'end', arrivalTick: 1536, color: 'blue', trajectory: 8, speed: 1 },
      ],
      metadata: { title: 'Test', composer: 'Author', description: 'Example' },
      difficulty: 'hard',
      previewTracks: {
        ...session.previewTracks,
        pulse1: { muted: true, solo: false, volume: 0.5 },
        pulse2: { muted: false, solo: true, volume: 1 },
      },
      view: { playheadTick: 144, horizontalScroll: 50, zoom: 2 },
    },
    source: {
      kind,
      bytes: kind === 'mxl' ? new Uint8Array([0x50, 0x4b, 3, 4, 0, 0xff]) : strToU8('<score-partwise/>'),
    },
  }
}

function repack(entries: Record<string, Uint8Array>, level: 0 | 6 = 0): Uint8Array {
  return zipSync(entries, { level, mtime: new Date(2000, 0, 1) })
}

describe('project container', () => {
  it('round-trips version 2 identities and rejects malformed identifiers', async () => {
    const projectId = crypto.randomUUID()
    const project = { ...fixture(), projectId }
    const archive = await serializeProjectContainer(project)
    expect(await deserializeProjectContainer(archive)).toEqual(project)
    const entries = unzipSync(archive)
    const manifest: Record<string, unknown> = JSON.parse(strFromU8(entries['manifest.json']))
    expect(manifest.formatVersion).toBe(2)
    manifest.projectId = 'invalid'
    entries['manifest.json'] = strToU8(JSON.stringify(manifest))
    await expect(deserializeProjectContainer(repack(entries))).rejects.toThrow(/malformed/)
    await expect(serializeProjectContainer({ ...project, projectId: 'invalid' })).rejects.toThrow(/identifier/)
  })

  it.each(['musicxml', 'mxl'] as const)('round-trips %s source and project data deterministically', async (kind) => {
    const original = fixture(kind)
    const before = structuredClone(original)
    const archive = await serializeProjectContainer(original)
    expect(await serializeProjectContainer(original)).toEqual(archive)
    expect(await deserializeProjectContainer(archive)).toEqual(original)
    expect(original).toEqual(before)
  })

  it('preserves editable scheduling conflicts, including arrival at composition end', async () => {
    const input = fixture()
    const projectiles = Array.from({ length: 9 }, (_, i) => ({
      id: `p${i}`,
      arrivalTick: i * 48,
      color: 'red' as const,
      trajectory: 1 as const,
      speed: 1 as const,
    }))
    const project: EditorProjectData = { ...input.project, projectiles: [...projectiles, input.project.projectiles[1]] }
    const output = await deserializeProjectContainer(await serializeProjectContainer({ ...input, project }))
    expect(output.project.projectiles).toEqual(project.projectiles)
  })

  it('rejects unknown versions, malformed JSON, missing entries, and corruption', async () => {
    const archive = await serializeProjectContainer(fixture())
    const entries = unzipSync(archive)
    const manifest: Record<string, unknown> = JSON.parse(strFromU8(entries['manifest.json']))
    manifest.formatVersion = 3
    await expect(deserializeProjectContainer(repack({ ...entries, 'manifest.json': strToU8(JSON.stringify(manifest)) })))
      .rejects.toThrow('version')
    await expect(deserializeProjectContainer(repack({ ...entries, 'manifest.json': strToU8('{') })))
      .rejects.toThrow('JSON')
    const { 'project.json': omitted, ...missing } = entries
    expect(omitted).toBeDefined()
    await expect(deserializeProjectContainer(repack(missing))).rejects.toThrow()
    const damaged = archive.slice()
    damaged[50] ^= 0xff
    await expect(deserializeProjectContainer(damaged)).rejects.toThrow()
  })

  it('rejects unsafe and duplicate entry names and compressed archives', async () => {
    const entries = unzipSync(await serializeProjectContainer(fixture()))
    const unsafe = repack({
      'manifest.json': entries['manifest.json'],
      'project.json': entries['project.json'],
      '../original.xml': entries['source/original.musicxml'],
    })
    await expect(deserializeProjectContainer(unsafe)).rejects.toThrow(/unsafe|unexpected/)
    const duplicate = repack({
      'manifest.json': entries['manifest.json'],
      'project.json': entries['project.json'],
      'xroject.json': entries['project.json'],
    })
    const replacement = strToU8('xroject.json')
    for (let i = 0; i <= duplicate.length - replacement.length; i++) {
      if (replacement.every((byte, offset) => duplicate[i + offset] === byte)) duplicate[i] = 'p'.charCodeAt(0)
    }
    await expect(deserializeProjectContainer(duplicate)).rejects.toThrow(/duplicate/)
    await expect(deserializeProjectContainer(repack(entries, 6))).rejects.toThrow(/Unsupported/)
  })

  it('detects changed source content even when its ZIP checksum is recalculated', async () => {
    const entries = unzipSync(await serializeProjectContainer(fixture()))
    entries['source/original.musicxml'] = strToU8('<different/>')
    await expect(deserializeProjectContainer(repack(entries))).rejects.toThrow(/integrity/)
  })

  it('validates project JSON even when its manifest hash and ZIP checksum match', async () => {
    const entries = unzipSync(await serializeProjectContainer(fixture()))
    const project: Record<string, unknown> = JSON.parse(strFromU8(entries['project.json']))
    project.tempo = 123
    entries['project.json'] = strToU8(JSON.stringify(project))
    const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(entries['project.json']).buffer)
    const manifest: Record<string, unknown> = JSON.parse(strFromU8(entries['manifest.json']))
    manifest.projectSha256 = Array.from(
      new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'),
    ).join('')
    entries['manifest.json'] = strToU8(JSON.stringify(manifest))
    await expect(deserializeProjectContainer(repack(entries))).rejects.toThrow(/malformed/)
  })

  it('rejects forged sizes before accessing or decompressing entry data', async () => {
    const archive = await serializeProjectContainer(fixture())
    const data = new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
    const directory = data.getUint32(archive.length - 6, true)
    data.setUint32(directory + 20, 5000, true)
    data.setUint32(directory + 24, 5000, true)
    await expect(deserializeProjectContainer(archive)).rejects.toThrow(/size/)
  })

  it('accepts a valid score whose first meter starts at a later measure boundary', async () => {
    const input = fixture()
    input.project = {
      ...input.project,
      score: {
        ...input.project.score,
        timing: {
          ...input.project.score.timing,
          timeSignatures: [{ tick: 384, numerator: 4, denominator: 4 }],
        },
      },
    }
    expect((await deserializeProjectContainer(await serializeProjectContainer(input))).project.score)
      .toEqual(input.project.score)
  })

  it('preserves arbitrary source metadata keys without prototype-related data loss', async () => {
    const input = fixture()
    const first = input.project.score.parts[0]
    input.project = {
      ...input.project,
      score: {
        ...input.project.score,
        parts: [
          { ...first, sourceMetadata: JSON.parse('{"__proto__":"original","constructor":"value"}') },
          ...input.project.score.parts.slice(1),
        ],
      },
    }
    const loaded = await deserializeProjectContainer(await serializeProjectContainer(input))
    expect(loaded.project.score.parts[0].sourceMetadata).toEqual(input.project.score.parts[0].sourceMetadata)
  })

  it('rejects malformed project data without silently repairing it', async () => {
    const input = fixture()
    input.project = {
      ...input.project,
      channels: { ...input.project.channels, pulse1: { ...input.project.channels.pulse1, volume: 0 } },
    }
    await expect(serializeProjectContainer(input)).rejects.toThrow(/malformed/)
  })
})
