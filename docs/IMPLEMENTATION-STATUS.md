# Implementation Status

## Phase 1 — Repository Foundation

Status: complete.

Implemented:

- Tauri 2, React, and TypeScript application shell.
- Strict TypeScript configuration.
- Vitest unit testing foundation.
- ESLint configuration.
- Minimal application identity placeholder.
- GitHub Actions CI and release workflow configuration.

## Phase 2 — Domain Models and Validation

Status: complete for the documented TypeScript domain foundation.

Implemented:

- Strongly typed normalized music, channel, projectile, project, and export models.
- 96-PPQ timing utilities, supported-tempo rounding, meter boundaries, and exact BigInt NTSC frame conversion.
- Deterministic trajectory travel, pre-roll, spawn, lifetime, and occupancy calculations.
- Structured block/warning diagnostics and profile-specific export validation.
- JSON Schema Draft 2020-12 files for NES Music and NES Rhythm Game Level exports.
- Representative valid and invalid JSON fixtures.
- Vitest coverage for timing, scheduling, validation, and schema validation.

Known limitation:

- The compatibility documentation specifies the runtime `(direction + 1) & 2`
  trajectory condition and 125/134 starting distances, but it does not publish
  the complete trajectory-to-distance table. The Phase 2 implementation maps
  the runtime condition to the 125/134 distances explicitly; final parity
  should be confirmed against the NES Rhythm Game implementation before export
  integration.

Deferred:

- Piano-roll and timeline rendering.
- Projectile editing and validation.
- Project persistence and reimport.
- NES APU preview.
- JSON exports and playable ROM preview.
- Presentation features, FX, DPCM, graphics editing, and plugins.

The application and game repositories remain independent.

## Phase 3 — MusicXML Importer

Status: implemented and locally tested; Apple Silicon sidecar execution is
verified, while native Tauri invocation and Windows, macOS Intel, and Linux
packaging remain unverified.

Implemented:

- Isolated Python importer under `importer/`.
- Pinned music21, PyInstaller, and pytest dependencies.
- Version 1 JSON request/response protocol.
- XML/MXL size, archive-path, entity, and decompression safeguards; the standard
  MusicXML 4.0 partwise DOCTYPE is removed before parsing.
- Repeat expansion, tie consolidation, changing meters, triplets, pitch
  validation, stable part identifiers, and 96-PPQ normalization.
- Tauri shell integration and target-specific sidecar configuration.
- TypeScript response parsing and Phase 2 normalized-score validation.
- Python and Vitest importer tests.

Verified locally:

- 14 Python importer tests passed.
- The packaged macOS Apple Silicon sidecar built and directly imported the
  changing-meter fixture using protocol version 1.
- The importer response is parsed and validated by the frontend wrapper.

Not yet verified:

- Native Tauri file-picker and sidecar invocation from the running app.
- Windows, macOS Intel, and Linux sidecars.
- Cross-platform GitHub Actions packaging jobs.

Deferred:

- All roadmap phases after Phase 4.

## Phase 4 — Read-Only Editor Workspace

Status: implemented; automated and browser-preview checks pass. Native
file-picker interaction remains unverified.

Implemented:

- MusicXML/MXL welcome and import flow using the native Tauri dialog plugin.
- Rust minimum version raised to 1.94 to meet the dialog plugin requirement.
- Five ordered lanes with shared tick/pixel mapping, meter-aware ruler,
  read-only notes, and a manually positioned static playhead.
- Part-to-channel assignment and in-memory tempo, instrument, volume, mute,
  and solo controls.
- Timeline zoom, horizontal scrolling, and a clearly labeled browser-only
  normalized-score fixture.

Verified locally:

- 55 TypeScript/Vitest tests passed, including workspace and timeline behavior.
- TypeScript checking, lint, production frontend build, Rust check, and all
  14 Python importer tests passed.
- The Vite browser preview rendered the fixture workspace and zoom interaction.
- `tauri:dev` compiled and launched on macOS; the packaged importer was run
  directly against a MusicXML fixture.
- The macOS Apple Silicon Tauri bundle built successfully.

Not yet verified:

- Native file-picker interaction and importer invocation from the Tauri UI.
  The local computer-use tool could not bind the running development app
  because it was not recognized as an installed application.
- Windows, macOS Intel, and Linux builds; cross-platform CI remains authoritative.

Deferred:

- Playback, audio preview, note editing, project persistence, and all later
  roadmap features.
