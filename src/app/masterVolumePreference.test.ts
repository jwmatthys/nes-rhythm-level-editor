import { afterEach, describe, expect, it, vi } from 'vitest'
import { MasterVolumePreference } from './masterVolumePreference'

function fixture(initial: string | null = null) {
  let stored = initial
  const storage = {
    getItem: vi.fn(() => stored),
    setItem: vi.fn((_key: string, value: string) => { stored = value }),
  }
  const onError = vi.fn()
  const preference = new MasterVolumePreference(() => storage as unknown as Storage, onError)
  return { preference, storage, onError, read: () => stored }
}

afterEach(() => vi.useRealTimers())

describe('master volume preference', () => {
  it.each([null, 'bad', '"50"', '{}', 'null', '101', '-1', '50.5', '1e999'])(
    'defaults invalid or missing stored value %s', (value) => {
      expect(fixture(value).preference.load()).toBe(100)
    },
  )

  it('coalesces rapid updates, flushes synchronously, and restores after restart', () => {
    vi.useFakeTimers()
    const { preference, storage, read } = fixture()
    preference.set(20)
    preference.set(70)
    preference.set(35)
    expect(storage.setItem).not.toHaveBeenCalled()
    vi.advanceTimersByTime(250)
    expect(storage.setItem).toHaveBeenCalledOnce()
    expect(read()).toBe('35')
    const restarted = new MasterVolumePreference(() => storage as unknown as Storage, vi.fn())
    expect(restarted.load()).toBe(35)
    preference.set(44)
    preference.flush()
    expect(restarted.load()).toBe(44)
  })

  it('reports read and write failures without losing the latest pending value', () => {
    const { preference, storage, onError } = fixture()
    storage.getItem.mockImplementationOnce(() => { throw new Error('read') })
    expect(preference.load()).toBe(100)
    storage.setItem.mockImplementationOnce(() => { throw new Error('write') })
    preference.set(12)
    preference.flush()
    expect(onError).toHaveBeenCalledTimes(2)
    preference.set(35)
    preference.flush()
    expect(preference.load()).toBe(35)
  })
})
