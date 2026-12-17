import { describe, expect, it } from 'vitest'
import { APPLICATION_DESCRIPTION, APPLICATION_NAME } from './application'

describe('application identity', () => {
  it('identifies the desktop application and its purpose', () => {
    expect(APPLICATION_NAME).toBe("Pickle Waterfall's NES Music Level Editor")
    expect(APPLICATION_DESCRIPTION).toContain('NES music')
  })
})
