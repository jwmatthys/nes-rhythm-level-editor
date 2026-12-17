import { describe, expect, it } from 'vitest'
import {
  createInitialEditorSession,
  editorSessionReducer,
  isPartCompatibleWithChannel,
} from './editorSession'
import type { NormalizedScore } from '../domain/types'

const score: NormalizedScore = {
  parts: [
    { id: 'noise', displayName: 'Drums', percussion: true, notes: [
      { id: 'n1', sourcePartId: 'noise', onsetTick: 0, durationTicks: 24, midiPitch: 48 },
    ] },
    { id: 'lead', displayName: 'Lead', percussion: false, notes: [
      { id: 'n2', sourcePartId: 'lead', onsetTick: 0, durationTicks: 96, midiPitch: 60 },
    ] },
    { id: 'low', displayName: 'Low', percussion: false, notes: [
      { id: 'n3', sourcePartId: 'low', onsetTick: 0, durationTicks: 96, midiPitch: 36 },
    ] },
  ],
  timing: {
    bpm: 120,
    ticksPerQuarter: 96,
    durationTicks: 384,
    timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
  },
}

describe('editor session', () => {
  it('initializes automatic assignments, instruments, and playhead', () => {
    const session = createInitialEditorSession(score)
    expect(session.channels.noise.assignedPartId).toBe('noise')
    expect(session.channels.pulse1.assignedPartId).toBe('lead')
    expect(session.channels.pulse2.assignedPartId).toBe('low')
    expect(session.channels.triangle.assignedPartId).toBeNull()
    expect(session.playheadTick).toBe(0)
    expect(session.channels.noise.envelope).toBe('hardwareDecay')
    expect(session.channels.pulse1.volume).toBe(12)
  })

  it('prevents assigning one part to multiple NES channels', () => {
    const session = createInitialEditorSession(score)
    const unchanged = editorSessionReducer(session, {
      type: 'assign-part',
      channel: 'triangle',
      partId: 'lead',
    })
    expect(unchanged.channels.triangle.assignedPartId).toBeNull()
  })

  it('clamps editable values and preserves score ticks when tempo changes', () => {
    const session = createInitialEditorSession(score)
    const next = editorSessionReducer(session, { type: 'set-tempo', tempo: 180 })
    const volume = editorSessionReducer(next, {
      type: 'set-pulse-volume',
      channel: 'pulse1',
      volume: 20,
    })
    expect(volume.tempo).toBe(180)
    expect(volume.score.parts[1].notes[0].onsetTick).toBe(0)
    expect(volume.channels.pulse1.volume).toBe(15)
  })

  it('keeps mute and solo state independent for each track', () => {
    const session = createInitialEditorSession(score)
    const next = editorSessionReducer(session, { type: 'toggle-mute', channel: 'pulse1' })
    const soloed = editorSessionReducer(next, { type: 'toggle-solo', channel: 'noise' })
    expect(soloed.previewTracks.pulse1.muted).toBe(true)
    expect(soloed.previewTracks.noise.solo).toBe(true)
  })

  it('checks noise pitch compatibility', () => {
    expect(isPartCompatibleWithChannel(score.parts[0], 'noise')).toBe(true)
    expect(isPartCompatibleWithChannel(score.parts[1], 'noise')).toBe(false)
    expect(isPartCompatibleWithChannel(score.parts[1], 'pulse1')).toBe(true)
  })
})
