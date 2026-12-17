import { isTauri } from '@tauri-apps/api/core'
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager'
import type { ClipboardProjectile } from '../domain/projectileEditing'
import type { ProjectileEvent } from '../domain/types'

export function encodeProjectileClipboard(projectiles: readonly ProjectileEvent[]): string | null {
  if (!projectiles.length) return null
  const first = Math.min(...projectiles.map((event) => event.arrivalTick))
  return JSON.stringify({
    format: 'pw-projectile-clipboard',
    version: 1,
    projectiles: projectiles.map((event) => ({
      offset: event.arrivalTick - first, color: event.color,
      trajectory: event.trajectory, speed: event.speed,
    })),
  })
}

export function decodeProjectileClipboard(text: string): ClipboardProjectile[] {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new Error('Clipboard does not contain valid projectile data.')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    !('format' in value) || value.format !== 'pw-projectile-clipboard' ||
    !('version' in value) || value.version !== 1 ||
    !('projectiles' in value) || !Array.isArray(value.projectiles) || !value.projectiles.length) {
    throw new Error('Clipboard format or version is not supported.')
  }
  const offsets = new Set<number>()
  const result: ClipboardProjectile[] = []
  for (const item of value.projectiles) {
    if (!item || typeof item !== 'object' ||
      !Number.isSafeInteger(item.offset) || item.offset < 0 || item.offset % 48 !== 0 ||
      offsets.has(item.offset) ||
      (item.color !== 'red' && item.color !== 'blue') ||
      !Number.isInteger(item.trajectory) || item.trajectory < 1 || item.trajectory > 8 ||
      !Number.isInteger(item.speed) || item.speed < 1 || item.speed > 4) {
      throw new Error('Clipboard contains invalid projectile data.')
    }
    offsets.add(item.offset)
    result.push({ offset: item.offset, color: item.color, trajectory: item.trajectory, speed: item.speed })
  }
  if (!offsets.has(0)) throw new Error('Clipboard has no starting projectile.')
  return result
}

export async function readProjectileClipboard(): Promise<string> {
  return isTauri() ? readText() : navigator.clipboard.readText()
}

export async function writeProjectileClipboard(text: string): Promise<void> {
  return isTauri() ? writeText(text) : navigator.clipboard.writeText(text)
}
