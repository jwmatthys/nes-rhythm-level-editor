# JSNES APU Feasibility Prototype

This isolated Node.js experiment exercises JSNES 3.1.0's APU without loading
a ROM or executing NES instructions. It is not imported by the editor.

## Reproduce

From this directory:

```sh
npm ci
npm test
npm run benchmark
```

For less noisy heap observations, run:

```sh
node --expose-gc benchmark.js
```

## Adapter and private API

`src/headless-apu.js` constructs the public `NES` class with sound enabled,
then drives the internal `nes.papu` and `nes.cpu.cycles` fields. It calls
`papu.writeReg`, `papu.catchUp`, and `papu.flushAudioOutput`. No call to
`loadROM`, `NES.frame`, CPU instruction execution, or CPU memory-bus writes
is made. PAPU's frame IRQ path also uses `cpu.setIrqSource`.

JSNES's package declarations do not expose these internal fields or the PAPU
class. The adapter checks the required runtime members and fails explicitly
if the private API changes. `NES.reset()` rebuilds the CPU, PPU, and PAPU.
The core `NES` class has no dispose method; the prototype disables its sample
callback, drops the instance reference, and releases captured buffers.

## Timing assumptions

JSNES fixes NTSC APU CPU timing at 1,789,772.5 Hz and generates output at the
requested sample rate. The adapter maps an already-quantized integer NTSC
frame to a CPU cycle using the NTSC rational rate from the editor's existing
frame conversion contract, rounding each absolute frame boundary independently
with ties later. This is a prototype bridge between frames and cycles, not a
musical tick converter or a second tempo clock. Its precise correspondence to
hardware video/APU phase remains an integration question.

The frame-sequencer test uses JSNES's 4-step quarter-frame events at CPU cycles
7,457, 14,913, and 22,371. Event-sequence tests pass explicit frame numbers;
they do not implement a musical event compiler.

The 120 BPM event fixture uses 48-tick positions that independently project
to frames 0, 15, 30, 45, and 60 under the editor's existing tick-to-frame
formula. The prototype only receives those projected frames; it does not
reimplement musical tick conversion.

## Noise-envelope observation

In `$400C` hardware-decay mode, the low nibble is used as the envelope divider
period. `$400F` marks the envelope for restart; the envelope becomes 15 on the
next quarter-frame clock. A divider setting `n` reloads at `n + 1` quarter
frames, so the editor's 1–15 setting controls **decay speed**, not starting
amplitude, when used in hardware-decay mode. Constant-volume mode instead uses
the low nibble as its fixed level. The prototype does not change that editor
specification.

`$400F` only loads the noise length counter while the channel is enabled.
Disable/enable and repeated-trigger ordering therefore matter and are tested.

## Triangle observation

The tests confirm that `$4015` disable clears the triangle length counter,
stops its sequencer, and leaves its DAC/sample value and PAPU interpolated
triangle value held. Because the mixer continues to consume the held value,
ordinary channel disable is not an immediate hard mute. JSNES's DC-removal
filter can attenuate the resulting constant component over time, but this
prototype does not treat that as a hardware channel gate or force silence in
the mixer. Re-enabling and reloading the length counter resumes from the
existing triangle phase; it does not reset waveform phase.

These are JSNES implementation observations. This experiment does not establish
perceptual audibility or physical NES behavior.

The prototype also exposes a JSNES noise-gating limitation: after `$4015`
disables noise, its internal output sample can remain nonzero until the next
noise timer step. At the longest noise period this produced measurable samples
after disable in the cycle-driven test. No mixer or emulator workaround is
applied here; verify against independent hardware/emulator expectations before
adopting JSNES for immediate noise muting.

## Mixing and sample generation

The tests compare isolated channel output against simultaneous output and
confirm that the result differs from a linear sum. JSNES uses separate square
and TND lookup tables. Application master volume is not applied in this
prototype.

`npm run benchmark` measures only synchronous main-thread APU cycle advancement
and sample capture, repeated seven times per case. It does not include
AudioBuffer creation/copying, AudioContext scheduling, React rendering,
desktop WebView behavior, or listening tests. Heap deltas are noisy unless
Node is run with `--expose-gc`. It reports initialization and generation heap
and ArrayBuffer deltas separately; these are process-memory observations, not
precise allocation profiles.

### Measured run

One run with Node v24.21.0 on macOS arm64, using `node --expose-gc
benchmark.js` (seven repetitions per case):

| Sample rate | Audio duration | Workload | Generation min / median / max |
| --- | ---: | --- | ---: |
| 44.1 kHz | 100 ms | Pulse | 1.063 / 1.559 / 1.946 ms |
| 44.1 kHz | 100 ms | Four channels + noise retriggers | 1.367 / 2.007 / 2.088 ms |
| 44.1 kHz | 200 ms | Pulse | 1.202 / 2.201 / 2.609 ms |
| 44.1 kHz | 200 ms | Four channels + noise retriggers | 1.141 / 2.084 / 3.614 ms |
| 48 kHz | 100 ms | Pulse | 0.658 / 1.299 / 1.455 ms |
| 48 kHz | 100 ms | Four channels + noise retriggers | 1.649 / 1.835 / 1.994 ms |
| 48 kHz | 200 ms | Pulse | 0.912 / 2.002 / 2.562 ms |
| 48 kHz | 200 ms | Four channels + noise retriggers | 1.967 / 2.881 / 3.583 ms |

Median synchronous generation took 1.00–2.01% of the represented audio
duration in this run. JSNES instance setup added a median 0.77–0.80 MB of heap
and 438,768 bytes of ArrayBuffers. Generation heap deltas varied from 0.36 to
1.27 MB, while captured stereo `Float32Array` payloads were 35,280 bytes per
100 ms at 44.1 kHz, 38,400 bytes per 100 ms at 48 kHz, and twice those sizes
for 200 ms. These process-memory deltas include JSNES and temporary JavaScript
objects; they are not per-buffer allocation measurements. This single-machine
microbenchmark is evidence of offline generation cost only, not a real-time
playback guarantee.

## Findings and limitations

- The no-ROM instance generates deterministic stereo samples without executing
  CPU instructions.
- Pulse and triangle frequency measurements use the standard NTSC timer
  equations as independent expectations.
- The four pulse duty settings are checked against their documented on-step
  counts and JSNES-generated samples.
- All 16 noise timer periods, constant volume, hardware envelope clocks,
  `$400F` restart, and channel-enable ordering are exercised.
- APU channel gating and nonlinear mixing are tested at sample and state level.
- The adapter depends on undocumented JSNES internals and must be retested
  whenever JSNES changes.
- No Web Audio playback, desktop audio, cross-platform build, or physical
  hardware listening is performed.

## Licensing

The experiment pins JSNES 3.1.0 as its own runtime dependency. JSNES declares
Apache-2.0; retain its distributed license and notices when redistributing.
No JSNES source is copied or modified.
