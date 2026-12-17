import { performance } from 'node:perf_hooks'
import { HeadlessApu } from './src/headless-apu.js'
import {
  configureNoise,
  configurePulse,
  configureTriangle,
  NTSC_CPU_HZ,
} from './test/helpers.js'

const sampleRates = [44_100, 48_000]
const repetitions = 7
const cases = [
  {
    name: 'pulse-only',
    setup(apu) {
      configurePulse(apu, 1, 253, 2)
    },
  },
  {
    name: 'four-channels-noise-retriggers',
    setup(apu) {
      configurePulse(apu, 1, 253, 2)
      configurePulse(apu, 2, 381, 1)
      configureTriangle(apu, 126)
      configureNoise(apu, 4, 0x01)
    },
    schedule(apu, durationMs) {
      const endFrame = Math.ceil((durationMs / 1000) * 60.1)
      for (let frame = 2; frame <= endFrame; frame += 2) {
        apu.writeRegisterAtFrame(frame, 0x400f, 0xf8)
      }
    },
  },
]

function percentile(sorted, fraction) {
  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))]
}

for (const sampleRate of sampleRates) {
  for (const durationMs of [100, 200]) {
    for (const measurement of cases) {
      const generationTimes = []
      const initializationHeapDeltas = []
      const generationHeapDeltas = []
      const postGenerationHeapDeltas = []
      const retainedHeapDeltas = []
      const initializationArrayBufferDeltas = []
      const generationArrayBufferDeltas = []
      const arrayBufferDeltas = []
      let sampleCount = 0
      for (let repetition = 0; repetition < repetitions; repetition += 1) {
        if (globalThis.gc) globalThis.gc()
        const beforeMemory = process.memoryUsage()
        const apu = new HeadlessApu({ sampleRate })
        measurement.setup(apu)
        const readyMemory = process.memoryUsage()
        const targetCycle = Math.round(NTSC_CPU_HZ * durationMs / 1000)
        const startedAt = performance.now()
        measurement.schedule?.(apu, durationMs)
        apu.advanceToCycle(targetCycle)
        const samples = apu.drainSamples()
        generationTimes.push(performance.now() - startedAt)
        sampleCount = samples.left.length
        const generatedMemory = process.memoryUsage()
        initializationHeapDeltas.push(readyMemory.heapUsed - beforeMemory.heapUsed)
        generationHeapDeltas.push(generatedMemory.heapUsed - readyMemory.heapUsed)
        postGenerationHeapDeltas.push(generatedMemory.heapUsed - beforeMemory.heapUsed)
        initializationArrayBufferDeltas.push(readyMemory.arrayBuffers - beforeMemory.arrayBuffers)
        generationArrayBufferDeltas.push(generatedMemory.arrayBuffers - readyMemory.arrayBuffers)
        arrayBufferDeltas.push(generatedMemory.arrayBuffers - beforeMemory.arrayBuffers)
        samples.left = null
        samples.right = null
        apu.dispose()
        if (globalThis.gc) globalThis.gc()
        retainedHeapDeltas.push(process.memoryUsage().heapUsed - beforeMemory.heapUsed)
      }

      generationTimes.sort((left, right) => left - right)
      initializationHeapDeltas.sort((left, right) => left - right)
      generationHeapDeltas.sort((left, right) => left - right)
      postGenerationHeapDeltas.sort((left, right) => left - right)
      retainedHeapDeltas.sort((left, right) => left - right)
      initializationArrayBufferDeltas.sort((left, right) => left - right)
      generationArrayBufferDeltas.sort((left, right) => left - right)
      arrayBufferDeltas.sort((left, right) => left - right)
      const medianMs = percentile(generationTimes, 0.5)
      const minMs = generationTimes[0]
      const maxMs = generationTimes[generationTimes.length - 1]
      const audioMs = (sampleCount / sampleRate) * 1000
      console.log(JSON.stringify({
        sampleRate,
        requestedAudioMs: durationMs,
        generatedSamples: sampleCount,
        representedAudioMs: Number(audioMs.toFixed(3)),
        case: measurement.name,
        repetitions,
        generationMs: {
          min: Number(minMs.toFixed(3)),
          median: Number(medianMs.toFixed(3)),
          max: Number(maxMs.toFixed(3)),
        },
        medianGenerationToAudioRatio: Number((medianMs / audioMs).toFixed(5)),
        medianInitializationHeapDeltaBytes: percentile(initializationHeapDeltas, 0.5),
        medianGenerationHeapDeltaBytes: percentile(generationHeapDeltas, 0.5),
        postGenerationHeapDeltaBytes: percentile(postGenerationHeapDeltas, 0.5),
        retainedHeapDeltaBytes: percentile(retainedHeapDeltas, 0.5),
        initializationArrayBufferDeltaBytes: percentile(initializationArrayBufferDeltas, 0.5),
        generationArrayBufferDeltaBytes: percentile(generationArrayBufferDeltas, 0.5),
        arrayBufferDeltaBytes: percentile(arrayBufferDeltas, 0.5),
        capturedFloat32Bytes: sampleCount * 2 * Float32Array.BYTES_PER_ELEMENT,
        forcedGc: Boolean(globalThis.gc),
      }))
    }
  }
}
