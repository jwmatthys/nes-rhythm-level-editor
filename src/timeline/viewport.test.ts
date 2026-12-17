import { describe, expect, it } from 'vitest'
import {
  clampScroll,
  resizeViewport,
  tickToX,
  visibleTickRange,
  xToTick,
  zoomAroundAnchor,
} from './viewport'
import { buildTimelineGrid } from './grid'
import { noteToRect, pitchScale, visibleNotes } from './pianoRoll'
import type { ImportedPart, TimeSignature } from '../domain/types'

describe('shared timeline viewport', () => {
  it('maps ticks and pixels inversely within floating point tolerance', () => {
    const x = tickToX(192, 100, 2.5)
    expect(x).toBe(380)
    expect(xToTick(x, 100, 2.5)).toBeCloseTo(192)
  })

  it('clamps scroll and handles compositions shorter than the viewport', () => {
    expect(clampScroll(500, 300, 100, 1)).toBe(0)
    expect(clampScroll(500, 300, 1000, 1)).toBe(500)
  })

  it('returns the visible tick range and clamps it to composition duration', () => {
    expect(visibleTickRange({
      scrollX: 100,
      pixelsPerTick: 2,
      viewportWidth: 200,
      durationTicks: 150,
    })).toEqual({ start: 50, end: 150 })
  })

  it('keeps the cursor anchor fixed when zooming', () => {
    const viewport = {
      scrollX: 100,
      pixelsPerTick: 2,
      viewportWidth: 800,
      durationTicks: 1000,
    }
    const zoomed = zoomAroundAnchor(viewport, 4, 300)
    expect(xToTick(300, zoomed.scrollX, zoomed.pixelsPerTick))
      .toBeCloseTo(xToTick(300, viewport.scrollX, viewport.pixelsPerTick))
  })

  it('limits zoom-out to the full composition, including long and short songs', () => {
    const long = { scrollX: 100, pixelsPerTick: 1, viewportWidth: 800, durationTicks: 100000 }
    const fit = zoomAroundAnchor(long, 0.0001, 400)
    expect(fit.pixelsPerTick).toBeCloseTo(800 / 100000)
    expect(fit.scrollX).toBe(0)
    expect(visibleTickRange(fit)).toEqual({ start: 0, end: 100000 })
    expect(zoomAroundAnchor(fit, fit.pixelsPerTick / 2, 400)).toEqual(fit)
    expect(resizeViewport(resizeViewport(fit, 0), 800).pixelsPerTick).toBe(fit.pixelsPerTick)

    const short = { scrollX: 0, pixelsPerTick: 20, viewportWidth: 800, durationTicks: 40 }
    const shortFit = zoomAroundAnchor(short, 0.01, 400)
    expect(shortFit.pixelsPerTick).toBe(20)
    expect(zoomAroundAnchor(shortFit, 24, 400).pixelsPerTick).toBe(24)

    const empty = { scrollX: 0, pixelsPerTick: 1, viewportWidth: 800, durationTicks: 0 }
    expect(Number.isFinite(zoomAroundAnchor(empty, 0, 400).pixelsPerTick)).toBe(true)
  })

  it('raises the minimum zoom when the viewport widens', () => {
    const viewport = { scrollX: 100, pixelsPerTick: 1, viewportWidth: 400, durationTicks: 1000 }
    const resized = resizeViewport(viewport, 1500)
    expect(resized.pixelsPerTick).toBe(1.5)
    expect(resized.scrollX).toBe(0)
    expect(visibleTickRange(resized)).toEqual({ start: 0, end: 1000 })
  })

  it('preserves scroll where possible and clamps on resize', () => {
    const viewport = {
      scrollX: 500,
      pixelsPerTick: 2,
      viewportWidth: 200,
      durationTicks: 1000,
    }
    expect(resizeViewport(viewport, 400).scrollX).toBe(500)
    expect(resizeViewport(viewport, 1800).scrollX).toBe(200)
    expect(resizeViewport(viewport, 2200).scrollX).toBe(0)
  })

  it('generates meter-aware boundaries and measure numbering', () => {
    const signatures: TimeSignature[] = [
      { tick: 0, numerator: 4, denominator: 4 },
      { tick: 384, numerator: 3, denominator: 4 },
      { tick: 672, numerator: 4, denominator: 4 },
      { tick: 1056, numerator: 2, denominator: 4 },
    ]
    const lines = buildTimelineGrid({
      scrollX: 0,
      pixelsPerTick: 0.5,
      viewportWidth: 800,
      durationTicks: 1248,
    }, signatures)
    expect(lines.filter((line) => line.measureNumber).map((line) => [
      line.tick,
      line.measureNumber,
    ])).toEqual([[0, 1], [384, 2], [672, 3], [1056, 4], [1248, 5]])
  })

  it('maps note onset, width, and pitch ordering without altering source notes', () => {
    const notes: ImportedPart['notes'] = [
      { id: 'low', sourcePartId: 'p', onsetTick: 48, durationTicks: 96, midiPitch: 60 },
      { id: 'high', sourcePartId: 'p', onsetTick: 144, durationTicks: 48, midiPitch: 64 },
    ]
    const scale = pitchScale(notes, 120)
    const low = noteToRect(notes[0], scale, 120, 0, 2, '#00f')
    const high = noteToRect(notes[1], scale, 120, 0, 2, '#00f')
    expect(low.x).toBe(96)
    expect(low.width).toBe(192)
    expect(high.y).toBeLessThan(low.y)
    expect(notes[0].onsetTick).toBe(48)
  })

  it('renders empty channels and keeps notes crossing the viewport edge', () => {
    const part: ImportedPart = {
      id: 'p',
      displayName: 'Part',
      percussion: false,
      notes: [
        { id: 'a', sourcePartId: 'p', onsetTick: 0, durationTicks: 96, midiPitch: 60 },
        { id: 'b', sourcePartId: 'p', onsetTick: 192, durationTicks: 96, midiPitch: 62 },
      ],
    }
    expect(visibleNotes(undefined, { start: 0, end: 300 })).toEqual([])
    expect(visibleNotes(part, { start: 80, end: 250 }).map((note) => note.id))
      .toEqual(['a', 'b'])
  })
})
