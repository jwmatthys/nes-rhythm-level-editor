import type { ImportedPart, NormalizedNote } from '../domain/types'
import type { TickRange } from './viewport'
import { tickToX } from './viewport'

export interface NoteRect {
  id: string
  x: number
  y: number
  width: number
  height: number
  pitch: number
  onsetTick: number
  durationTicks: number
}

export interface PitchScale {
  minPitch: number
  maxPitch: number
  rowHeight: number
  top: number
  bottom: number
}

export function pitchScale(
  notes: readonly NormalizedNote[],
  trackHeight: number,
  pitchDomain?: readonly [number, number],
): PitchScale {
  const minNote = notes.length ? Math.min(...notes.map((note) => note.midiPitch)) : 60
  const maxNote = notes.length ? Math.max(...notes.map((note) => note.midiPitch)) : 72
  const minPitch = pitchDomain?.[0] ?? Math.max(36, minNote - 1)
  const maxPitch = pitchDomain?.[1] ?? Math.min(83, maxNote + 1)
  const usableHeight = Math.max(1, trackHeight - 20)
  const pitchCount = Math.max(1, maxPitch - minPitch + 1)
  return {
    minPitch,
    maxPitch,
    rowHeight: usableHeight / pitchCount,
    top: 10,
    bottom: trackHeight - 10,
  }
}

export function alignPitchScales(scales: readonly PitchScale[], trackHeight: number): PitchScale[] {
  const rowHeight = Math.min(...scales.map((scale) => scale.rowHeight))
  return scales.map((scale) => {
    const top = (trackHeight - (scale.maxPitch - scale.minPitch + 1) * rowHeight) / 2
    return { ...scale, rowHeight, top, bottom: trackHeight - top }
  })
}

export function noteToRect(
  note: NormalizedNote,
  scale: PitchScale,
  trackHeight: number,
  scrollX: number,
  pixelsPerTick: number,
  color: string,
): NoteRect & { color: string } {
  const x = tickToX(note.onsetTick, scrollX, pixelsPerTick)
  const width = note.durationTicks * pixelsPerTick
  const row = note.midiPitch - scale.minPitch
  const centerY = trackHeight - scale.top - (row + 0.5) * scale.rowHeight
  return {
    id: note.id,
    x,
    y: centerY - Math.max(2, scale.rowHeight * 0.78) / 2,
    width: Math.max(1, width),
    height: Math.max(2, scale.rowHeight * 0.78),
    pitch: note.midiPitch,
    onsetTick: note.onsetTick,
    durationTicks: note.durationTicks,
    color,
  }
}

export function visibleNotes(
  part: ImportedPart | undefined,
  range: TickRange,
): readonly NormalizedNote[] {
  if (!part) return []
  const rangeStart = Math.max(0, range.start)
  const rangeEnd = Math.max(rangeStart, range.end)
  return part.notes.filter((note) =>
    note.onsetTick + note.durationTicks >= rangeStart &&
    note.onsetTick <= rangeEnd,
  )
}
