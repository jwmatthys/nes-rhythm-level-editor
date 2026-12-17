export const NTSC_CPU_HZ = 1_789_772.5

function enableChannel(apu, channelBit) {
  const mask =
    (apu.inspectChannel('pulse1').enabled ? 0x01 : 0) |
    (apu.inspectChannel('pulse2').enabled ? 0x02 : 0) |
    (apu.inspectChannel('triangle').enabled ? 0x04 : 0) |
    (apu.inspectChannel('noise').enabled ? 0x08 : 0)
  apu.writeRegister(0x4015, mask | channelBit)
}

export function configurePulse(apu, channel, timer, dutyMode = 2, volume = 15) {
  const first = channel === 1
  const base = first ? 0x4000 : 0x4004
  const enable = first ? 0x01 : 0x02

  enableChannel(apu, enable)
  apu.writeRegister(base, (dutyMode << 6) | 0x10 | volume)
  apu.writeRegister(base + 1, 0x08)
  apu.writeRegister(base + 2, timer & 0xff)
  apu.writeRegister(base + 3, 0xf8 | ((timer >> 8) & 0x07))
}

export function configureTriangle(apu, timer) {
  enableChannel(apu, 0x04)
  apu.writeRegister(0x4008, 0xff)
  apu.writeRegister(0x400a, timer & 0xff)
  apu.writeRegister(0x400b, 0xf8 | ((timer >> 8) & 0x07))
}

export function configureNoise(apu, period = 0, control = 0x1f) {
  enableChannel(apu, 0x08)
  apu.writeRegister(0x400c, control)
  apu.writeRegister(0x400e, period & 0x0f)
  apu.writeRegister(0x400f, 0xf8)
}

export function estimateFrequency(samples, sampleRate) {
  const crossings = []
  for (let index = 1; index < samples.length; index += 1) {
    if (samples[index - 1] <= 0 && samples[index] > 0) crossings.push(index)
  }
  if (crossings.length < 3) return 0
  return (
    ((crossings.length - 1) * sampleRate) /
    (crossings[crossings.length - 1] - crossings[0])
  )
}

export function rms(samples) {
  if (samples.length === 0) return 0
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return Math.sqrt(sum / samples.length)
}

export function meanAbsoluteDifference(left, right) {
  if (left.length !== right.length) throw new Error('Sample lengths differ')
  let sum = 0
  for (let index = 0; index < left.length; index += 1) {
    sum += Math.abs(left[index] - right[index])
  }
  return sum / left.length
}

export function createSignal(HeadlessApu, sampleRate, setup, durationSeconds = 0.25) {
  const apu = new HeadlessApu({ sampleRate })
  setup(apu)
  apu.advanceToCycle(Math.round(NTSC_CPU_HZ * durationSeconds))
  const signal = apu.drainSamples()
  apu.dispose()
  return signal
}
