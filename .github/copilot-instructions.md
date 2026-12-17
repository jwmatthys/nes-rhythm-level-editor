# Copilot Instructions

## PROJECT IDENTITY

- Application: Pickle Waterfall's NES Music Level Editor.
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

## Development and Verification Workflow

Prefer rapid iteration using the Vite development server rather than
rebuilding the Tauri desktop application after every change.

### Development Server

- Use `npm run dev` to start the Vite development server.
- Keep the server running during iterative development.
- Use Vite's hot module replacement (HMR) to inspect frontend changes.
- Test UI behavior in the browser whenever the functionality does not
  require Tauri-specific native APIs.
- Use representative fixtures to exercise frontend and domain behavior
  without requiring a packaged desktop application.
- Do not repeatedly restart the development server unnecessarily.

### Incremental Verification

During development, run focused checks appropriate to the changes:

- `npm run typecheck` for TypeScript changes.
- `npm run lint` for code quality.
- `npm test` for domain and application tests.
- `npm run build` when verifying the production frontend.

Prefer targeted tests during iteration, followed by the complete
test suite before declaring a phase complete.

### Tauri Verification

Use `npm run tauri:dev` when testing functionality requiring:

- Native filesystem access.
- Tauri commands or plugins.
- Native dialogs.
- Multi-window behavior.
- Bundled sidecar execution.
- Desktop-specific application behavior.

Use `npm run tauri:build` only when necessary to verify:

- Changes to Rust or Tauri configuration.
- Native dependencies.
- Sidecar packaging.
- Desktop application bundling.
- Installer or release behavior.
- Completion of a milestone requiring desktop verification.

Do not rebuild the complete desktop application after every
frontend or domain change.

### Browser and Desktop Parity

Keep domain logic independent of the browser and Tauri runtime.

Browser testing is appropriate for frontend behavior, but it does
not establish that native desktop functionality works.

Do not claim desktop functionality has been verified solely because
it works in the Vite development server.

### Final Verification

Before completing an implementation phase:

1. Run TypeScript checking, linting, and the full test suite.
2. Run the frontend production build.
3. Run Rust checks if native code or configuration changed.
4. Run a Tauri desktop build when required by the phase or changes.
5. Report which checks passed and which were not performed.
6. Leave cross-platform build verification to GitHub Actions.

Preserve the existing CI workflow, which builds the application
on Windows, macOS, and Linux.

The objective is fast, incremental development without sacrificing
verification or cross-platform compatibility.