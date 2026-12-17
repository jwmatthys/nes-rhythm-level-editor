import { describe, expect, it } from 'vitest'
import { createSessionFromBrowserFixture, createSessionFromImport } from './importFlow'
import type { NormalizedScore } from '../domain/types'

const score: NormalizedScore = {
  parts: [],
  timing: {
    bpm: 120,
    ticksPerQuarter: 96,
    durationTicks: 384,
    timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
  },
}

describe('editor import flow', () => {
  it('initializes a session only from a valid normalized import', () => {
    const session = createSessionFromImport({
      success: true,
      score,
    })
    expect(session?.tempo).toBe(120)
    expect(session?.playheadTick).toBe(0)
  })

  it('does not create or replace a session when import failed', () => {
    const existing = createSessionFromBrowserFixture(score)
    const failed = createSessionFromImport({
      success: false,
      diagnostics: [{
        code: 'MALFORMED_XML',
        severity: 'error',
        message: 'Malformed file.',
      }],
    })
    expect(existing).not.toBeNull()
    expect(failed).toBeNull()
    expect(existing?.score).toBe(score)
  })

  it('rejects invalid browser fixture data', () => {
    const invalid = {
      ...score,
      parts: [{
        id: 'bad',
        displayName: 'Bad',
        percussion: false,
        notes: [{
          id: 'n1',
          sourcePartId: 'bad',
          onsetTick: 0,
          durationTicks: 96,
          midiPitch: 84,
        }],
      }],
    } as NormalizedScore
    expect(createSessionFromBrowserFixture(invalid)).toBeNull()
  })
})
