import { describe, expect, it } from 'vitest'
import {
  calculateMeasureBoundaries,
  isValidTick,
  roundTempo,
  snapToEighth,
  tickToMeasureBeat,
  ticksToNtscFrame,
  ticksToNtscFrameChecked,
} from './musicalTiming'

describe('musical timing', () => {
  it('uses 96 ticks per quarter and snaps to eighth notes', () => {
    expect(snapToEighth(25)).toBe(48)
    expect(snapToEighth(24)).toBe(48)
    expect(snapToEighth(23)).toBe(0)
  })

  it('validates ticks', () => {
    expect(isValidTick(0)).toBe(true)
    expect(isValidTick(-1)).toBe(false)
    expect(isValidTick(1.5)).toBe(false)
  })

  it('rounds supported tempos with exact halves upward', () => {
    expect(roundTempo(undefined)).toBe(120)
    expect(roundTempo(45)).toBe(60)
    expect(roundTempo(44)).toBe(30)
    expect(roundTempo(75)).toBe(90)
    expect(roundTempo(239)).toBe(240)
  })

  it('returns exact independent NTSC frame values', () => {
    expect(ticksToNtscFrame(0, 120)).toBe(0n)
    expect(ticksToNtscFrame(96, 120)).toBe(30n)
    expect(ticksToNtscFrame(384, 120)).toBe(120n)
  })

  it('does not accumulate rounded frame intervals', () => {
    expect(ticksToNtscFrame(96, 90)).toBe(40n)
    expect(ticksToNtscFrame(192, 90)).toBe(80n)
    expect(ticksToNtscFrame(288, 90)).toBe(120n)
  })

  it('handles changing meters', () => {
    const signatures = [
      { tick: 0, numerator: 4, denominator: 4 as const },
      { tick: 384, numerator: 3, denominator: 4 as const },
      { tick: 672, numerator: 4, denominator: 4 as const },
      { tick: 1056, numerator: 2, denominator: 4 as const },
    ]
    expect(calculateMeasureBoundaries(1248, signatures)).toEqual([
      0, 384, 672, 1056, 1248,
    ])
    expect(tickToMeasureBeat(384, signatures)).toEqual({ measure: 2, beat: 1 })
  })

  it('rejects unrepresentable timestamp overflow', () => {
    expect(ticksToNtscFrameChecked(Number.MAX_SAFE_INTEGER, 30).overflow).toBe(true)
  })

  it('supports all approved tempos', () => {
    for (const bpm of [30, 60, 90, 120, 150, 180, 210, 240]) {
      expect(ticksToNtscFrame(96, bpm)).toBeGreaterThanOrEqual(0n)
    }
  })
})
