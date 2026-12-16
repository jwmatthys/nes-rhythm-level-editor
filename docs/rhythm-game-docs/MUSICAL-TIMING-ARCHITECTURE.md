# Musical timing architecture

**Status: the clock, scheduler, Phase C judgments and D2 four-channel playback
are implemented and verified in JSNES; original hardware remains unverified.** This document
also describes proposed mechanisms and provisional test values, not final gameplay rules.
[DESIGN-DOCUMENT.md](DESIGN-DOCUMENT.md) remains authoritative for intended
gameplay; [DECISIONS.md](DECISIONS.md) distinguishes proposed decisions.

## Requirements and present behavior

Established requirements include NTSC NES compatibility, deterministic
frame-based movement, a shared musical reference, fixed tempo per song and
at most one scheduled projectile arrival at each musical time. Every
distinct rotation within the provisional ±3-frame quarter-note window earns
1 HP, even repeatedly or without an approaching projectile. Every shot costs
1 HP; a successful imperfect shot awards 1 HP and a perfect shot
awards 6 HP, once per shot regardless of target count. Perfect windows are
inclusive: Easy ±3, Normal ±2 (default), Hard ±1 frames. Collisions cost
5 HP; there is no shot cooldown. The early/late spatial limits remain open.
The existing six-unit spatial radius remains provisional.

The current [main loop](../src/main.c) does the following:

1. `waitvsync()`: the cc65 NMI flushes queued PPU updates; after return the
   program resets sprite size to 8-by-8, performs OAM DMA, and applies any
   pending hull palette change.
2. Detect game over; decrement the laser counter. If alive, poll
   controller 1, derive new presses, and rotate before checking A.
3. On each A press, intercept every eligible projectile using its
   **   pre-movement** position. A hit offsets the shot cost once, or nets +5 HP
   if any eligible projectile is perfect.
4. Move remaining projectiles, check outer and inner collisions, and net
   rotation, shot and collision changes before applying health once. Queue
   graphics and collision flashes.
5. If still alive, dispatch the projectile event due on the shared frame
   after movement. Queue health-bar changes.
6. Dispatch due audio events or silence on game over/fault, then advance
   the musical clock after each active iteration. Queued background writes
   and shadow OAM become visible later.

The finite test chart uses the shared transport. Start is not polled.
Relevant coverage is in [projectile tests](../tests/projectiles.test.mjs),
[interception tests](../tests/interception.test.mjs),
[collision tests](../tests/hull-collision.test.mjs),
[health tests](../tests/health.test.mjs), and
[audio tests](../tests/audio.test.mjs).

## Recommendation: one musical transport

Author a single song in **musical ticks**, with one fixed tempo and typed events.
An offline compiler converts the entire known song to absolute, quantized
NTSC frame timestamps. At runtime a single 32-bit `song_frame` is the
musical transport: all beat anchors, projectile spawns and target arrivals,
input judgments, and audio commands refer to this same frame index.
The value advances once per active gameplay frame; it is not a wall clock or
an additional independently running input/audio clock. Musical position is
represented by the clock's quarter-beat counter and, eventually, compiled
event/beat markers. Arbitrary tick conversion is available but does not
create a second running transport.

Evaluate the alternatives:

| Approach | Benefits | Limitations |
| --- | --- | --- |
| Integer frames alone | Cheap and deterministic at runtime | Repeatedly rounding frames per beat drifts; raw frames are awkward for musical authoring. |
| Fixed-point beat accumulator | Musical position | A rounded per-frame increment introduces rate error; precision, overflow, and 6502 cost need measurement. |
| Integer ticks plus fractional accumulation | Accurate online musical clock with remainder | Requires careful rounding and CPU-budget validation. |
| Offline absolute frame timestamps | Exact rational projection offline; cheap streaming at runtime; spawn lead times are known | Requires a known fixed tempo and bounded ROM. |

Use absolute offline event timestamps for future authoring and the single
runtime frame as the authority. The implemented exact-remainder clock derives
quarter boundaries from that same frame and rounding rule; it does not
generate a competing event timeline. Each song has one fixed tempo; neither
authored nor live tempo changes within a song are supported.

## Tempo, clock, and quantization

Use a provisional authoring resolution of **96 ticks per quarter note**
(PPQ): quarter = 96, eighth = 48, sixteenth = 24, and eighth-note triplet
= 32 ticks. Quarter-note triplets are 64 ticks and sixteenth-note triplets
are 16. Other subdivisions not representable at this resolution must be
rejected or supported by an explicitly revised format, not rounded silently.
Specify tempo as an integer quarter-note BPM, fixed for the song. For example,
90 BPM is represented exactly rather than rounding microseconds per beat.

For the nominal NTSC NES master oscillator `236250000/11` Hz, PPU clock
master/4, and alternating 89342/89341-dot rendered frames, the average is:

```
fps = 39375000 / 655171 = 60.098813897... frames/second
seconds_per_tick = 60 / (96 * BPM)
```

The implemented clock and offline compiler use exact rational
arithmetic. Do not round each beat
or reset the fractional phase. For an event at tick `t`, with musical tick zero assigned
integer transport frame `P`:

```
ideal_frames(t) = fps * t * 60 / (96 * BPM)
event_frame(t)  = P + floor(ideal_frames(t) + 1/2)
```

Rounding is to the nearest frame, with an exact half rounded toward the later frame. Thus
quantization error against the ideal absolute timeline is at most half a
nominal frame; it does not accumulate from one beat to the next. The current
projectile compiler rejects events that quantize to the same arrival frame.

This is not exactly 60 Hz. The rational assumes nominal NTSC frequency and
the normal rendering-enabled odd-frame skip; oscillator tolerances,
rendering-disabled frames, CPU execution jitter, and emulator timing can
change actual wall-clock duration. Individual NES frames are not all exactly
the average length. The proposal bounds quantization against the **nominal
average**, not all physical clock error or subframe skew. Missed vblanks
must be detected at runtime as well as during verification; silently
advancing once per late loop iteration would slow the song relative to
hardware frames. Phase A samples cc65's atomically read 16-bit NMI counter
and latches an overrun rather than pretend timing was preserved. Paused
frames, when implemented, must still service and check hardware vblanks
even though musical time is frozen.

At sequence initialization, set `song_frame = 0`. On each completed active
frame process events for that value once, then increment it. Never increment
while paused or after the chosen end condition. A 32-bit unsigned frame index
permits about 827 days at nominal NTSC; reject a compiled sequence whose
pre-roll or end exceeds `0xffffffff`, and stop before incrementing past it.
No wrapping comparisons are needed. Do not silently drop overdue events:
the implementation must define and surface a timing/invalid-chart fault
rather than retrying or replaying an event late as if it were on time.

### Implemented Phase A clock

The API in [musical_clock.h](../include/musical_clock.h) configures one
integer BPM from 1 to 255 and uses the chart's 120 BPM. Zero
tempo is rejected and sets `MUSICAL_CLOCK_INVALID_TEMPO`. Reset clears
faults and returns to frame zero, quarter beat zero, with the boundary flag
set only when the origin is zero. Setting the origin also resets the clock;
the test chart places beat zero at gameplay frame 134. The first active
iteration processes frame zero; after each active
iteration the clock advances once, including a fatal iteration. Once game
over is detected, later iterations do not advance it. The game loop uses the
clock for spawning, input judgments and note events.

Let `S = 655171 * BPM` and `D = 2362500000`. At reset the quarter-phase
remainder is `floor((S - 1) / 2)`. Each frame adds `S`; crossing `D`
subtracts it, increments the quarter-beat index and sets the boundary flag
for that frame. Otherwise the flag is clear. This yields exactly the same
nearest-frame, half-ties-later projection above, without rounding each
interval. The remainder is derived from the one frame progression, not a
separately advancing clock.

The conversion functions project **absolute** unsigned 32-bit values:

```
frame = round_half_later(ticks * 24609375 / S)
ticks = round_half_later(frame * S / 24609375)
```

They are not exact inverses because frames and ticks have different
resolutions. A 32-step binary multiply/divide avoids 64-bit intermediates;
there is no runtime floating point. Each call sets
`musical_conversion_status`; invalid tempo or an unrepresentable result
returns `UINT32_MAX` with a nonzero status, so a valid `UINT32_MAX` result
is distinguishable. Conversion is not used in the active frame loop and
should be budgeted separately before runtime event processing uses it.

The loop samples cc65's `clock()` after vblank PPU work. That routine
atomically reads the standard NMI's 16-bit counter; modular subtraction
accepts rollover from `$ffff` to `$0000`. Any observed difference other
than one latches `MUSICAL_CLOCK_OVERRUN`, and the transport stops without
catching up or changing existing gameplay. `MUSICAL_CLOCK_EXHAUSTED`
similarly stops a 32-bit frame from wrapping; reset or valid initialization
clears these faults. Faults are exposed as state and are not displayed in
the current prototype. A gap of 1 plus a multiple of 65,536 NMIs aliases a
normal difference of one; this is not a watchdog for arbitrarily long stalls.
The existing NMI, PPU update ordering and OAM DMA remain unchanged.

### Worked examples

These are ideal frame intervals, not repeated rounded per-event durations:

| BPM | Quarter | Eighth | Sixteenth | Eighth-note triplet |
| --- | ---: | ---: | ---: | ---: |
| 60 | 60.098814 | 30.049407 | 15.024703 | 20.032938 |
| 90 | 40.065876 | 20.032938 | 10.016469 | 13.355292 |
| 120 | 30.049407 | 15.024703 | 7.512352 | 10.016469 |
| 150 | 24.039526 | 12.019763 | 6.009881 | 8.013175 |

With `P = 0`, successive quarter-note anchors at 60 BPM are
`0, 60, 120, 180, 240, 300, 361, 421, 481`; they are not always 60 frames
apart. At 90 BPM they are `0, 40, 80, 120, 160, 200, 240, 280, 321`. At
120 BPM, the first quarter's sixteenth-note boundaries quantize to
`0, 8, 15, 23, 30`, its eighth boundaries to `0, 15, 30`, and its
eighth-triplet boundaries to `0, 10, 20, 30`. At 150 BPM, the first five
quarter anchors are `0, 24, 48, 72, 96`.

A real song adds its pre-roll `P` to all these examples.

## Eight-projectile synchronization fixture

The separate [chart](../data/music/sync-chart.json) uses Python's
`random.Random(0x6502).shuffle` offline for directions; colors alternate
blue/red and match the initial hull. All speeds are 1. Its calculated
pre-roll is 95 frames, so beat zero is frame 95. The compiler validates
full lifetimes through inner-hull collisions and does not shift arrivals.

| Beat | Direction | Color | Spawn | Logical center / flash / noise accent |
| ---: | ---: | --- | ---: | ---: |
| 1 | 1 | Blue | 0 | 125 |
| 2 | 2 | Red | 30 | 155 |
| 3 | 4 | Blue | 51 | 185 |
| 4 | 6 | Red | 90 | 215 |
| 5 | 5 | Blue | 120 | 245 |
| 6 | 7 | Red | 141 | 275 |
| 7 | 0 | Blue | 171 | 305 |
| 8 | 3 | Red | 201 | 335 |

Compiled-ROM testing admits all eight with normal collision rules. Controlled
Right/Left presses at frames 40/42 and an A press one frame after each
crossing keep health at 100; peak occupancy is five. With no input, all
eight cross and strike the inner hull, leaving 60 HP. No health or projectile
memory is modified by either scenario.

**Display limitation:** at logical crossing frame F, the palette flash and
APU accent start at F, but OAM still contains the prior movement result. The
centered sprite is transferred on F+1. Tests verify this one-frame
discrepancy on all eight directions; therefore exact *visible* center/flash
onset equality is not established, even though the sprite is centered while
the three-frame flash is still on. Input, physics and timestamps were not
shifted to hide it. Timing of speaker output is separate and unmeasured.

The controlled trace samples every frame for 1,401 gameplay frames, including
active count, health, CPU work, PPU writes, DMA, audio and clock faults;
`SYNC_TRACE=1 node --test tests/synchronization.test.mjs` prints the trace.
No clock gaps, late audio, scheduler faults or missed projectile events were
observed. Peak NMI-entry-to-wait work was 15,113 cycles and the last sampled
PPU/DMA operation was at vblank dot 2,833/6,820. This is a representative
scenario, not an exhaustive worst-case bound.

## Event representation and iteration

Use a single source timeline with absolute tick timestamps, stable source
IDs, type, and type-specific payload. The offline compiler reads the fixed
tempo, projects every event from that timeline, and emits separate
fixed-width ROM streams. Projectile records use stable dispatch order;
the audio stream is ordered by frame and channel, with at most four actions per frame.
Do not encode all unrelated types in a maximum-sized union. Example wire
records below are little-endian bytes, not C struct layout or pointer casts:

| Stream | Illustrative record | Bytes |
| --- | --- | ---: |
| Projectile spawn | `u32 spawn_frame`, `u16 event_id`, `u32 target_frame`, `u8 direction_color_speed` | 11 |
| Rotation anchor | `u32 frame`, `u16 anchor_id` | 6 |
| Audio command | `u32 frame`, `u8 opcode_channel`, `u8 pitch`, `u8 instrument`, `u8 volume` | 8 |

The packed projectile byte can hold direction (3 bits), color (1), and speed
index (2); two bits remain reserved and must be validated. Source IDs support
diagnostics; the proposed audio wire record does not store them. The current
projectile record has a 16-bit ID and count, limiting the stream to 65,535
records. The compiler rejects overflow, invalid values and unsupported
simultaneous events; the linker also rejects a song that does not fit NROM.
The audio compiler and startup validation enforce count, ordering, payload
and channel-state limits. Tempo is fixed for the entire song; no
tempo-change stream is needed.
Optional tick/tempo metadata for diagnostics has a separate ROM cost.

Absolute stamps make comparison, restart, and same-frame grouping simple.
Delta ticks or variable-length frame deltas could save ROM but add decoding,
seek, and overflow complexity; they are an optional measured optimization,
not part of this initial format. Audio note-off is an explicit typed command;
notes on different channels do not consume projectile fields. Beat anchors
carry stable IDs even if distinct musical beats quantize to the same frame.
The audio compiler normalizes representable same-channel, same-frame
note-off/note-on pairs to a retrigger. See
[audio architecture](AUDIO-ARCHITECTURE.md).

Each stream has a ROM pointer, record count/end, and optionally a cached next
frame. No dynamic allocation, full-song RAM copy, or runtime event sort is
needed. Consume **all** records due on a frame; within a stream use the
stable compiled order. Cross-stream order is the frame order below, not an
assumption about arbitrary interleaving. An anchor cursor retains the nearest
previous and next anchors for early and late judgments. If timestamps tie,
select the earlier ideal tick, then the lower stable ID. For anchors sharing
a frame, retain that first anchor as the judgment representative instead of
overwriting it with the last one; preserve all source markers separately if
other consumers need them. The projectile compiler rejects more than one
spawn per frame. Representative maximum-workload tests now meet the frame
budget; this bound alone does not prove all combinations, and changes must
be remeasured.

## Projectile arrivals and spawn lead

The primary authored event is `(arrival_tick, direction, color, speed)`.
Compute `target_frame` from the fixed tempo, then schedule its spawn
**backward from that frame**, rather than incrementally accumulating spawn
intervals. A fixed starting distance `d` is 134 for horizontal-major paths
and 125 for vertical-major paths. Current speed `v` is 1, 2, 3, or 4 distance
units per frame. With the present spawn-after-movement ordering:

```
travel_steps = ceil(d / v) = (d + v - 1) / v    # offline integer arithmetic
spawn_frame  = target_frame - travel_steps
```

| Starting distance | Speed 1 | Speed 2 | Speed 3 | Speed 4 |
| --- | ---: | ---: | ---: | ---: |
| 134 | 134 | 67 | 45 | 34 |
| 125 | 125 | 63 | 42 | 32 |

The direction mapping uses the actual `(direction + 1) & 2` condition in
[projectiles.c](../src/projectiles.c); opposite directions share a row.
These numbers assume admission through the outer hull and no interception.
Rejection or successful interception legitimately ends a projectile before
its target; no scheduled arrival should resurrect it.

**Frame convention:** a projectile spawned at the end of frame `S` is first
moved in frame `S+1`. Its target frame `F = S + travel_steps` is the frame
whose **movement step crosses or reaches** the center. Input on `F` is
sampled and judged before that step, preserving existing interception order.
The center need not be represented by an exact integer position: when
`d % v != 0`, the crossing lies between two updates. OAM shows the completed
movement only after the next DMA, so visual arrival is not claimed to be
same-scanline simultaneous with an APU write or input sample.

Example: at 120 BPM with tick zero at frame 0, tick 384 projects to frame
120. For `d=134`, `v=3`, the compiler schedules spawn at frame 75. At the
start of frame 120, 44 steps have occurred and the pre-movement distance is
2; step 45 crosses the center and leaves outbound distance 1. A press on
frame 120 is judged against the shared target frame, provided the projectile
was admitted and is spatially eligible. This convention handles the 2-to-1
crossing without pretending a position-zero frame exists.

Choose a song-specific nonnegative `P` large enough that **every** spawn
frame is at least zero. The compiler checks the entire chart, including
events near tick zero. This
creates a silent pre-roll; its length is not automatically 134 frames if the
earliest event occurs later. With `Q_i` the rounded arrival frame relative to
tick zero and `N_i` its travel steps, the minimum is
`P = max(0, max_i(N_i - Q_i))`. Projectile spawns and player input can still
occur during pre-roll; the first future beat anchor is available for early
judgment. If a desired presentation cannot accommodate the
required pre-roll, reject the chart or obtain a new design decision; do not
spawn late or shorten travel silently.

Validate the eight-slot limit offline with a conservative all-admitted,
never-intercepted simulation, using the exact current step and spawn order.
For each projectile, `N = ceil(d/v)`, outbound overshoot `r = N*v-d`, and
the inner collision occurs after `K = ceil((13-r)/v)` further movement steps.
Its slot may be reused at the end of frame `S+N+K`, because movement removes
it before that frame's spawns. Count all same-frame spawns together. This
pessimistic simulation bounds occupancy regardless of player interceptions
or outer rejections; game over can only shorten it. Validate it against the
compiled movement code, not just the formula. Reject charts needing a ninth
slot or exceeding per-frame work; at runtime treat an unexpected full pool
as an explicit fault, never retry a music-timed spawn.

Incremental movement is recommended initially: keep the existing small state
machine and its continuous crossing checks. Deriving position each frame
from `(target_frame - current_frame) * speed` makes alignment explicit but
requires extra arithmetic, careful pre/post-center rounding, state-transition
and collision-crossing reconstruction, and does not avoid the spawn-frame
contract. It also must not jump past collisions. Both approaches remain
testable alternatives; this recommendation does not promise that later
implementation can skip integration or cycle measurements.

The current compiler and ROM implement the projectile record shown above.
The source ID is the JSON event index; bits 6–7 are zero. The test chart's
pre-roll is 134 frames. It rejects duplicate ticks, quantized arrivals and
same-frame spawns, invalid fields, insufficient explicit pre-roll, timestamp
overflow, and conservative occupancy above eight. A late or full-pool event
latches a scheduler fault; a clock fault also prevents dispatch. Faults are
not yet displayed. After the final spawn, remaining gameplay and the clock
continue until game over; there is no automatic loop.

## Input timestamps and frame ordering

After the existing NMI, DMA, and palette work, poll the controller once.
All new edges in that poll receive the same `song_frame = F`; there is no
invented subframe timestamp. Hardware transitions between polls belong to
the first poll that observes them. Preserve the existing rules: holding a
button does not repeat, opposed directions cancel, rotation precedes the
A check, and A checks pre-movement projectile state. A simultaneous valid
direction edge and A edge share `F`; each action is evaluated separately.
Every observed A press fires; no cooldown delays a later press.

Proposed active-frame order, after the vblank work (pause remains a
separately unimplemented feature):

```
F = song_frame
buttons, edges = poll_once()
if pause_edge: enter_pause_without_processing_F(); return
load beat anchors and due records for F
apply valid rotation edge; evaluate rotation judgment against F
if A_edge:
    destroy spatially eligible admitted projectiles
    determine one shot award and net it against the 1 HP cost
move remaining projectiles; net rotation, shot and collision changes and apply once
compose and queue hull, laser, crosshair and flash updates
if alive: spawn all validated projectile events due at end of F
queue health-bar changes
dispatch all due APU commands at F, or mute on game over or fault
song_frame = F + 1  # including this iteration if it became fatal
```

In the current implementation input, movement, collision and hull/laser
queueing precede scheduler dispatch; the health-bar queue follows it. A due
spawn is instantiated **after** movement and cannot be intercepted or moved
on its spawn frame. The pseudocode also includes future, unimplemented work.
Beat anchors due at F are available to same-frame input. Audio dispatch must
be kept at a consistent point and must not delay the controller poll by an
event-count-dependent amount. At a fatal collision, suppress later spawns
and pending note-ons for that frame, release/mute audio as specified below,
and advance once at the end of the fatal iteration; later game-over
iterations do not advance. The physical poll and APU write occur at different
CPU cycles within F; this is frame-level synchronization, not zero-latency
or subframe-perfect synchronization.

## Judgments and health

### Rotation

Compare input frame `F` to the nearest quarter-note beat anchor in the
same transport, including the next anchor for early inputs. The provisional
perfect window is inclusive `abs(F - anchor_frame) <= 3` frames. Other valid
rotations earn no recovery. Every distinct rotation in the window earns
1 HP, including repeated rotations near one beat and rotations with no
approaching projectile; repeated rewards are provisional pending playtesting.
Subdivisions do not independently reward rotations. The rotation test uses
the clock's existing exact phase. At or after the
origin, with phase `R`, frame increment `S`, and quarter threshold `D`, a
rotation is perfect when `R < 4*S` (the current or previous three frames
include a boundary), or `R >= D - 3*S` (the next three frames include one).
During pre-roll only the three frames preceding the origin qualify. Near
`UINT32_MAX`, future boundaries beyond the representable frame range do not
qualify. Thresholds are precomputed at initialization; there is no division
or multiplication in the active frame loop. A clock fault disables timing
rewards rather than judging against a frozen timestamp.

### Interception

First use the current spatial/state eligibility rule, independently of
musical accuracy. For **each** eligible projectile, compare input `F` to
its own immutable compiled `target_frame`: negative difference is early,
positive is late, and the inclusive perfect window around zero overrides
those labels: Easy ±3, Normal ±2 (default), Hard ±1 frames. The maximum
early and late spatial windows remain unresolved. This
avoids position-dependent musical windows, which vary with speed and can
skip zero. A time-perfect but spatially ineligible projectile is not
destroyed; a spatially eligible early/late projectile is destroyed and its
shot earns a 1 HP award. Some theoretical timing-window frames may be unreachable at a
given speed because the spatial window is narrower; expose that in tests and
playtesting rather than bypassing spatial eligibility.

Each successful shot earns one award, not one per projectile: 1 HP for an
imperfect shot, or 6 HP if any intercepted target is perfect. Eight slot
pointers reference the immutable ROM event records; slot reuse replaces the
pointer. The validated internal setter accepts tolerances 1, 2 or 3 and
leaves the previous value unchanged for invalid input. A bounded 6502
comparison checks the unsigned 32-bit difference without wrapping at the
transport endpoints. An absent event pointer or clock fault cannot produce
a perfect award.

The loop combines the rotation reward, net shot result and all collision
damage into one signed transaction, then applies and clamps health once.
Consequently, a reward can offset otherwise fatal same-frame damage, and a
reward at 100 HP is not discarded before same-frame damage. No action occurs
after game over.

## APU synchronization

The [audio player](AUDIO-ARCHITECTURE.md) uses the same absolute tick-to-frame
projection and pre-roll for note-on/off and projectile arrival records.
Pulse 1, pulse 2, triangle and noise are implemented.
The bounded main-loop dispatcher uses the
current `musical_frame` after gameplay and the health-bar queue, before the
clock advances. A tick-zero note and a tick-zero projectile arrival thus
refer to the same beat-zero frame, even though polling, movement, APU writes
and visible OAM transfers occur at different times.

The engine must not start a separate BPM clock or audio playback timer.
Its hardware waveform timers and APU frame sequencer continue at hardware
rates between musical commands, and are not phase-locked to scanlines.
The player has single register ownership and mutes on clock fault, scheduler
fault or game over. The compiled stream admits at most one action per
channel and four actions per frame.
Pause/resume remains unresolved.

DPCM/DMC use is optional and deferred. DMC DMA can steal CPU cycles and
interfere with controller reads on NTSC NES, as well as affecting OAM/CPU
timing. Before enabling it, design and test a DMC-safe controller polling
strategy and remeasure worst-case DMA, vblank, and main-loop budgets.
Schedule ordinary APU writes in a consistent main-loop phase outside the
time-critical PPU queue/DMA work, not inside the NMI by default. Audio and
visual output can differ by OAM/nametable buffering and emulator or display
latency; measure on accurate emulators and hardware rather than claiming
sample-accurate alignment. The independent muted test was removed.

## Pause, game over, and completion

Pause and sequence presentation are recommendations requiring later
implementation and, where noted, gameplay approval. Game-over audio
shutdown is implemented:

- **Normal/pre-roll:** advance the transport and process each frame once.
- **Pause:** on a new Start edge, pause before processing F. Freeze musical
  time, projectile state, collision processing, and gameplay
  effects. Continue polling physical input and servicing the PPU/OAM safely;
  update edge history so a held action does not become a fresh press.
  Silence future audio while retaining enough channel/engine state for a
  defined resume; do not restart note attacks accidentally. Existing
  hardware envelopes may require explicit restoration by the eventual engine.
- **Resume:** after a fresh Start edge, resume on the next hardware frame
  using the same unprocessed F; do not catch up for elapsed paused frames.
- **Game over:** suppress further gameplay and spawns, mute
  audio, and freeze transport after the fatal iteration's existing final
  advance. Existing visual cleanup may finish on hardware frames without
  advancing musical time.
- **Sequence completion:** the current audio stream ends on its validated
  final OFF; projectile resolution and the transport continue independently,
  without an implicit retry, restart, loop, or new gameplay state. A future
  shared compiler should validate the tail, including missing note-offs. A
  future design must decide presentation, looping and any survival reward.

Pause input ordering, audio restoration, and end-of-song presentation must
be approved and verified when implemented; none changes the current ROM.

## Resource and hardware budget

The current default linker map reports 9,167 bytes of 32 KiB PRG ROM in use,
1,760 bytes of 8 KiB CHR ROM, 159 bytes of static cartridge RAM, and
26 bytes of zero page; future builds must remeasure.
The cc65 target declares 8 KiB battery-backed cartridge RAM, with C data/BSS
and a 512-byte software stack there, plus NES internal zero page, hardware
stack, `$0200` OAM shadow and `$0300` PPU buffer. Cartridge RAM is a physical
board requirement, not a claim that the console has 8 KiB internal RAM.

The eight target references occupy 16 bytes of the measured static RAM.
They refer to records in ROM, so no frame timestamps or IDs are copied into
slot state. D2 audio state is included in the static RAM figure; stack
high-water usage remains unmeasured.

Illustrative ROM: 360 projectile spawns × 11 = 3,960 bytes; 360 beat anchors
× 6 = 2,160; and 720 future audio commands × 8 = 5,760, for **11,880 bytes**
before headers, code, instruments, music metadata, and alignment. The
current default map leaves about 23,601 PRG bytes; that is not a promise that a song
fits after a future engine is linked. NROM has no bank switching in this
project. CHR ROM is unaffected by timing data.

Precompute tick-to-frame projection, event order, spawn
lead, chart capacity, and APU pitch/instrument tables offline. Runtime work
is a frame increment, bounded comparisons/stream iteration, input edges, and
existing projectile updates; no runtime floating point, division, or
per-frame multiplication is required by the scheduler. The measured
Phase C sampled main-loop/NMI combination was 26,948 cycles of approximately
29,780. With the metronome, the ordinary heavy four-note fixture combines
to 26,497 cycles; the artificial large-redraw fixture combines to 28,561,
exceeding the provisional 28,000-cycle target. The latest sampled vblank
update ends with about 555 CPU cycles left. See [audio architecture](AUDIO-ARCHITECTURE.md)
for measurement scope. Stack high
water and any future DMC steals remain unmeasured. Preserve the current NMI queued-PPU-versus-DMA workaround,
post-NMI sprite-size write, palette cleanup, and vblank margins. Audio/event
processing must not consume the PPU update budget.

## Verification strategy

Host-side compiler tests should use an independent exact-rational oracle:
60/90/120/150 BPM, eighths/sixteenths/triplets, exact half-frame ties,
random and very long sequences, rejection of tempo changes, same-frame
ordering, ID/count/32-bit overflow, malformed
events, chart capacity, pre-roll and tail validation. Assert every compiled
absolute frame is within half a nominal frame of the ideal, and compare
against repeated runs; do not merely assert a rounded interval.

Compiled-ROM JSNES tests should:

- Verify transport initialization, long-run schedule, fixed-tempo configuration,
  rounding, and no skipped/duplicated events. Deliberately test overrun
  detection and bounded event density.
- Exercise all eight directions and four speeds; assert spawn after movement,
  center-crossing frame, fractional crossing, rejected simultaneous arrivals, capacity
  boundaries, pre-roll, early rejection, and no delayed retries.
- Inject early/perfect/late and exact boundary presses, same-frame rotation
  and A, simultaneous projectiles with different target frames, repeated
  rotation attempts, reward clamping, and simultaneous damage/recovery.
- Check future pause/resume during flight, Start/action edges, game
  over, song tail, transport freeze, and held buttons at resume.
- Once audio is explicitly authorized, trace APU register writes and compare
  their frame IDs with gameplay events and beat anchors through pause;
  distinguish internal APU cycle behavior from frame scheduling.
- Retain existing vblank/OAM/PPU and gameplay regressions and profile the
  heaviest validated event frame on a cycle-accurate emulator. A separate
  original NTSC NES test is required before claiming hardware verification.

## Staged implementation roadmap

Each phase is a separate, authorized future task. Preserve existing
behavior outside its scope; do not silently enable deferred features.

| Phase | Scope and boundaries | Verification criteria |
| --- | --- | --- |
| A | **Implemented:** add the transport and exact tick/frame conversions; keep the existing demo and muted audio unchanged. No rewards or music playback. | Compiled-ROM clock, rational-oracle, long-run and tempo tests; gameplay regressions. |
| B | **Implemented:** replace the demo with validated, arrival-driven projectile scheduling. No judgments. | All directions/speeds, spawn frame, crossing, pre-roll, capacity, and sampled worst-case CPU/PPU budgets are tested in JSNES. |
| C | **Implemented:** timestamp input and apply rotation and per-shot rewards. No audio engine. | Difficulty-window boundaries, repeat, simultaneous input, mixed targets, saturation, same-frame damage and sampled CPU/PPU budgets. |
| D | **D2 implemented:** four-channel compiled music. The older Phase D reward proposal was superseded by Phase C. D3–D4 in the [audio roadmap](AUDIO-ARCHITECTURE.md) remain future work. | D2 register/sample, synchronization and sampled performance tests pass; manual listening, NEStopia and original hardware remain unverified. |

Pause and sequence-end controls are not implicitly implemented by any phase;
schedule them as separately scoped work once their gameplay behavior is
approved. Until then, isolated pause/transport fixtures can verify the
proposed contract without changing the existing game.

## Open questions for approval

1. Maximum early and late spatial windows and how they interact with
   the provisional spatial radius and every speed.
2. Playtesting of provisional rotation tolerance and repeated rewards.
3. Pause/resume input ordering and audio restoration, and sequence-completion
   presentation or looping.
4. Final song/event limits, acceptable pre-roll,
   event density, audio engine/channel ownership, and DPCM use.
5. Whether physical input/display/audio latency calibration is needed and
   how it interacts with the common frame timestamp.
