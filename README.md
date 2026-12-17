# Pickle Waterfall's NES Music Level Editor

A cross-platform desktop editor for NES music and NES Rhythm Game levels,
built with Tauri 2, React, TypeScript, Vite, and Rust.

The application imports MusicXML into a five-track workspace with read-only
notes and in-progress projectile editing. Playback, note editing, project
persistence, export, and NES preview are deferred.

## Prerequisites

- Node.js 24 or newer
- npm 12 or newer
- Rust stable
- Cargo
- Tauri 2 platform prerequisites
- Python 3 and the dependencies in `importer/requirements.txt` to build the
  MusicXML importer sidecar

## Development

```sh
npm ci
python3 -m pip install -r importer/requirements.txt   # Windows: py -3 -m pip install -r importer/requirements.txt
npm run importer:build
npm run dev
npm run tauri:dev
```

`npm run dev` starts the Vite frontend only. `npm run tauri:dev` launches the
desktop application.
Rebuild the importer sidecar with `npm run importer:build` after changing its
Python source. The desktop app uses this packaged executable, not system Python.
For uncompressed XML, the importer accepts the standard MusicXML 4.0 partwise
DOCTYPE and rejects other document type or entity declarations.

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
