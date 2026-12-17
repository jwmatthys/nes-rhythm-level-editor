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

  it('switches between Mute and Solo on the same track without changing other tracks', () => {
    const initial = createInitialEditorSession(score)
    const otherSolo = editorSessionReducer(initial, { type: 'toggle-solo', channel: 'noise' })
    const muted = editorSessionReducer(otherSolo, { type: 'toggle-mute', channel: 'pulse1' })
    const soloed = editorSessionReducer(muted, { type: 'toggle-solo', channel: 'pulse1' })
    expect(soloed.previewTracks.pulse1).toMatchObject({ muted: false, solo: true })
    expect(soloed.previewTracks.noise.solo).toBe(true)
    const mutedAgain = editorSessionReducer(soloed, { type: 'toggle-mute', channel: 'pulse1' })
    expect(mutedAgain.previewTracks.pulse1).toMatchObject({ muted: true, solo: false })
    const unmuted = editorSessionReducer(mutedAgain, { type: 'toggle-mute', channel: 'pulse1' })
    expect(unmuted.previewTracks.pulse1).toMatchObject({ muted: false, solo: false })
    const soloOn = editorSessionReducer(unmuted, { type: 'toggle-solo', channel: 'pulse1' })
    const unsoloed = editorSessionReducer(soloOn, { type: 'toggle-solo', channel: 'pulse1' })
    expect(unsoloed.previewTracks.pulse1).toMatchObject({ muted: false, solo: false })
  })

  it('checks noise pitch compatibility', () => {
    expect(isPartCompatibleWithChannel(score.parts[0], 'noise')).toBe(true)
    expect(isPartCompatibleWithChannel(score.parts[1], 'noise')).toBe(false)
    expect(isPartCompatibleWithChannel(score.parts[1], 'pulse1')).toBe(true)
  })

  it('undoes and redoes a complete projectile replacement and clears the redo branch', () => {
    const initial = createInitialEditorSession(score)
    const one = [{ id: 'one', arrivalTick: 0, color: 'red' as const, trajectory: 1 as const, speed: 1 as const }]
    const two = [{ id: 'two', arrivalTick: 0, color: 'blue' as const, trajectory: 2 as const, speed: 2 as const }]
    const first = editorSessionReducer(initial, { type: 'set-projectiles', projectiles: one })
    const second = editorSessionReducer(first, { type: 'set-projectiles', projectiles: two })
    const undone = editorSessionReducer(second, { type: 'undo' })
    expect(undone.projectiles).toEqual(one)
    expect(editorSessionReducer(undone, { type: 'redo' }).projectiles).toEqual(two)
    const changed = editorSessionReducer(undone, { type: 'set-tempo', tempo: 180 })
    expect(editorSessionReducer(changed, { type: 'redo' }).tempo).toBe(180)
    expect(editorSessionReducer(changed, { type: 'undo' }).tempo).toBe(120)
  })
})
