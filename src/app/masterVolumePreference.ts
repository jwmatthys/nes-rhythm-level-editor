const STORAGE_KEY = 'nes-music-editor.master-volume'
const WRITE_DELAY_MS = 250

export function isMasterVolume(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100
}

export class MasterVolumePreference {
  #pending: number | null = null
  #timer: ReturnType<typeof setTimeout> | null = null
  #storage: () => Storage
  #onError: (cause: unknown) => void

  constructor(
    storage: () => Storage,
    onError: (cause: unknown) => void,
  ) {
    this.#storage = storage
    this.#onError = onError
  }

  load(): number {
    let raw: string | null
    try {
      raw = this.#storage().getItem(STORAGE_KEY)
    } catch (cause) {
      this.#onError(cause)
      return 100
    }
    if (raw === null) return 100
    try {
      const value: unknown = JSON.parse(raw)
      return isMasterVolume(value) ? value : 100
    } catch (cause) {
      if (cause instanceof SyntaxError) return 100
      throw cause
    }
  }

  set(value: number): void {
    if (!isMasterVolume(value)) throw new RangeError('Invalid master volume')
    this.#pending = value
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#timer = setTimeout(() => this.flush(), WRITE_DELAY_MS)
  }

  flush(): void {
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#timer = null
    if (this.#pending === null) return
    try {
      this.#storage().setItem(STORAGE_KEY, JSON.stringify(this.#pending))
      this.#pending = null
    } catch (cause) {
      this.#onError(cause)
    }
  }
}
