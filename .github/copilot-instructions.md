# Copilot Instructions

## PROJECT IDENTITY

- Application: Pickle Waterfall's NES Music Editor.
- Cross-platform desktop application for Windows, macOS, and Linux.
- Initial target: NES Rhythm Game.
- Future compatibility must support other NES games.
- This editor repository and NES game repositories remain independent.

## DOCUMENTATION AUTHORITY

- Read relevant specifications before implementation.
- `docs/LEVEL-FORMAT.md` governs exported data.
- `docs/EDITOR-FUNCTIONAL-SPEC.md` governs user behavior.
- `docs/TECHNICAL-ARCHITECTURE.md` governs implementation.
- `docs/rhythm-game-docs/` provides compatibility requirements for timing,
  audio, and projectiles.
- Do not confuse implemented functionality with proposed or deferred features.
- Report contradictions instead of inventing decisions.

## TECHNOLOGY STACK

- Tauri 2.
- React.
- TypeScript with strict mode.
- Vite.
- Rust for native application services.
- Python/music21 for the future bundled MusicXML sidecar.
- NES APU emulation for future authentic audio preview.

## DEVELOPMENT PRINCIPLES

- Implement one documented roadmap phase at a time.
- Preserve working functionality with small, focused changes.
- Keep domain logic separate from React components.
- Use strict TypeScript and deterministic functions.
- Avoid unnecessary dependencies.
- Preserve cross-platform compatibility.
- Never silently change musical timing or gameplay rules.
- Do not implement deferred features without authorization.

## MUSICAL DATA

- Use 96 ticks per quarter note.
- Represent musical positions as integer ticks.
- Use exactly one fixed tempo per composition.
- Do not support runtime tempo changes.
- Imported musical notes are read-only.
- NES Music and NES Rhythm Game Level exports are separate.
- Export formats are independent of cartridge mappers.

## TESTING

- Add focused tests for implemented behavior.
- Run type checking, linting, automated tests, frontend builds, and Rust checks.
- Verify Tauri builds and preserve cross-platform compatibility.
- Do not weaken tests to make builds pass.
- Report tests that could not be run.

## DOCUMENTATION

- Update implementation status after completed phases.
- Record significant technical decisions.
- Keep documentation synchronized with actual behavior.
- Do not mechanically rewrite unrelated specifications.

## SCOPE CONTROL

- Do not implement later roadmap phases automatically.
- Do not add presentation features, FX, DPCM, graphics editing, or plugin
  architecture.
- Do not modify the NES Rhythm Game repository.
