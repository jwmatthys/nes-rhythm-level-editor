# Pickle Waterfall's NES Music Editor

A cross-platform desktop editor for NES music and NES Rhythm Game levels,
built with Tauri 2, React, TypeScript, Vite, and Rust.

This repository currently contains the application foundation. MusicXML import,
piano-roll editing, projectile editing, playback, project persistence, export,
and NES preview are deferred implementation phases.

## Prerequisites

- Node.js 24 or newer
- npm 12 or newer
- Rust stable
- Cargo
- Tauri 2 platform prerequisites

Do not install cc65 or the Python/music21 sidecar for Phase 1.

## Development

```sh
npm ci
npm run dev
npm run tauri:dev
```

`npm run dev` starts the Vite frontend only. `npm run tauri:dev` launches the
desktop application.

## Checks and builds

```sh
npm run typecheck
npm run lint
npm test
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
npm run tauri:build
```

## Releases

Push a Semantic Version tag:

```sh
git tag v0.1.0
git push origin v0.1.0
```

Tags below `v1.0.0` are prereleases. The workflow builds Windows MSI, macOS
Intel and Apple Silicon DMG packages, and Linux AppImage/DEB packages.
Unsigned installers are not notarized or signed in the initial workflow.
