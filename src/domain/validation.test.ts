import { describe, expect, it } from 'vitest'
import {
  automaticChannelAssignments,
  validateNormalizedScore,
  validateProjectileEvents,
  validateRhythmGameLevel,
  validateNESMusic,
} from './validation'
import type {
  NESMusicExportV1,
  NormalizedScore,
  ProjectileEvent,
  RhythmGameLevelExportV1,
} from './types'

function musicFixture(): NESMusicExportV1 {
  return {
    format: 'pw-nes-music',
    formatVersion: 1,
    metadata: { title: 'Fixture', composer: 'Test' },
    timing: {
      bpm: 120,
      ticksPerQuarter: 96,
      durationTicks: 768,
      timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
    },
    channels: {
      pulse1: { duty: 50, volume: 12, notes: [] },
      pulse2: { duty: 50, volume: 12, notes: [] },
      triangle: { notes: [] },
      noise: { volume: 10, burstFrames: 6, envelope: 'constant', notes: [] },
    },
  }
}

describe('musical validation', () => {
  it('accepts a valid monophonic normalized score', () => {
    const score: NormalizedScore = {
      parts: [{
        id: 'part-1',
        displayName: 'Melody',
        percussion: false,
        notes: [
          { id: 'n1', sourcePartId: 'part-1', onsetTick: 0, durationTicks: 96, midiPitch: 60 },
          { id: 'n2', sourcePartId: 'part-1', onsetTick: 96, durationTicks: 96, midiPitch: 64 },
        ],
      }],
      timing: {
        bpm: 120,
        ticksPerQuarter: 96,
        durationTicks: 384,
        timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
      },
    }
    expect(validateNormalizedScore(score).valid).toBe(true)
  })

  it('rejects overlapping notes', () => {
    const score: NormalizedScore = {
      parts: [{
        id: 'part-1',
        displayName: 'Melody',
        percussion: false,
        notes: [
          { id: 'n1', sourcePartId: 'part-1', onsetTick: 0, durationTicks: 96, midiPitch: 60 },
          { id: 'n2', sourcePartId: 'part-1', onsetTick: 48, durationTicks: 96, midiPitch: 64 },
        ],
      }],
      timing: {
        bpm: 120,
        ticksPerQuarter: 96,
        durationTicks: 384,
        timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
      },
    }
    expect(validateNormalizedScore(score).blockingErrors
      .some((diagnostic) => diagnostic.code === 'OVERLAPPING_NOTES')).toBe(true)
  })

  it('assigns percussion and pitched parts deterministically', () => {
    const score: NormalizedScore = {
      parts: [
        { id: 'noise', displayName: 'Percussion', percussion: true, notes: [] },
        { id: 'lead', displayName: 'Lead', percussion: false, notes: [] },
        { id: 'bass', displayName: 'Bass', percussion: false, notes: [] },
      ],
      timing: {
        bpm: 120,
        ticksPerQuarter: 96,
        durationTicks: 384,
        timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
      },
    }
    expect(automaticChannelAssignments(score.parts)).toEqual([
      { channelId: 'pulse1', partId: 'lead' },
      { channelId: 'pulse2', partId: 'bass' },
      { channelId: 'triangle', partId: null },
      { channelId: 'noise', partId: 'noise' },
    ])
  })
})

describe('projectile validation', () => {
  it('accepts a projectile at the composition end and reports malformed properties', () => {
    const projectile: ProjectileEvent = { id: 'end', arrivalTick: 768, color: 'red', trajectory: 1, speed: 1 }
    expect(validateProjectileEvents([projectile], 768, 120).valid).toBe(true)
    const malformed: ProjectileEvent = JSON.parse(JSON.stringify({ ...projectile, speed: 0 }))
    expect(validateProjectileEvents([malformed], 768, 120).diagnostics.map((item) => item.code)).toContain('INVALID_PROJECTILE_SPEED')
  })

  it('reports timestamp overflow after shared pre-roll without iterating through empty frames', () => {
    const lastTick = Math.floor(Number((0xffff_ffffn * 655171n * 240n) / 24609375n) / 48) * 48
    const projectiles: ProjectileEvent[] = [
      { id: 'early', arrivalTick: 0, color: 'red', trajectory: 1, speed: 1 },
      { id: 'late', arrivalTick: lastTick, color: 'blue', trajectory: 1, speed: 1 },
    ]
    const result = validateProjectileEvents(projectiles, lastTick, 240)
    expect(result.diagnostics.find((item) => item.code === 'TIMESTAMP_OVERFLOW')?.entityIds).toEqual(['late'])
  })
  it('rejects duplicate and quantized arrivals', () => {
    const projectiles: ProjectileEvent[] = [
      { id: 'a', arrivalTick: 384, color: 'red', trajectory: 1, speed: 1 },
      { id: 'b', arrivalTick: 384, color: 'blue', trajectory: 2, speed: 2 },
    ]
    const result = validateProjectileEvents(projectiles, 768, 120)
    expect(result.blockingErrors.some((item) => item.code === 'DUPLICATE_PROJECTILE_TICK')).toBe(true)
  })

  it('rejects nine projectiles at exactly overlapping capacity', () => {
    const projectiles: ProjectileEvent[] = Array.from({ length: 9 }, (_, index) => ({
      id: `p${index + 1}`,
      arrivalTick: index * 48,
      color: 'red',
      trajectory: 1,
      speed: 1,
    }))
    const result = validateProjectileEvents(projectiles, 768, 120)
    expect(result.blockingErrors.some((item) => item.code === 'PROJECTILE_CAPACITY')).toBe(true)
  })
})

describe('export validation', () => {
  it('accepts NES music and music-only levels', () => {
    expect(validateNESMusic(musicFixture()).valid).toBe(true)
    const level: RhythmGameLevelExportV1 = {
      format: 'pw-nes-rhythm-level',
      formatVersion: 1,
      game: 'nes-rhythm-game',
      metadata: {
        title: 'Fixture',
        composer: 'Test',
        difficulty: 'easy',
      },
      music: musicFixture(),
      projectiles: [],
    }
    expect(validateRhythmGameLevel(level).valid).toBe(true)
  })

  it('rejects unsupported format versions', () => {
    const music = { ...musicFixture(), formatVersion: 2 } as unknown as NESMusicExportV1
    expect(validateNESMusic(music).blockingErrors
      .some((item) => item.code === 'UNSUPPORTED_FORMAT_VERSION')).toBe(true)
  })
})
