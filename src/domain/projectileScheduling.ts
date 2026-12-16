import { ticksToNtscFrame } from './musicalTiming'
import type { ProjectileEvent, ProjectileTrajectory } from './types'

export interface ProjectileLifetime {
  travelSteps: number
  outboundOvershoot: number
  additionalLifetimeSteps: number
  conservativeEndOffset: number
}

export interface ProjectileSchedule {
  relativeArrivalFrame: bigint
  travelSteps: number
  relativeSpawnFrame: bigint
  absoluteSpawnFrame: bigint
  conservativeEndOffset: number
  activeStartFrame: bigint
  activeEndFrame: bigint
}

export const TRAJECTORY_STARTING_DISTANCES: Readonly<
  Record<ProjectileTrajectory, 125 | 134>
> = {
  1: 134,
  2: 125,
  3: 125,
  4: 134,
  5: 134,
  6: 125,
  7: 125,
  8: 134,
}

export function startingDistance(trajectory: ProjectileTrajectory): 125 | 134 {
  const direction = trajectory - 1
  const runtimeDistance = ((direction + 1) & 2) === 0 ? 134 : 125
  if (TRAJECTORY_STARTING_DISTANCES[trajectory] !== runtimeDistance) {
    throw new Error('Trajectory distance mapping is inconsistent')
  }
  return runtimeDistance
}

export function travelDuration(distance: number, speed: number): number {
  if (!Number.isInteger(distance) || distance < 0) throw new RangeError('Invalid distance')
  if (!Number.isInteger(speed) || speed < 1 || speed > 4) throw new RangeError('Invalid speed')
  return Math.ceil(distance / speed)
}

export function relativeArrivalFrame(arrivalTick: number, bpm: number): bigint {
  return ticksToNtscFrame(arrivalTick, bpm)
}

export function projectileLifetime(
  distance: number,
  speed: number,
): ProjectileLifetime {
  const travelSteps = travelDuration(distance, speed)
  const outboundOvershoot = travelSteps * speed - distance
  const additionalLifetimeSteps = Math.max(
    0,
    Math.ceil((13 - outboundOvershoot) / speed),
  )
  return {
    travelSteps,
    outboundOvershoot,
    additionalLifetimeSteps,
    conservativeEndOffset: travelSteps + additionalLifetimeSteps,
  }
}

export function requiredPreRoll(
  projectiles: readonly ProjectileEvent[],
  bpm: number,
): bigint {
  let required = 0n
  for (const projectile of projectiles) {
    const distance = startingDistance(projectile.trajectory)
    const travel = travelDuration(distance, projectile.speed)
    const arrival = relativeArrivalFrame(projectile.arrivalTick, bpm)
    const relativeSpawn = arrival - BigInt(travel)
    if (-relativeSpawn > required) required = -relativeSpawn
  }
  return required
}

export function spawnFrame(
  arrivalFrame: bigint,
  travelSteps: number,
  preRoll: bigint,
): bigint {
  return preRoll + arrivalFrame - BigInt(travelSteps)
}

export function conservativeProjectileLifetime(
  projectile: ProjectileEvent,
): ProjectileLifetime {
  return projectileLifetime(startingDistance(projectile.trajectory), projectile.speed)
}

export function calculateProjectileSchedule(
  projectile: ProjectileEvent,
  bpm: number,
  preRoll: bigint,
): ProjectileSchedule {
  const distance = startingDistance(projectile.trajectory)
  const lifetime = projectileLifetime(distance, projectile.speed)
  const relativeArrival = relativeArrivalFrame(projectile.arrivalTick, bpm)
  const relativeSpawn = relativeArrival - BigInt(lifetime.travelSteps)
  const absoluteSpawn = spawnFrame(relativeArrival, lifetime.travelSteps, preRoll)
  const activeStart = absoluteSpawn + 1n
  const activeEnd = absoluteSpawn + BigInt(lifetime.conservativeEndOffset)
  return {
    relativeArrivalFrame: relativeArrival,
    travelSteps: lifetime.travelSteps,
    relativeSpawnFrame: relativeSpawn,
    absoluteSpawnFrame: absoluteSpawn,
    conservativeEndOffset: lifetime.conservativeEndOffset,
    activeStartFrame: activeStart,
    activeEndFrame: activeEnd,
  }
}

export interface OccupancyResult {
  maximumOccupancy: number
  peakFrame: bigint | null
  exceedsEight: boolean
  spawnFrameConflicts: readonly bigint[]
}

export function analyzeOccupancy(
  projectiles: readonly ProjectileEvent[],
  bpm: number,
  preRoll: bigint,
): OccupancyResult {
  const schedules = projectiles.map((projectile) =>
    calculateProjectileSchedule(projectile, bpm, preRoll),
  )
  const spawnMap = new Map<string, number>()
  for (const schedule of schedules) {
    const key = schedule.absoluteSpawnFrame.toString()
    spawnMap.set(key, (spawnMap.get(key) ?? 0) + 1)
  }
  const spawnFrameConflicts = [...spawnMap.entries()]
    .filter(([, count]) => count > 1)
    .map(([frame]) => BigInt(frame))

  const activeEndByFrame = new Map<string, number[]>()
  const spawnsByFrame = new Map<string, number[]>()
  let poolCount = 0
  let maximumOccupancy = 0
  let peakFrame: bigint | null = null
  let firstFrame = 0n

  schedules.forEach((schedule, index) => {
    if (schedule.activeStartFrame < firstFrame) firstFrame = schedule.activeStartFrame
    spawnsByFrame.set(
      schedule.activeStartFrame.toString(),
      [...(spawnsByFrame.get(schedule.activeStartFrame.toString()) ?? []), index],
    )
    activeEndByFrame.set(
      schedule.activeEndFrame.toString(),
      [...(activeEndByFrame.get(schedule.activeEndFrame.toString()) ?? []), index],
    )
  })

  let maxFrame = -1n
  for (const schedule of schedules) {
    if (schedule.activeEndFrame > maxFrame) maxFrame = schedule.activeEndFrame
  }
  if (schedules.length === 0) {
    return {
      maximumOccupancy: 0,
      peakFrame: null,
      exceedsEight: false,
      spawnFrameConflicts,
    }
  }

  for (let frame = firstFrame; frame <= maxFrame; frame += 1n) {
    const key = frame.toString()
    const removals = activeEndByFrame.get(key) ?? []
    poolCount -= removals.length
    if (poolCount < 0) poolCount = 0
    const spawns = spawnsByFrame.get(key) ?? []
    poolCount += spawns.length
    if (poolCount > maximumOccupancy) {
      maximumOccupancy = poolCount
      peakFrame = frame
    }
  }
  return {
    maximumOccupancy,
    peakFrame,
    exceedsEight: maximumOccupancy > 8,
    spawnFrameConflicts,
  }
}
