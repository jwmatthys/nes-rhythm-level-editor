import { calculateMeasureBoundaries, isValidTick, TICKS_PER_EIGHTH } from './musicalTiming'
import type { ProjectileColor, ProjectileEvent, ProjectileSpeed, ProjectileTrajectory, TimeSignature } from './types'

export type EditResult =
  | { ok: true; projectiles: readonly ProjectileEvent[] }
  | { ok: false; message: string }

export interface ClipboardProjectile {
  offset: number
  color: ProjectileColor
  trajectory: ProjectileTrajectory
  speed: ProjectileSpeed
}

const failure = (message: string): EditResult => ({ ok: false, message })

export function snapProjectileTick(tick: number): number {
  if (!Number.isFinite(tick)) throw new RangeError('Invalid projectile position')
  return Math.round(tick / TICKS_PER_EIGHTH) * TICKS_PER_EIGHTH
}

function validPosition(tick: number, duration: number): boolean {
  return isValidTick(tick) && tick % TICKS_PER_EIGHTH === 0 && tick <= duration
}

export function createProjectile(
  projectiles: readonly ProjectileEvent[], id: string, tick: number,
  trajectory: ProjectileTrajectory, duration: number,
): EditResult {
  if (!Number.isFinite(tick)) return failure('Invalid projectile position.')
  const arrivalTick = snapProjectileTick(tick)
  if (!id || projectiles.some((event) => event.id === id)) return failure('Invalid projectile ID.')
  if (!validPosition(arrivalTick, duration)) return failure('Position is outside the composition.')
  if (projectiles.some((event) => event.arrivalTick === arrivalTick)) return failure('Position is occupied.')
  if (!Number.isInteger(trajectory) || trajectory < 1 || trajectory > 8) return failure('Invalid trajectory.')
  return { ok: true, projectiles: [...projectiles, { id, arrivalTick, trajectory, color: 'red', speed: 1 }] }
}

export function deleteProjectiles(projectiles: readonly ProjectileEvent[], ids: readonly string[]): readonly ProjectileEvent[] {
  const selected = new Set(ids)
  return projectiles.filter((event) => !selected.has(event.id))
}

export function updateProjectile(
  projectiles: readonly ProjectileEvent[], id: string,
  update: Partial<Pick<ProjectileEvent, 'color' | 'speed' | 'trajectory'>>,
): EditResult {
  if ((update.color !== undefined && update.color !== 'red' && update.color !== 'blue') ||
    (update.speed !== undefined && (!Number.isInteger(update.speed) || update.speed < 1 || update.speed > 4)) ||
    (update.trajectory !== undefined && (!Number.isInteger(update.trajectory) || update.trajectory < 1 || update.trajectory > 8))) {
    return failure('Invalid projectile property.')
  }
  if (!projectiles.some((event) => event.id === id)) return failure('Projectile not found.')
  return { ok: true, projectiles: projectiles.map((event) => event.id === id ? { ...event, ...update } : event) }
}

export function moveProjectiles(
  projectiles: readonly ProjectileEvent[], ids: readonly string[], delta: number,
  duration: number, overwrite = true,
): EditResult {
  const selected = new Set(ids)
  const moving = projectiles.filter((event) => selected.has(event.id))
  if (!moving.length || moving.length !== selected.size || !Number.isSafeInteger(delta) || delta % TICKS_PER_EIGHTH !== 0) {
    return failure('Invalid projectile movement.')
  }
  const moved = moving.map((event) => ({ ...event, arrivalTick: event.arrivalTick + delta }))
  if (moved.some((event) => !validPosition(event.arrivalTick, duration))) return failure('Movement is outside the composition.')
  const destinations = new Set(moved.map((event) => event.arrivalTick))
  if (destinations.size !== moved.length) return failure('Projectile positions must be unique.')
  if (!overwrite && projectiles.some((event) => !selected.has(event.id) && destinations.has(event.arrivalTick))) {
    return failure('Position is occupied.')
  }
  return {
    ok: true,
    projectiles: [...projectiles.filter((event) => !selected.has(event.id) && !destinations.has(event.arrivalTick)), ...moved],
  }
}

export function navigateDownbeat(
  projectiles: readonly ProjectileEvent[], ids: readonly string[], direction: -1 | 1,
  duration: number, signatures: readonly TimeSignature[],
): EditResult {
  const selected = projectiles.filter((event) => ids.includes(event.id))
  if (!selected.length) return failure('No projectile selected.')
  const anchor = Math.min(...selected.map((event) => event.arrivalTick))
  const boundaries = calculateMeasureBoundaries(duration, signatures)
  let target = direction === 1
    ? boundaries.find((tick) => tick > anchor)
    : [...boundaries].reverse().find((tick) => tick < anchor)
  if (target === undefined) return failure('No downbeat in that direction.')
  while (target >= 0 && target <= duration) {
    const result = moveProjectiles(projectiles, ids, target - anchor, duration, false)
    if (result.ok) return result
    if (result.message !== 'Position is occupied.') return result
    target += direction * TICKS_PER_EIGHTH
  }
  return failure('No available position in that direction.')
}

export function selectProjectilesInRange(projectiles: readonly ProjectileEvent[], start: number, end: number): string[] {
  const min = Math.min(start, end)
  const max = Math.max(start, end)
  return projectiles.filter((event) => event.arrivalTick >= min && event.arrivalTick <= max).map((event) => event.id)
}

export function pasteProjectiles(
  projectiles: readonly ProjectileEvent[], items: readonly ClipboardProjectile[],
  ids: readonly string[], anchor: number, duration: number,
): EditResult {
  if (!Number.isFinite(anchor)) return failure('Invalid paste position.')
  if (!items.length || items.length !== ids.length || new Set(ids).size !== ids.length ||
    ids.some((id) => !id || projectiles.some((event) => event.id === id))) return failure('Invalid pasted projectile IDs.')
  const start = snapProjectileTick(anchor)
  const added = items.map((item, index) => ({ ...item, id: ids[index], arrivalTick: start + item.offset }))
  if (added.some((event) => !validPosition(event.arrivalTick, duration))) return failure('Paste is outside the composition.')
  const destinations = new Set(added.map((event) => event.arrivalTick))
  if (destinations.size !== added.length) return failure('Pasted positions must be unique.')
  return {
    ok: true,
    projectiles: [
      ...projectiles.filter((event) => !destinations.has(event.arrivalTick)),
      ...added.map(({ id, arrivalTick, color, speed, trajectory }) => ({ id, arrivalTick, color, speed, trajectory })),
    ],
  }
}
