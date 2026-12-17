import {
  calculateMeasureBoundaries,
  TICKS_PER_EIGHTH,
  TICKS_PER_QUARTER,
} from '../domain/musicalTiming'
import type { TimeSignature } from '../domain/types'
import type { TimelineViewport } from './viewport'
import { tickToX, visibleTickRange } from './viewport'

export interface GridLine {
  tick: number
  x: number
  kind: 'measure' | 'quarter' | 'eighth' | 'meter'
  measureNumber?: number
}

export function buildTimelineGrid(
  viewport: TimelineViewport,
  signatures: readonly TimeSignature[],
): GridLine[] {
  if (viewport.durationTicks <= 0 || viewport.viewportWidth <= 0) return []
  const range = visibleTickRange(viewport)
  const boundaries = calculateMeasureBoundaries(viewport.durationTicks, signatures)
  const meterTicks = new Set(signatures.slice(1).map((signature) => signature.tick))
  const measureNumbers = new Map(boundaries.map((tick, index) => [tick, index + 1]))
  const lines: GridLine[] = []
  const firstEighth = Math.floor(range.start / TICKS_PER_EIGHTH) * TICKS_PER_EIGHTH
  const showQuarter = TICKS_PER_QUARTER * viewport.pixelsPerTick >= 16
  const showEighth = TICKS_PER_EIGHTH * viewport.pixelsPerTick >= 8
  const boundarySet = new Set(boundaries)

  for (let tick = firstEighth; tick <= range.end; tick += TICKS_PER_EIGHTH) {
    if (tick > viewport.durationTicks) break
    const meterChange = meterTicks.has(tick)
    const measureNumber = measureNumbers.get(tick)
    if (measureNumber !== undefined) {
      lines.push({
        tick,
        x: tickToX(tick, viewport.scrollX, viewport.pixelsPerTick),
        kind: meterChange ? 'meter' : 'measure',
        measureNumber,
      })
    } else if (meterChange) {
      lines.push({
        tick,
        x: tickToX(tick, viewport.scrollX, viewport.pixelsPerTick),
        kind: 'meter',
      })
    } else if (tick % TICKS_PER_QUARTER === 0 && showQuarter) {
      lines.push({
        tick,
        x: tickToX(tick, viewport.scrollX, viewport.pixelsPerTick),
        kind: 'quarter',
      })
    } else if (showEighth) {
      lines.push({
        tick,
        x: tickToX(tick, viewport.scrollX, viewport.pixelsPerTick),
        kind: 'eighth',
      })
    }
  }

  for (const boundary of boundaries) {
    if (boundary < firstEighth || boundary > range.end || boundarySet.has(boundary)) continue
    lines.push({
      tick: boundary,
      x: tickToX(boundary, viewport.scrollX, viewport.pixelsPerTick),
      kind: 'measure',
      measureNumber: measureNumbers.get(boundary),
    })
  }
  return lines
}
