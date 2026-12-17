import assert from 'node:assert/strict'
import test from 'node:test'
import { HeadlessApu, ntscFrameToCpuCycle } from '../src/headless-apu.js'
import {
  configureNoise,
  configurePulse,
  configureTriangle,
  createSignal,
  estimateFrequency,
  meanAbsoluteDifference,
  NTSC_CPU_HZ,
  rms,
} from './helpers.js'

const SAMPLE_RATES = [44_100, 48_000]
const PULSE_TIMER = Math.floor(NTSC_CPU_HZ / (16 * 440) - 1)
const TRIANGLE_TIMER = Math.floor(NTSC_CPU_HZ / (32 * 440) - 1)
const EXPECTED_NOISE_PERIODS = [
  4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068,
]

test('constructs and generates samples without a ROM or CPU instructions', () => {
  const apu = new HeadlessApu()
  try {
    assert.equal(apu.hasRom, false)
    configurePulse(apu, 1, PULSE_TIMER)
    apu.advanceToCycle(Math.round(NTSC_CPU_HZ / 10))
    const { left, right } = apu.drainSamples()
    assert.ok(left.length > 4_000)
    assert.equal(right.length, left.length)
    assert.ok(rms(left) > 0)
    assert.ok(rms(right) > 0)
    assert.equal(apu.hasRom, false)
  } finally {
    apu.dispose()
  }
})

test('noise disable leaves its last output active until the next noise timer step', () => {
  const apu = new HeadlessApu()
  try {
    configureNoise(apu, 15, 0x1f)
    apu.advanceToCycle(100)
    apu.drainSamples()
    const active = apu.inspectChannel('noise')
    assert.equal(active.sampleValue, 15)

    apu.writeRegister(0x4015, 0)
    const disabled = apu.inspectChannel('noise')
    assert.equal(disabled.enabled, false)
    assert.equal(disabled.lengthCounter, 0)
    assert.equal(disabled.sampleValue, active.sampleValue)

    apu.advanceToCycle(1_100)
    const delayed = apu.inspectChannel('noise')
    const tail = apu.drainSamples()
    assert.equal(delayed.sampleValue, 15)
    assert.ok(rms(tail.left) > 0.1)

    apu.advanceToCycle(5_100)
    assert.equal(apu.inspectChannel('noise').sampleValue, 0)
  } finally {
    apu.dispose()
  }
})

test('all four individual channels generate samples at both output sample rates', () => {
  const setups = [
    (apu) => configurePulse(apu, 1, PULSE_TIMER),
    (apu) => configurePulse(apu, 2, PULSE_TIMER),
    (apu) => configureTriangle(apu, TRIANGLE_TIMER),
    (apu) => configureNoise(apu, 4, 0x1f),
  ]

  for (const sampleRate of SAMPLE_RATES) {
    for (const setup of setups) {
      const { left, right } = createSignal(HeadlessApu, sampleRate, setup, 0.1)
      assert.equal(left.length, Math.round(sampleRate * 0.1))
      assert.equal(right.length, left.length)
      assert.ok(rms(left) > 0)
      assert.ok(rms(right) > 0)
    }
  }
})

test('pulse output has the expected frequency at both supported sample rates', () => {
  const expected = NTSC_CPU_HZ / (16 * (PULSE_TIMER + 1))
  for (const sampleRate of SAMPLE_RATES) {
    const { left } = createSignal(
      HeadlessApu,
      sampleRate,
      (apu) => configurePulse(apu, 1, PULSE_TIMER),
    )
    const measured = estimateFrequency(left.subarray(sampleRate / 5), sampleRate)
    assert.ok(Math.abs(measured - expected) < 8, `${sampleRate} Hz: ${measured} Hz vs ${expected} Hz`)
  }
})

test('pulse register duty selects the four expected waveform ratios', () => {
  const expectedOnSteps = [1, 2, 4, 6]
  for (let dutyMode = 0; dutyMode < 4; dutyMode += 1) {
    const apu = new HeadlessApu()
    try {
      configurePulse(apu, 1, PULSE_TIMER, dutyMode)
      assert.equal(apu.inspectChannel('pulse1').dutyMode, dutyMode)
      apu.advanceToCycle(Math.round(NTSC_CPU_HZ * 0.25))
      const { left } = apu.drainSamples()
      const steps = apu.pulseDutySteps('pulse1')
      assert.equal(steps.reduce((sum, step) => sum + step, 0), expectedOnSteps[dutyMode])
      assert.ok(rms(left) > 0)
      const steady = left.subarray(Math.floor(left.length * 0.6))
      const sorted = [...steady].sort((a, b) => a - b)
      const threshold = (sorted[Math.floor(sorted.length * 0.1)] +
        sorted[Math.floor(sorted.length * 0.9)]) / 2
      const measuredOnFraction = steady.filter((sample) => sample > threshold).length / steady.length
      const expectedOnFraction = expectedOnSteps[dutyMode] / 8
      assert.ok(
        Math.abs(measuredOnFraction - expectedOnFraction) < 0.08,
        `duty ${dutyMode}: ${measuredOnFraction} vs ${expectedOnFraction}`,
      )
    } finally {
      apu.dispose()
    }
  }
})

test('pulse 2 is independently enabled and produces the expected frequency', () => {
  const apu = new HeadlessApu()
  try {
    configurePulse(apu, 2, PULSE_TIMER, 1)
    apu.advanceToCycle(Math.round(NTSC_CPU_HZ * 0.25))
    const { left } = apu.drainSamples()
    const measured = estimateFrequency(left.subarray(9_600), apu.sampleRate)
    const expected = NTSC_CPU_HZ / (16 * (PULSE_TIMER + 1))
    assert.ok(Math.abs(measured - expected) < 8, `${measured} Hz vs ${expected} Hz`)
    assert.equal(apu.inspectChannel('pulse2').enabled, true)
    assert.equal(apu.inspectChannel('pulse1').enabled, false)
    apu.writeRegister(0x4015, 0)
    assert.equal(apu.inspectChannel('pulse2').lengthCounter, 0)
    assert.equal(apu.inspectChannel('pulse2').sampleValue, 0)
  } finally {
    apu.dispose()
  }
})

test('NTSC frame boundaries map to deterministic absolute CPU cycles', () => {
  assert.equal(ntscFrameToCpuCycle(0), 0n)
  assert.equal(ntscFrameToCpuCycle(1), 29_780n)
  assert.equal(ntscFrameToCpuCycle(2), 59_561n)
  assert.equal(ntscFrameToCpuCycle(15), 446_707n)
  assert.equal(ntscFrameToCpuCycle(30), 893_415n)
  assert.equal(ntscFrameToCpuCycle(45), 1_340_122n)
  assert.equal(ntscFrameToCpuCycle(60), 1_786_830n)
})

test('triangle produces the expected frequency and stops advancing when disabled', () => {
  const expected = NTSC_CPU_HZ / (32 * (TRIANGLE_TIMER + 1))
  for (const sampleRate of SAMPLE_RATES) {
    const apu = new HeadlessApu({ sampleRate })
    try {
      configureTriangle(apu, TRIANGLE_TIMER)
      apu.advanceToCycle(Math.round(NTSC_CPU_HZ * 0.25))
      const { left } = apu.drainSamples()
      const measured = estimateFrequency(left.subarray(Math.floor(sampleRate * 0.2)), sampleRate)
      assert.ok(Math.abs(measured - expected) < 8, `${sampleRate} Hz output: ${measured} Hz vs ${expected} Hz`)
    } finally {
      apu.dispose()
    }
  }

  const apu = new HeadlessApu()
  try {
    configureTriangle(apu, TRIANGLE_TIMER)
    apu.advanceToCycle(Math.round(NTSC_CPU_HZ * 0.25))
    apu.drainSamples()
    const before = apu.inspectChannel('triangle')
    assert.ok(before.sampleCondition)
    apu.writeRegister(0x4015, 0)
    const disabled = apu.inspectChannel('triangle')
    apu.advanceToCycle(apu.cycle + 20_000)
    const after = apu.inspectChannel('triangle')
    const tail = apu.drainSamples()
    assert.equal(disabled.lengthCounter, 0)
    assert.equal(disabled.sampleCondition, false)
    assert.equal(after.triangleCounter, disabled.triangleCounter)
    assert.equal(after.sampleValue, disabled.sampleValue)
    assert.equal(after.mixedValue, disabled.mixedValue)
    assert.ok(rms(tail.left) > 0)
  } finally {
    apu.dispose()
  }
})

test('triangle retrigger restores its counters without resetting waveform phase', () => {
  const apu = new HeadlessApu()
  try {
    configureTriangle(apu, TRIANGLE_TIMER)
    apu.advanceToCycle(80_000)
    const phaseBeforeDisable = apu.inspectChannel('triangle').triangleCounter
    apu.writeRegister(0x4015, 0)
    apu.writeRegister(0x4015, 0x04)
    apu.writeRegister(0x400b, 0xf8 | ((TRIANGLE_TIMER >> 8) & 0x07))
    const restarted = apu.inspectChannel('triangle')
    assert.equal(restarted.triangleCounter, phaseBeforeDisable)
    assert.ok(restarted.lengthCounter > 0)
  } finally {
    apu.dispose()
  }
})

test('all 16 noise period register values select the NTSC periods', () => {
  const apu = new HeadlessApu()
  try {
    configureNoise(apu)
    for (let index = 0; index < EXPECTED_NOISE_PERIODS.length; index += 1) {
      apu.writeRegister(0x400e, index)
      assert.equal(
        apu.inspectChannel('noise').timer,
        EXPECTED_NOISE_PERIODS[index],
        `period index ${index}`,
      )
    }
  } finally {
    apu.dispose()
  }
})

test('noise constant-volume mode holds its configured volume', () => {
  const apu = new HeadlessApu()
  try {
    configureNoise(apu, 0, 0x1f)
    apu.advanceToCycle(30_000)
    const first = apu.inspectChannel('noise')
    apu.advanceToCycle(60_000)
    const later = apu.inspectChannel('noise')
    assert.equal(first.constantVolume, true)
    assert.equal(later.constantVolume, true)
    assert.equal(first.envelopeVolume, later.envelopeVolume)
    assert.equal(first.envelopeRate, 15)
  } finally {
    apu.dispose()
  }
})

test('noise hardware envelope follows APU quarter-frame clocks and retriggers at $400F', () => {
  const apu = new HeadlessApu()
  try {
    configureNoise(apu, 0, 0x01)
    apu.advanceToCycle(7_456)
    assert.equal(apu.inspectChannel('noise').envelopeVolume, 0)
    apu.advanceToCycle(7_457)
    assert.equal(apu.inspectChannel('noise').envelopeVolume, 15)
    apu.advanceToCycle(22_371)
    assert.equal(apu.inspectChannel('noise').envelopeVolume, 14)

    apu.writeRegister(0x400f, 0xf8)
    assert.equal(apu.inspectChannel('noise').envelopeReset, true)
    apu.advanceToCycle(29_829)
    assert.equal(apu.inspectChannel('noise').envelopeVolume, 15)
    assert.equal(apu.inspectChannel('noise').envelopeReset, false)

    apu.advanceToCycle(30_000)
    apu.writeRegister(0x400f, 0xf8)
    assert.equal(apu.inspectChannel('noise').envelopeReset, true)
    apu.advanceToCycle(37_287)
    assert.equal(apu.inspectChannel('noise').envelopeVolume, 15)
  } finally {
    apu.dispose()
  }
})

test('hardware-decay samples attenuate through the APU envelope, not an adapter ramp', () => {
  const apu = new HeadlessApu()
  try {
    configureNoise(apu, 0, 0x01)
    apu.advanceToCycle(Math.round(NTSC_CPU_HZ * 0.15))
    const { left } = apu.drainSamples()
    const early = left.subarray(800, 2_400)
    const late = left.subarray(4_800, 6_400)
    assert.ok(rms(early) > 0)
    assert.ok(rms(late) < rms(early) * 0.8, `${rms(early)} -> ${rms(late)}`)
    assert.equal(apu.inspectChannel('noise').envelopeVolume, 0)
  } finally {
    apu.dispose()
  }
})

test('noise length loading depends on channel-enable ordering', () => {
  const apu = new HeadlessApu()
  try {
    apu.writeRegister(0x400f, 0xf8)
    assert.equal(apu.inspectChannel('noise').lengthCounter, 0)
    apu.writeRegister(0x4015, 0x08)
    apu.writeRegister(0x400f, 0xf8)
    assert.ok(apu.inspectChannel('noise').lengthCounter > 0)
    apu.writeRegister(0x4015, 0)
    assert.equal(apu.inspectChannel('noise').lengthCounter, 0)
  } finally {
    apu.dispose()
  }
})

test('frame-boundary register changes are deterministic across a musical event sequence', () => {
  function runSequence() {
    const apu = new HeadlessApu()
    try {
      apu.writeRegisterAtFrame(0, 0x4015, 0x01)
      apu.writeRegisterAtFrame(0, 0x4000, 0x3f)
      apu.writeRegisterAtFrame(0, 0x4001, 0x08)
      apu.writeRegisterAtFrame(0, 0x4002, PULSE_TIMER & 0xff)
      apu.writeRegisterAtFrame(0, 0x4003, 0xf8 | ((PULSE_TIMER >> 8) & 7))
      apu.writeRegisterAtFrame(15, 0x4015, 0x05)
      apu.writeRegisterAtFrame(15, 0x4008, 0xff)
      apu.writeRegisterAtFrame(15, 0x400a, TRIANGLE_TIMER & 0xff)
      apu.writeRegisterAtFrame(15, 0x400b, 0xf8 | ((TRIANGLE_TIMER >> 8) & 7))
      apu.writeRegisterAtFrame(30, 0x4003, 0xf8 | ((PULSE_TIMER >> 8) & 7))
      apu.writeRegisterAtFrame(45, 0x4015, 0x04)
      apu.advanceToFrame(60)
      return {
        trace: [...apu.eventTrace],
        samples: apu.drainSamples(),
      }
    } finally {
      apu.dispose()
    }
  }

  const first = runSequence()
  const second = runSequence()
  assert.deepEqual(first.trace, second.trace)
  assert.deepEqual(first.samples.left, second.samples.left)
  assert.deepEqual(first.samples.right, second.samples.right)
  assert.deepEqual([...new Set(first.trace.map((event) => event.frame))], [0, 15, 30, 45])
  assert.equal(first.trace.find((event) => event.frame === 15).cycle, Number(ntscFrameToCpuCycle(15)))
  assert.equal(first.trace.find((event) => event.frame === 30).cycle, Number(ntscFrameToCpuCycle(30)))
  assert.ok(first.samples.left.length > 20_000)
})

test('nonlinear mixer output differs from the sum of isolated channel outputs', () => {
  const pulse1 = (apu) => configurePulse(apu, 1, PULSE_TIMER, 2)
  const pulse2 = (apu) => configurePulse(apu, 2, PULSE_TIMER, 2)
  const triangle = (apu) => configureTriangle(apu, TRIANGLE_TIMER)
  const noise = (apu) => configureNoise(apu, 4, 0x1f)
  const combinations = [
    [pulse1, pulse2],
    [pulse1, triangle],
    [triangle, noise],
    [pulse1, pulse2, triangle, noise],
  ]

  for (const combination of combinations) {
    const soloSignals = combination.map(
      (setup) => createSignal(HeadlessApu, 48_000, setup, 0.1).left,
    )
    const mixed = createSignal(
      HeadlessApu,
      48_000,
      (apu) => combination.forEach((setup) => setup(apu)),
      0.1,
    ).left
    const linearSum = Float32Array.from(mixed, (_, index) =>
      soloSignals.reduce((sum, signal) => sum + signal[index], 0),
    )
    assert.ok(meanAbsoluteDifference(mixed, linearSum) > 0.001)
    assert.ok(rms(mixed) > 0)
  }
})

test('reset and reinitialization produce the same samples and clear channel state', () => {
  const apu = new HeadlessApu({ sampleRate: 44_100 })
  try {
    configurePulse(apu, 1, PULSE_TIMER)
    apu.advanceToCycle(120_000)
    const first = apu.drainSamples().left
    for (let iteration = 0; iteration < 3; iteration += 1) {
      apu.reset()
      assert.equal(apu.cycle, 0)
      assert.equal(apu.inspectChannel('pulse1').enabled, false)
      configurePulse(apu, 1, PULSE_TIMER)
      apu.advanceToCycle(120_000)
      const afterReset = apu.drainSamples().left
      assert.deepEqual(afterReset, first)
    }
  } finally {
    apu.dispose()
  }
})

test('disposal stops callbacks and rejects further use', () => {
  const apu = new HeadlessApu()
  configurePulse(apu, 1, PULSE_TIMER)
  apu.advanceToCycle(10_000)
  apu.dispose()
  assert.throws(() => apu.advanceToCycle(20_000), /disposed/)
  assert.throws(() => apu.writeRegister(0x4015, 0), /disposed/)
})
