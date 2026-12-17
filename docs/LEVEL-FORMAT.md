# Pickle Waterfall's NES Music Level Editor
## Level Format Contract

**Version:** 0.1 Draft
**Music interchange format:** 1
**Rhythm Game level format:** 1
**Status:** Proposed specification incorporating confirmed design decisions
**Target:** Original NTSC NES hardware
**Editor:** Tauri + React + TypeScript

---

## 1. Purpose

This specification defines the data exchanged between:

1. Pickle Waterfall's NES Music Level Editor.
2. The NES Rhythm Game's offline level compiler.
3. Future NES games supporting the editor's music format.

It also establishes the relationship between imported MusicXML, editable
projects, and exported levels.

### Design principles

1. Musical timing is authoritative.
2. Music and gameplay events share one timeline.
3. Exported data is independent of NES cartridge hardware.
4. The editor never generates game-specific machine code.
5. Each NES game owns its compilation and ROM-building process.
6. Validation must identify incompatible data before export.
7. Format changes must be explicitly versioned.
8. The editor's project format must preserve more information than its exports.

The current NES Rhythm Game uses offline event compilation, four-channel
APU playback, and a shared frame-based transport.

---

## 2. File Types

Three logically distinct file types are defined.

### 2.1 Editable Project

**Suggested extension:** `.pwnme`

A self-contained project containing:

- Original MusicXML source.
- Normalized musical data.
- Staff identities and assignments.
- NES instrument settings.
- Projectile events.
- Level metadata.
- Editor workspace settings.
- Preview settings. Mute and Solo fields are retained for project compatibility,
  but active values are transient, saved off, and ignored when reopening.

The project format is private to the editor and may evolve independently
of the interchange formats.

The original MusicXML must be embedded, not referenced by an external path.

A project must remain reopenable when the original MusicXML file has been
moved or deleted.

### 2.2 NES Music Export

**Extension:** `.music.json`

Contains everything needed to compile NES music without the original
MusicXML.

It excludes:

- Projectile events.
- Gameplay difficulty settings.
- Editor layout.
- Mute and solo state.
- Playhead position.
- Undo history.

### 2.3 NES Rhythm Game Level Export

**Extension:** `.level.json`

Contains:

- The complete reusable NES music representation.
- Projectile events.
- Level metadata.
- Game-specific format identification.

A level may contain zero projectiles.

---

## 3. Musical Timing

### 3.1 Tick Resolution

All exported musical positions use:

**96 ticks per quarter note (PPQ).**

Examples:

| Duration | Ticks |
|---|---:|
| Quarter note | 96 |
| Eighth note | 48 |
| Sixteenth note | 24 |
| Eighth-note triplet | 32 |
| Quarter-note triplet | 64 |

All tick values must be nonnegative integers.

Note durations must be positive integers.

Imported notated onsets and durations that cannot be represented exactly at
96 PPQ must be rejected rather than silently quantized. Staccato sounding
durations are half the notated ticks, rounded up when the tick count is odd.

This matches the current NES musical timing architecture.

### 3.2 Tempo

Each exported composition has exactly one tempo.

Permitted values:

`30, 60, 90, 120, 150, 180, 210, 240`

The tempo represents quarter notes per minute.

**Initial import:**

- Read the initial MusicXML tempo.
- Round to the nearest permitted value.
- Round halfway values upward.
- Default to 120 BPM when no tempo is specified.

The user may subsequently change tempo through the editor.

Reimporting MusicXML must preserve the editor's selected tempo.

Tempo changes inside the composition are not supported.

### 3.3 Time Signatures

Time signatures may change between measures.

Requirements:

- Denominator must be 4.
- Numerator must be a positive integer.
- Quarter note remains the beat.
- Meter changes must not alter the continuous musical timeline.

Example:

```json
"timeSignatures": [
  { "tick": 0, "numerator": 4, "denominator": 4 },
  { "tick": 384, "numerator": 3, "denominator": 4 },
  { "tick": 672, "numerator": 2, "denominator": 4 }
]
```

Meter changes must occur at valid measure boundaries.

The importer must preserve measure structure, including the expanded
sequence resulting from repeats.

### 3.4 Musical Origin

Tick zero represents the beginning of the expanded composition.

It does **not** represent NES hardware frame zero.

The receiving game's compiler calculates any required pre-roll.

The exported format must not contain a fixed gameplay-frame origin.

### 3.5 NTSC Frame Conversion

The NES Rhythm Game compiler converts absolute musical ticks into gameplay
frames using the existing exact rational timing convention:

    F(t) = P + floor(
        t * 24609375 / (655171 * BPM) + 1/2
    )

Where:

- `t` is the absolute musical tick.
- `P` is the calculated pre-roll.
- `BPM` is the selected tempo.
- Half-frame ties round toward the later frame.

Each event is converted independently from its absolute tick.

**Do not accumulate rounded note durations or beat intervals.**

This preserves the existing shared-clock behavior and prevents cumulative
timing drift.

---

## 4. NES Music Export Schema

### 4.1 Top-Level Structure

Proposed JSON:

```json
{
  "format": "pw-nes-music",
  "formatVersion": 1,
  "metadata": {
    "title": "Meteor Storm",
    "composer": "Pickle Waterfall"
  },
  "timing": {
    "bpm": 120,
    "ticksPerQuarter": 96,
    "durationTicks": 1536,
    "timeSignatures": [
      {
        "tick": 0,
        "numerator": 4,
        "denominator": 4
      }
    ]
  },
  "channels": {
    "pulse1": {
      "duty": 50,
      "volume": 12,
      "notes": [
        {
          "tick": 0,
          "duration": 96,
          "pitch": 60
        },
        {
          "tick": 96,
          "duration": 96,
          "pitch": 64
        }
      ]
    },
    "pulse2": {
      "duty": 50,
      "volume": 12,
      "notes": []
    },
    "triangle": {
      "notes": [
        {
          "tick": 0,
          "duration": 192,
          "pitch": 48
        }
      ]
    },
    "noise": {
      "volume": 10,
      "burstFrames": 6,
      "envelope": "hardwareDecay",
      "notes": [
        {
          "tick": 0,
          "pitch": 48
        }
      ]
    }
  }
}
```

This is the proposed interchange representation, not the existing
compiler's input schema.

### 4.2 Channel Identifiers

The four supported channel identifiers are:

- `pulse1`
- `pulse2`
- `triangle`
- `noise`

All four channel objects must be present.

An unmapped channel is represented by an empty `notes` array.

The export does not need to retain the MusicXML staff assignment that
produced the notes.

### 4.3 Pitched Notes

Each pitched note contains:

| Field | Type | Requirement |
|---|---|---|
| `tick` | Integer | Absolute onset |
| `duration` | Integer | Positive duration |
| `pitch` | Integer | MIDI 36–83 |

Notes are monophonic within each channel.

For successive notes A and B:

    A.tick + A.duration <= B.tick

Overlapping notes are invalid.

Adjacent notes are allowed, including repeated pitches.

A tie becomes one sustained note. A repeated note without a tie remains
two distinct notes and must retrigger.

For MusicXML imports, ordinary notes are shortened by seven ticks (minimum
one sounding tick) only when immediately followed by the same pitch.
Other ordinary notes retain their notated durations. Staccato notes use half
their notated duration, rounded up. A tied chain is processed as one note,
and staccato on the final segment shortens only that segment; staccato on
earlier segments is ignored. Exported durations reflect these sounding
durations, while note onsets remain unchanged.

### 4.4 Pulse Settings

Each pulse channel supports:

- Duty cycle: 12.5%, 25%, 50%, 75%.
- Volume: integers 1–15.

Defaults:

- Duty: 50%.
- Volume: 12.

These settings apply to the entire channel.

For the initial format, no per-note duty changes, volume automation,
vibrato, portamento, or arpeggio commands are supported.

### 4.5 Triangle Settings

The triangle channel contains pitched notes but no volume or duty-cycle
controls.

Its output amplitude is determined by NES hardware.

The editor must not invent unsupported triangle volume parameters.

### 4.6 Noise Settings

The Noise channel uses ordinary MIDI pitches as symbolic identifiers
for NES noise periods.

Its settings are:

| Property | Allowed values | Default |
|---|---|---|
| Volume | 1–15 | 10, provisional |
| Burst duration | 3, 6, 9, 12, 15 frames | 6 |
| Envelope | `constant`, `hardwareDecay` | `hardwareDecay` |
| Noise mode | Long mode | Long mode |

Noise note duration is determined by `burstFrames`, not by MusicXML duration.

A new percussion onset interrupts and retriggers the previous burst.

**Compatibility note:** Hardware decay requires an extension to the current
D2 audio player, which presently uses constant-volume noise. The exported
setting is part of the proposed contract, not a claim that the runtime
already supports it.

---

## 5. Percussion Mapping

The initial percussion vocabulary contains all 16 NES noise periods.

The editor uses conventional pitched MusicXML notation.

### 5.1 Fixed Mapping

| MIDI | Pitch | Noise period |
|---:|---|---:|
| 48 | C3 | 15 |
| 49 | C#3 | 14 |
| 50 | D3 | 13 |
| 51 | D#3 | 12 |
| 52 | E3 | 11 |
| 53 | F3 | 10 |
| 54 | F#3 | 9 |
| 55 | G3 | 8 |
| 56 | G#3 | 7 |
| 57 | A3 | 6 |
| 58 | A#3 | 5 |
| 59 | B3 | 4 |
| 60 | C4 | 3 |
| 61 | C#4 | 2 |
| 62 | D4 | 1 |
| 63 | D#4 | 0 |

The conversion is:

    noisePeriod = 63 - midiPitch

Only MIDI pitches 48–63 are permitted on the Noise channel.

These are noise-clock settings, not conventionally tuned pitches.

### 5.2 Import Compatibility

The importer expects ordinary pitched MusicXML notes.

Specialized unpitched percussion notation is not required in version 1.

The percussion mapping must be documented separately for composers
preparing scores in MuseScore.

### 5.3 Monophony

Percussion onsets must be sequential.

Because burst duration is independent of notated duration, the compiler
must handle retriggering when another note begins before the previous
burst expires.

A new onset takes precedence over the previous burst's scheduled
termination.

The compiler must not emit a stale note-off that silences the new burst.

---

## 6. NES Rhythm Game Level Schema

### 6.1 Top-Level Structure

The level format embeds the complete music object.

```json
{
  "format": "pw-nes-rhythm-level",
  "formatVersion": 1,
  "game": "nes-rhythm-game",
  "metadata": {
    "title": "Meteor Storm",
    "composer": "Pickle Waterfall",
    "difficulty": "extreme",
    "description": "A fast-paced rhythm challenge."
  },
  "music": {
    "format": "pw-nes-music",
    "formatVersion": 1,
    "metadata": {
      "title": "Meteor Storm",
      "composer": "Pickle Waterfall"
    },
    "timing": {
      "bpm": 120,
      "ticksPerQuarter": 96,
      "durationTicks": 1536,
      "timeSignatures": [
        {
          "tick": 0,
          "numerator": 4,
          "denominator": 4
        }
      ]
    },
    "channels": {
      "pulse1": {
        "duty": 50,
        "volume": 12,
        "notes": []
      },
      "pulse2": {
        "duty": 50,
        "volume": 12,
        "notes": []
      },
      "triangle": {
        "notes": []
      },
      "noise": {
        "volume": 10,
        "burstFrames": 6,
        "envelope": "hardwareDecay",
        "notes": []
      }
    }
  },
  "projectiles": [
    {
      "id": "projectile-001",
      "arrivalTick": 384,
      "color": "red",
      "trajectory": 1,
      "speed": 1
    },
    {
      "id": "projectile-002",
      "arrivalTick": 432,
      "color": "blue",
      "trajectory": 5,
      "speed": 3
    }
  ]
}
```

The example is illustrative. In a real export, the embedded music object
contains the complete normalized musical arrangement.

### 6.2 Level Metadata

Required fields:

- `title`
- `composer`
- `difficulty`

Optional:

- `description`

Difficulty values:

- `easy`
- `intermediate`
- `hard`
- `extreme`

The difficulty rating is informational only.

It must not alter projectile scheduling, speeds, music, or the game's
independent interception-tolerance setting.

### 6.3 Projectile Events

Each projectile contains:

| Field | Type | Constraint |
|---|---|---|
| `id` | String | Unique stable identifier |
| `arrivalTick` | Integer | Nonnegative multiple of 48 |
| `color` | String | `red` or `blue` |
| `trajectory` | Integer | 1–8 |
| `speed` | Integer | 1–4 |

The user authors **arrival time**, not spawn time.

The receiving compiler calculates the spawn frame.

### 6.4 Trajectory Numbering

Trajectory numbering is one-based in the interchange format.

| Trajectory | Angle |
|---:|---:|
| 1 | 22.5 degrees |
| 2 | 67.5 degrees |
| 3 | 112.5 degrees |
| 4 | 157.5 degrees |
| 5 | 202.5 degrees |
| 6 | 247.5 degrees |
| 7 | 292.5 degrees |
| 8 | 337.5 degrees |

The existing runtime uses zero-based direction indices internally.
The game-specific importer must convert from 1–8 to 0–7.

### 6.5 Projectile Timing Constraints

Every projectile arrival must:

1. Fall on the eighth-note grid.
2. Occur within the composition's duration.
3. Have a unique authored arrival tick.
4. Map to a unique NES arrival frame.
5. Have a valid calculated spawn frame.
6. Satisfy the maximum eight-projectile occupancy limit.

A level may contain zero projectiles.

The editor may temporarily contain invalid arrangements, but invalid
arrangements cannot be exported.

---

## 7. Projectile Compilation Contract

The editor and NES compiler must agree on the exact projectile
scheduling rules.

### 7.1 Travel Duration

The existing implementation uses two starting distances:

- 125 distance units.
- 134 distance units.

The distance depends on trajectory.

For speed `v`:

    travelSteps = ceil(distance / v)

### 7.2 Spawn Frame

Given a compiled arrival frame:

    spawnFrame = arrivalFrame - travelSteps

The compiler must use the current NES game's spawn-after-movement
convention.

A projectile spawned at the end of frame S first moves on frame S+1.

Its scheduled center crossing occurs on frame:

    S + travelSteps

### 7.3 Pre-roll

The compiler calculates one shared pre-roll for the entire level.

It must be large enough that every projectile can spawn at or after
gameplay frame zero.

The editor does not store pre-roll as an authored property.

The existing compiler's calculation is:

    P = max(0, max_i(N_i - Q_i))

Where:

- `N_i` is the projectile's travel duration.
- `Q_i` is its arrival frame relative to musical tick zero.

For a music-only level, the minimum calculated pre-roll is zero.

### 7.4 Conservative Occupancy Validation

The editor must assume that every projectile:

1. Spawns successfully.
2. Enters the outer hull.
3. Is never intercepted.
4. Continues until its opposite inner-hull collision.

This produces a conservative maximum projectile lifetime.

For each projectile:

    N = ceil(d / v)
    r = N * v - d
    K = ceil((13 - r) / v)

The conservative lifetime extends through frame:

    spawnFrame + N + K

A slot becomes reusable after movement resolves the inner collision
on that frame.

The editor must evaluate occupancy using this frame-ordering rule.

**Maximum occupancy: 8 projectiles.**

### 7.5 Additional Compiler Constraints

The current NES compiler also rejects:

- More than one spawn on the same gameplay frame.
- Unrepresentable timestamps.
- Invalid event ordering.
- Unexpected projectile-pool overflow.

These constraints remain binding for the initial Rhythm Game export
profile.

---

## 8. Validation Architecture

Validation occurs at three distinct stages.

### 8.1 MusicXML Import Validation

The bundled music21 importer validates:

- Supported MusicXML structure.
- One staff per part.
- Monophonic parts.
- Supported pitched-note range.
- Supported percussion pitches.
- No microtones.
- Representable rhythmic values.
- Supported time signatures.
- Valid ties.
- Repeat expansion.
- No unsupported tempo changes within the score's musical structure.

Import errors are consolidated.

An invalid import must not replace the current project.

### 8.2 Editor Validation

The editor continuously validates projectile arrangements after:

- Creation.
- Deletion.
- Dragging.
- Keyboard nudging.
- Copy/paste.
- Speed changes.
- Trajectory changes.
- Tempo changes.
- MusicXML reimport.
- Undo/redo.

Invalid arrangements remain editable.

Errors appear inline, identifying the affected projectiles and
musical interval.

### 8.3 Export Validation

**NES Music export**

Validates music independently of projectiles.

**Rhythm Game Level export**

Validates music and all game-specific projectile constraints.

Blocking errors prevent export.

Nonblocking warnings do not.

The receiving game's compiler must independently validate the exported
data. The editor's validation does not replace that responsibility.

---

## 9. Music Compilation Constraints

The current NES audio compiler imposes additional implementation limits:

- MIDI pitches 36–83.
- Four monophonic channels.
- At most one normalized audio action per channel per frame.
- At most four simultaneous channel actions.
- A maximum of 255 normalized audio records per compiled stream.

The current ROM event representation uses eight bytes per audio command.

These limits must be distinguished from the interchange format.

**The exported JSON must not inherit arbitrary ROM record-count or
bank-size limits.**

Instead:

- The editor validates the musical structure.
- The game-specific compiler validates whether its current implementation
  can represent the music.
- The compiler reports any unsupported event density, stream length,
  or memory requirement.
- Future compiler improvements may increase capacity without changing
  the interchange format.

For the initial playable preview, the current compiler's limits remain
binding.

---

## 10. Cartridge Independence

The interchange formats must not contain:

- PRG bank numbers.
- CHR bank numbers.
- Mapper identifiers.
- CPU memory addresses.
- APU register addresses.
- ROM offsets.
- Binary event-record layouts.

These belong to the receiving game's compilation process.

### Multi-Level Cartridges

The architecture must support combining more than 20 levels into a
cartridge using bank-switched ROM compatible with original NES hardware.

The editor must not impose the current NROM 32 KiB PRG limit.

Each receiving game is responsible for:

- Mapper selection.
- ROM bank allocation.
- Data placement.
- Level indexing.
- Capacity validation.
- Runtime bank switching.

The current game still uses NROM, with 32 KiB PRG ROM and 8 KiB CHR ROM.
Bank switching is not yet implemented.

---

## 11. Project Persistence and Reimport

### 11.1 Project Persistence

The editable project must contain:

- Embedded original MusicXML.
- Normalized imported score.
- Stable part identifiers.
- Four NES channel assignments.
- Instrument settings.
- Projectile events.
- Level metadata.
- Selected tempo.
- Preview settings, with Mute/Solo flags written off for compatibility.
- Editor zoom and scroll state.

The playhead is transient editor state. For compatibility, the current
project container still accepts its historical `view.playheadTick` field,
ignores its value when opening a project, and writes zero when saving.
Mute/Solo flags are also transient and historical values are ignored.
Master volume is a global application preference and is never part of a
project, recovery snapshot, or either export format.
The playback editing lock is also transient. Scrolling and zooming during
playback use a temporary view and do not alter the stored project view.

Recovery snapshots are stored separately from manually saved projects and
use atomic replacement. Autosave must not overwrite the project file.
Each project has a stable recovery identity and at most one committed
snapshot; snapshots are not undo history. There is no global project limit or
automatic age- or quota-based deletion of unresolved snapshots. Retention and
cleanup rules are specified in EDITOR-FUNCTIONAL-SPEC.md and
TECHNICAL-ARCHITECTURE.md.

Project container version 2 stores a project UUID, retained through Save As.
Version 1 projects have no UUID and require an upgraded copy before editing.

Manual Save and Save As remain available.

### 11.2 Reimport

Reimporting revised MusicXML must:

1. Validate the new source before modifying the project.
2. Expand repeats and normalize the new score.
3. Preserve the editor's selected tempo.
4. Preserve projectile arrival ticks.
5. Attempt to preserve staff assignments using stable identifiers.
6. Recalculate level duration.
7. Revalidate projectile occupancy.
8. Flag projectiles outside the revised composition.
9. Make the entire reimport operation undoable.

Reimport must not automatically shift projectile events to follow
inserted or deleted measures.

---

## 12. Format Versioning

Three version domains remain independent.

| Domain | Example |
|---|---|
| Application version | `v0.1.0` |
| Music format | `formatVersion: 1` |
| Rhythm Game level format | `formatVersion: 1` |

### Compatibility Rules

- Consumers must inspect `format` and `formatVersion`.
- Unknown format identifiers must be rejected.
- Unsupported major format versions must be rejected.
- Required fields must not be silently omitted.
- Unknown optional fields may be ignored only when the schema explicitly
  permits them.
- Exporters must produce deterministic ordering.
- Consumers must not infer missing required values.

A future version may add musical FX, presentation events, or other
game-specific data without changing the meaning of version 1 fields.

---

## 13. Deferred Features

The following are explicitly outside the initial contract:

- Musical FX and automation.
- DPCM sample playback.
- Sound effects.
- Custom graphics.
- Presentation editing.
- Timed text pages.
- Plugin-based export profiles.
- Runtime tempo changes.
- Automatic orchestration.
- Note editing.
- NES mapper selection inside the editor.

Presentation mode and text events may eventually be added to the
game-specific format.

They should not be included as placeholder fields in version 1.

---

## 14. Required Compatibility Tests

Before adopting the format, the editor and NES Rhythm Game should share
a small collection of test fixtures.

### Music Fixtures

1. Four-channel composition.
2. Empty channels.
3. Changing quarter-note meters.
4. Tied notes.
5. Repeated notes requiring retrigger.
6. Triplet rhythms.
7. All 16 percussion pitches.
8. Invalid polyphony.
9. Out-of-range pitches.
10. Unrepresentable rhythmic subdivisions.

### Projectile Fixtures

1. Zero projectiles.
2. One projectile.
3. Eight directions.
4. Four speeds.
5. Consecutive quarter-note arrivals.
6. Consecutive eighth-note arrivals.
7. Exactly eight simultaneous active projectiles.
8. Nine overlapping projectiles.
9. Duplicate arrival ticks.
10. Distinct arrival ticks quantizing to the same frame.
11. Multiple projectiles spawning on one frame.
12. Changing tempo after projectile placement.

### Integration Fixtures

1. Music and projectile arrivals sharing a beat.
2. Correct calculated pre-roll.
3. Matching note and projectile timestamps.
4. Long sequences without timing drift.
5. Music-only level.
6. Invalid export rejected without overwriting a valid file.
7. Deterministic compilation of identical exports.
8. Multi-level cartridge packaging, once mapper support exists.

The existing NES tests already provide a foundation for timing,
projectile capacity, four-channel audio, and synchronization verification.

---

## 15. Outstanding Implementation Decisions

The following details should be resolved before implementing the shared
compiler interface.

### 15.1 Stable Identifiers

Define how imported MusicXML parts receive stable identifiers across
reimports.

The editor must not rely solely on staff names because names may
be duplicated.

### 15.2 Project Container Decision

The editor uses a ZIP-based `.pwnme` container containing the original
MusicXML or MXL and JSON project data. Container details and version
compatibility are documented in TECHNICAL-ARCHITECTURE.md.

### 15.3 Noise Hardware Envelope

Define how `hardwareDecay` maps to the NES APU's actual envelope registers.

The current audio player must be extended and tested before this
setting can be used in compiled gameplay.

### 15.4 Music Duration and Level Completion

The level's duration is determined by the expanded imported composition.

The future NES runtime must implement completion when the music has
finished and all projectiles have resolved.

The current runtime does not yet implement that state.

### 15.5 Compiler Adapter

The NES Rhythm Game requires a new adapter that accepts
`pw-nes-rhythm-level` JSON and produces the existing music and
projectile compiler inputs.

The adapter must preserve the current timing, validation, and
frame-budget behavior.

---

## 16. Implementation Principles

The following principles govern implementation of this contract.

1. The MusicXML importer must be isolated from the editor's internal
   data model.

2. The normalized musical representation must not depend on music21
   objects or Python-specific serialization.

3. All musical positions must use integer ticks.

4. Frame conversion must occur offline using the receiving game's
   exact timing rules.

5. Music and projectile compilation must share the same tempo,
   musical origin, and pre-roll.

6. No compiler may silently quantize, discard, delay, or reorder
   unsupported events.

7. Editor validation and game compiler validation must agree on
   shared constraints.

8. Exported JSON must be deterministic and human-readable.

9. The interchange format must remain independent of cartridge
   mapper and memory layout.

10. Future features must not alter the meaning of existing
    version 1 fields without an explicit format revision.

---

## 17. Status

This document defines the proposed version 1 interchange contract
for Pickle Waterfall's NES Music Level Editor.

The NES Rhythm Game currently implements:

- Shared NTSC musical transport.
- Four-channel NES audio playback.
- Offline music compilation.
- Offline projectile compilation.
- Eight-projectile scheduling.
- Exact musical arrival timestamps.
- Frame-budget and synchronization tests.

The editor implements MusicXML import, normalization, and editable project
persistence. The following integration work remains:

- Versioned JSON export.
- Game-specific level import adapter.
- Noise hardware-envelope support.
- Level-completion handling.
- Multi-level cartridge packaging.
- Bank-switched ROM support.

These features must be implemented incrementally and verified
against the existing NES gameplay and timing tests.

The contract is ready for technical review before implementation.
