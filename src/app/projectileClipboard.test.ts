import { describe, expect, it } from 'vitest'
import { decodeProjectileClipboard, encodeProjectileClipboard } from './projectileClipboard'
import type { ProjectileEvent } from '../domain/types'

const events: ProjectileEvent[] = [
  { id: 'a', arrivalTick: 192, color: 'red', trajectory: 1, speed: 1 },
  { id: 'b', arrivalTick: 288, color: 'blue', trajectory: 8, speed: 4 },
]

describe('projectile clipboard', () => {
  it('encodes versioned relative positions without IDs', () => {
    const text = encodeProjectileClipboard(events)!
    expect(decodeProjectileClipboard(text)).toEqual([
      { offset: 0, color: 'red', trajectory: 1, speed: 1 },
      { offset: 96, color: 'blue', trajectory: 8, speed: 4 },
    ])
    expect(text).not.toContain('"id"')
    expect(encodeProjectileClipboard([])).toBeNull()
  })

  it('rejects malformed, unsupported and invalid data', () => {
    expect(() => decodeProjectileClipboard('{')).toThrow()
    expect(() => decodeProjectileClipboard('{"format":"pw-projectile-clipboard","version":2,"projectiles":[]}')).toThrow()
    expect(() => decodeProjectileClipboard('{"format":"pw-projectile-clipboard","version":1,"projectiles":[{"offset":0,"color":"red","trajectory":9,"speed":1}]}')).toThrow()
  })
})
