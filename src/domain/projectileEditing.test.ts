import { describe, expect, it } from 'vitest'
import { createProjectile, deleteProjectiles, moveProjectiles, navigateDownbeat, pasteProjectiles, selectProjectilesInRange, snapProjectileTick, updateProjectile } from './projectileEditing'
import type { ProjectileEvent, TimeSignature } from './types'

const events: readonly ProjectileEvent[] = [
  { id: 'a', arrivalTick: 0, color: 'red', trajectory: 1, speed: 1 },
  { id: 'b', arrivalTick: 96, color: 'blue', trajectory: 2, speed: 2 },
  { id: 'c', arrivalTick: 144, color: 'red', trajectory: 3, speed: 3 },
]

describe('projectile editing', () => {
  it('snaps halfway later and creates without mutating the source', () => {
    expect(snapProjectileTick(24)).toBe(48)
    expect(snapProjectileTick(23.99)).toBe(0)
    const result = createProjectile(events, 'd', 25, 4, 192)
    expect(result.ok && result.projectiles.at(-1)).toEqual({ id: 'd', arrivalTick: 48, color: 'red', trajectory: 4, speed: 1 })
    expect(events).toHaveLength(3)
    expect(createProjectile(events, 'a', 48, 1, 192).ok).toBe(false)
    expect(createProjectile(events, 'd', 96, 1, 192).ok).toBe(false)
    expect(createProjectile(events, 'd', 192, 1, 192).ok).toBe(true)
    expect(createProjectile(events, 'd', 240, 1, 192).ok).toBe(false)
  })

  it('edits properties and deletes only requested IDs', () => {
    const result = updateProjectile(events, 'b', { color: 'red', speed: 4, trajectory: 8 })
    expect(result.ok && result.projectiles[1]).toEqual({ ...events[1], color: 'red', speed: 4, trajectory: 8 })
    expect(events[1].color).toBe('blue')
    expect(deleteProjectiles(events, ['a', 'c'])).toEqual([events[1]])
  })

  it('moves a group atomically and overwrites only destination occupants', () => {
    const result = moveProjectiles(events, ['a', 'b'], 48, 192)
    expect(result.ok && result.projectiles).toEqual([
      { ...events[0], arrivalTick: 48 }, { ...events[1], arrivalTick: 144 },
    ])
    expect(moveProjectiles(events, ['a', 'b'], -48, 192).ok).toBe(false)
    expect(moveProjectiles(events, ['a', 'b'], 144, 192).ok).toBe(false)
  })

  it('selects by arrival tick and navigates changing-meter downbeats without overwriting', () => {
    expect(selectProjectilesInRange(events, 100, 0)).toEqual(['a', 'b'])
    const signatures: TimeSignature[] = [
      { tick: 0, numerator: 4, denominator: 4 },
      { tick: 384, numerator: 3, denominator: 4 },
      { tick: 672, numerator: 4, denominator: 4 },
    ]
    const input: ProjectileEvent[] = [
      { ...events[0], arrivalTick: 432 },
      { ...events[1], arrivalTick: 384 },
      { ...events[2], arrivalTick: 336 },
    ]
    const result = navigateDownbeat(input, ['a'], -1, 1056, signatures)
    expect(result.ok && result.projectiles.find((event) => event.id === 'a')?.arrivalTick).toBe(288)
    const next = navigateDownbeat(input, ['a'], 1, 1056, signatures)
    expect(next.ok && next.projectiles.find((event) => event.id === 'a')?.arrivalTick).toBe(672)
    expect(navigateDownbeat(events, ['a'], -1, 192, signatures).ok).toBe(false)
  })

  it('pastes with new IDs and rejects an out-of-bounds group', () => {
    const data = [{ offset: 0, color: 'red' as const, speed: 1 as const, trajectory: 1 as const },
      { offset: 48, color: 'blue' as const, speed: 2 as const, trajectory: 2 as const }]
    const result = pasteProjectiles(events, data, ['x', 'y'], 96, 192)
    expect(result.ok && result.projectiles.map((event) => event.id)).toEqual(['a', 'x', 'y'])
    expect(pasteProjectiles(events, data, ['x', 'y'], 192, 192).ok).toBe(false)
  })
})
