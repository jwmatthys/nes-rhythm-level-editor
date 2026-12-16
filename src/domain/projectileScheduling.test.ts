import { describe, expect, it } from 'vitest'
import {
  analyzeOccupancy,
  requiredPreRoll,
  startingDistance,
  travelDuration,
  projectileLifetime,
  calculateProjectileSchedule,
} from './projectileScheduling'
import type { ProjectileEvent } from './types'

const projectile = (
  id: string,
  arrivalTick: number,
  trajectory: ProjectileEvent['trajectory'] = 1,
  speed: ProjectileEvent['speed'] = 1,
): ProjectileEvent => ({
  id,
  arrivalTick,
  color: 'red',
  trajectory,
  speed,
})

describe('projectile scheduling', () => {
  it('maps all eight trajectories to documented starting distances', () => {
    expect([1, 4, 5, 8].map((trajectory) =>
      startingDistance(trajectory as ProjectileEvent['trajectory']),
    )).toEqual([134, 134, 134, 134])
    expect([2, 3, 6, 7].map((trajectory) =>
      startingDistance(trajectory as ProjectileEvent['trajectory']),
    )).toEqual([125, 125, 125, 125])
  })

  it('calculates exact travel durations for both distances and all speeds', () => {
    expect(travelDuration(134, 1)).toBe(134)
    expect(travelDuration(134, 2)).toBe(67)
    expect(travelDuration(134, 3)).toBe(45)
    expect(travelDuration(134, 4)).toBe(34)
    expect(travelDuration(125, 1)).toBe(125)
    expect(travelDuration(125, 2)).toBe(63)
    expect(travelDuration(125, 3)).toBe(42)
    expect(travelDuration(125, 4)).toBe(32)
  })

  it('calculates conservative outbound lifetime', () => {
    expect(projectileLifetime(134, 3)).toEqual({
      travelSteps: 45,
      outboundOvershoot: 1,
      additionalLifetimeSteps: 4,
      conservativeEndOffset: 49,
    })
  })

  it('uses the common nonnegative pre-roll formula', () => {
    const projectiles = [
      projectile('p1', 0, 1, 1),
      projectile('p2', 384, 5, 3),
    ]
    expect(requiredPreRoll(projectiles, 120)).toBe(134n)
  })

  it('uses zero pre-roll for an empty projectile list', () => {
    expect(requiredPreRoll([], 120)).toBe(0n)
  })

  it('spawns after movement and schedules center crossing backward', () => {
    const schedule = calculateProjectileSchedule(
      projectile('p1', 384, 1, 3),
      120,
      134n,
    )
    expect(schedule.relativeArrivalFrame).toBe(120n)
    expect(schedule.relativeSpawnFrame).toBe(75n)
    expect(schedule.absoluteSpawnFrame).toBe(209n)
  })

  it('accepts exactly eight simultaneously active projectiles', () => {
    const projectiles = [
      projectile('p1', 0),
      projectile('p2', 48),
      projectile('p3', 96),
      projectile('p4', 144),
      projectile('p5', 192),
      projectile('p6', 240),
      projectile('p7', 288),
      projectile('p8', 336),
    ]
    const preRoll = requiredPreRoll(projectiles, 120)
    expect(analyzeOccupancy(projectiles, 120, preRoll).exceedsEight).toBe(false)
  })

  it('detects nine simultaneously active projectiles', () => {
    const projectiles = Array.from({ length: 9 }, (_, index) =>
      projectile(`p${index + 1}`, index * 48),
    )
    const preRoll = requiredPreRoll(projectiles, 120)
    expect(analyzeOccupancy(projectiles, 120, preRoll).exceedsEight).toBe(true)
  })
})
