import { describe, expect, it } from 'vitest'
import validMusic from '../../fixtures/valid-four-channel-music.json'
import emptyMusic from '../../fixtures/valid-empty-channels-music.json'
import validLevel from '../../fixtures/valid-rhythm-level.json'
import musicOnlyLevel from '../../fixtures/music-only-level.json'
import repeatedNotes from '../../fixtures/repeated-notes-music.json'
import overlappingMusic from '../../fixtures/invalid-musical-overlap.json'
import invalidChannels from '../../fixtures/invalid-channel-assignment.json'
import { validateMusicSchema, validateRhythmLevelSchema } from './schemaValidation'
import { validateNESMusic } from './validation'
import type { NESMusicExportV1 } from './types'

describe('JSON schemas', () => {
  it('accepts valid music fixtures', () => {
    expect(validateMusicSchema(validMusic)).toEqual([])
    expect(validateMusicSchema(emptyMusic)).toEqual([])
    expect(validateMusicSchema(repeatedNotes)).toEqual([])
  })

  it('accepts valid level fixtures', () => {
    expect(validateRhythmLevelSchema(validLevel)).toEqual([])
    expect(validateRhythmLevelSchema(musicOnlyLevel)).toEqual([])
  })

  it('rejects malformed and unsupported exports', () => {
    expect(validateMusicSchema({ format: 'wrong' }).length).toBeGreaterThan(0)
    expect(validateRhythmLevelSchema({
      ...validLevel,
      formatVersion: 2,
    }).length).toBeGreaterThan(0)
  })

  it('rejects semantically overlapping or invalid-channel music', () => {
    expect(validateNESMusic(overlappingMusic as NESMusicExportV1).valid).toBe(false)
    expect(validateNESMusic(invalidChannels as NESMusicExportV1).valid).toBe(false)
  })
})
