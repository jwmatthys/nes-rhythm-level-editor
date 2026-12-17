import { describe, expect, it } from 'vitest'
import { ProjectPersistenceError } from './projectPersistence'
import { projectErrorMessage, projectFilename } from './projectWorkflow'

describe('project file workflow helpers', () => {
  it('creates safe, portable filename suggestions', () => {
    expect(projectFilename('  Song: <Moon>/A?  ')).toBe('Song MoonA.pwnme')
    expect(projectFilename(' .  ')).toBe('Untitled.pwnme')
    expect(projectFilename('CON')).toBe('CON-project.pwnme')
    expect(projectFilename('New\nSong')).toBe('NewSong.pwnme')
  })

  it('distinguishes unsupported files and uncertain durability without leaking internal errors', () => {
    expect(projectErrorMessage(new ProjectPersistenceError('unsupported_version', 'internal'), 'open'))
      .toContain('version is not supported')
    expect(projectErrorMessage(new ProjectPersistenceError('durability_uncertain', 'internal'), 'save'))
      .toContain('may have been replaced')
    expect(projectErrorMessage(new Error('secret stack trace'), 'save'))
      .not.toContain('secret')
  })
})
