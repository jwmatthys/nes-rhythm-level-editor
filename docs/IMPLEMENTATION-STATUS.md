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

Status: implemented and locally tested; packaged sidecar execution is
awaiting platform verification.

Implemented:

- Isolated Python importer under `importer/`.
- Pinned music21, PyInstaller, and pytest dependencies.
- Version 1 JSON request/response protocol.
- XML/MXL size, archive-path, entity, and decompression safeguards.
- Repeat expansion, tie consolidation, changing meters, triplets, pitch
  validation, stable part identifiers, and 96-PPQ normalization.
- Tauri shell integration and target-specific sidecar configuration.
- TypeScript response parsing and Phase 2 normalized-score validation.
- Python and Vitest importer tests.

Verified locally:

- 10 Python importer tests passed.
- 33 TypeScript/Vitest tests passed.
- TypeScript, lint, frontend build, Rust check, and macOS Tauri build passed.

Not yet verified:

- Bundled sidecar execution from an installed application.
- Windows, macOS Intel, macOS Apple Silicon, and Linux sidecars.
- Cross-platform GitHub Actions packaging jobs.

Deferred:

- Five-track editor UI and all later roadmap phases.
