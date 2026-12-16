# Development Guidelines

## Authority

Read `LEVEL-FORMAT.md`, `EDITOR-FUNCTIONAL-SPEC.md`, and
`TECHNICAL-ARCHITECTURE.md` before implementation. Documentation in
`rhythm-game-docs/` is compatibility reference material, not a specification
for the editor to implement the NES game.

## Workflow

- Implement one architecture roadmap phase at a time.
- Preserve existing working behavior.
- Prefer small, reviewable changes.
- Keep React presentation separate from domain logic.
- Use strict TypeScript and deterministic functions.
- Add tests for implemented behavior.

## Required commands

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
npm run tauri:build
```

Do not require Python/music21 or cc65 for Phase 1. The future sidecar and NES
preview boundaries must remain cross-platform and must not copy the NES game
source into this repository.
