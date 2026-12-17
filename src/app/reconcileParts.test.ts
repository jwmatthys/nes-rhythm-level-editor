import { describe, expect, it } from 'vitest'
import { createInitialEditorSession } from './editorSession'
import { reconcileReimportAssignments } from './reconcileParts'
import type { ImportedPart, NormalizedScore } from '../domain/types'

function part(id: string, displayName: string, options: {
  sourceId?: string
  percussion?: boolean
  pitch?: number
} = {}): ImportedPart {
  return {
    id,
    displayName,
    percussion: options.percussion ?? false,
    notes: [{
      id: `${id}-note`,
      sourcePartId: id,
      onsetTick: 0,
      durationTicks: 48,
      midiPitch: options.pitch ?? 60,
    }],
    ...(options.sourceId ? { sourceMetadata: { musicXmlPartId: options.sourceId } } : {}),
  }
}

function score(parts: readonly ImportedPart[]): NormalizedScore {
  return {
    parts,
    timing: {
      bpm: 120,
      ticksPerQuarter: 96,
      durationTicks: 384,
      timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
    },
  }
}

describe('reimport assignment reconciliation', () => {
  it('preserves assignments and instrument settings across renames and reordering', () => {
    const previous = score([part('lead', 'Lead'), part('bass', 'Bass')])
    const channels = createInitialEditorSession(previous).channels
    const replacement = score([
      part('new', 'New'),
      part('bass', 'Low'),
      part('lead', 'Melody'),
    ])
    const result = reconcileReimportAssignments(previous, replacement, channels)
    expect(result.channels).toEqual(channels)
    expect(result.issues).toEqual([])
  })

  it('matches stable source IDs before unique names when internal IDs change', () => {
    const previous = score([part('old', 'Lead', { sourceId: 'P1' })])
    const channels = createInitialEditorSession(previous).channels
    const replacement = score([
      part('other', 'Lead', { sourceId: 'P2' }),
      part('new', 'Renamed', { sourceId: 'P1' }),
    ])
    const result = reconcileReimportAssignments(previous, replacement, channels)
    expect(result.channels.pulse1.assignedPartId).toBe('new')
    expect(result.issues).toEqual([])
  })

  it('uses a unique name only when both scores have an unambiguous match', () => {
    const previous = score([part('old', 'Lead')])
    const channels = createInitialEditorSession(previous).channels
    const unique = reconcileReimportAssignments(previous, score([part('new', 'Lead')]), channels)
    expect(unique.channels.pulse1.assignedPartId).toBe('new')

    const duplicate = reconcileReimportAssignments(
      previous,
      score([part('new1', 'Lead'), part('new2', 'Lead')]),
      channels,
    )
    expect(duplicate.channels.pulse1.assignedPartId).toBeNull()
    expect(duplicate.issues).toEqual([{ channel: 'pulse1', partId: 'old', reason: 'ambiguous' }])
  })

  it('does not replace a part with a same-named part with a conflicting source ID', () => {
    const previous = score([part('old', 'Lead', { sourceId: 'P1' })])
    const channels = createInitialEditorSession(previous).channels
    const replacement = score([part('new', 'Lead', { sourceId: 'P2' })])
    const result = reconcileReimportAssignments(previous, replacement, channels)
    expect(result.channels.pulse1.assignedPartId).toBeNull()
    expect(result.issues).toEqual([{ channel: 'pulse1', partId: 'old', reason: 'missing' }])
  })

  it('leaves removed or newly incompatible parts unassigned without assigning new parts', () => {
    const previous = score([
      part('lead', 'Lead'),
      part('bass', 'Bass'),
      part('drums', 'Drums', { percussion: true, pitch: 48 }),
    ])
    const channels = createInitialEditorSession(previous).channels
    const replacement = score([
      part('lead', 'Lead', { pitch: 84 }),
      part('drums', 'Drums', { percussion: true, pitch: 64 }),
      part('extra', 'Extra'),
    ])
    const result = reconcileReimportAssignments(previous, replacement, channels)
    expect(result.channels.pulse1.assignedPartId).toBeNull()
    expect(result.channels.pulse2.assignedPartId).toBeNull()
    expect(result.channels.triangle.assignedPartId).toBeNull()
    expect(result.channels.noise.assignedPartId).toBeNull()
    expect(result.issues).toEqual([
      { channel: 'pulse1', partId: 'lead', reason: 'incompatible' },
      { channel: 'pulse2', partId: 'bass', reason: 'missing' },
      { channel: 'noise', partId: 'drums', reason: 'incompatible' },
    ])
  })

  it('does not silently map multiple previous parts to one replacement', () => {
    const previous = score([
      part('one', 'One', { sourceId: 'shared' }),
      part('two', 'Two', { sourceId: 'other' }),
    ])
    const channels = createInitialEditorSession(previous).channels
    const replacement = score([part('two', 'New', { sourceId: 'shared' })])
    const result = reconcileReimportAssignments(previous, replacement, channels)
    expect(result.channels.pulse1.assignedPartId).toBeNull()
    expect(result.channels.pulse2.assignedPartId).toBeNull()
    expect(result.issues).toEqual([
      { channel: 'pulse1', partId: 'one', reason: 'ambiguous' },
      { channel: 'pulse2', partId: 'two', reason: 'ambiguous' },
    ])
  })
})
