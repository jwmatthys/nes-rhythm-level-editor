export const TICKS_PER_QUARTER = 96
export const TICKS_PER_EIGHTH = 48
export const SUPPORTED_TEMPOS = [30, 60, 90, 120, 150, 180, 210, 240] as const
export const MAX_NES_FRAME = 0xffff_ffffn

export interface TimeSignatureInput {
  tick: number
  numerator: number
  denominator: number
}

export function isValidTick(tick: number): boolean {
  return Number.isSafeInteger(tick) && tick >= 0
}

export function isValidTempo(bpm: number): boolean {
  return Number.isSafeInteger(bpm) &&
    SUPPORTED_TEMPOS.some((supported) => supported === bpm)
}

export function roundTempo(bpm: number | null | undefined): number {
  if (!Number.isFinite(bpm) || bpm === null || bpm === undefined) return 120
  if (!Number.isInteger(bpm)) return 120
  if (bpm <= 30) return 30
  if (bpm >= 240) return 240
  return Math.floor((bpm + 15) / 30) * 30
}

export function snapToEighth(tick: number): number {
  if (!isValidTick(tick)) throw new RangeError('Tick must be a nonnegative safe integer')
  return Math.floor((tick + TICKS_PER_EIGHTH / 2) / TICKS_PER_EIGHTH) * TICKS_PER_EIGHTH
}

export function ticksToNtscFrame(tick: number, bpm: number): bigint {
  if (!isValidTick(tick)) throw new RangeError('Tick must be a nonnegative safe integer')
  if (!isValidTempo(bpm)) throw new RangeError(`Unsupported tempo: ${bpm}`)
  const numerator = BigInt(tick) * 24609375n
  const denominator = 655171n * BigInt(bpm)
  return (2n * numerator + denominator) / (2n * denominator)
}

export function ticksToNtscFrameChecked(
  tick: number,
  bpm: number,
): { frame: bigint | null; overflow: boolean } {
  try {
    const frame = ticksToNtscFrame(tick, bpm)
    return frame <= MAX_NES_FRAME
      ? { frame, overflow: false }
      : { frame: null, overflow: true }
  } catch {
    return { frame: null, overflow: true }
  }
}

export function measureLengthTicks(signature: TimeSignatureInput): number {
  return signature.numerator * TICKS_PER_QUARTER
}

export function calculateMeasureBoundaries(
  durationTicks: number,
  timeSignatures: readonly TimeSignatureInput[],
): number[] {
  if (!isValidTick(durationTicks)) throw new RangeError('Invalid duration')
  if (timeSignatures.length === 0) return [0]

  const ordered = [...timeSignatures].sort((a, b) => a.tick - b.tick)
  const boundaries = [0]
  let signatureIndex = 0
  let tick = 0
  let current = ordered[0]

  while (tick < durationTicks) {
    if (tick === ordered[signatureIndex]?.tick && ordered[signatureIndex].tick >= 0) {
      current = ordered[signatureIndex]
      signatureIndex += 1
    }
    if (current.denominator !== 4 || current.numerator <= 0) break
    tick += measureLengthTicks(current)
    if (tick <= durationTicks) boundaries.push(tick)
  }
  return boundaries
}

export function tickToMeasureBeat(
  tick: number,
  timeSignatures: readonly TimeSignatureInput[],
): { measure: number; beat: number } {
  if (!isValidTick(tick)) throw new RangeError('Invalid tick')
  const ordered = [...timeSignatures].sort((a, b) => a.tick - b.tick)
  if (ordered.length === 0) return { measure: 1, beat: 1 }

  let measureStart = 0
  let measure = 1
  let current = ordered[0]
  for (const signature of ordered.slice(1)) {
    if (signature.tick > tick) break
    if (signature.tick === 0) continue
    const signatureBoundary = signature.tick
    while (measureStart < signatureBoundary) {
      const next = measureStart + current.numerator * TICKS_PER_QUARTER
      if (next > signatureBoundary) break
      measureStart = next
      measure += 1
    }
    current = signature
  }

  while (measureStart + current.numerator * TICKS_PER_QUARTER <= tick) {
    measureStart += current.numerator * TICKS_PER_QUARTER
    measure += 1
  }
  const beat = 1 + Math.floor((tick - measureStart) / TICKS_PER_QUARTER)
  return { measure, beat }
}
