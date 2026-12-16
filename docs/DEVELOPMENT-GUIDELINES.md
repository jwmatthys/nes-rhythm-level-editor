# Development Guidelines

## Authority

Read `LEVEL-FORMAT.md`, `EDITOR-FUNCTIONAL-SPEC.md`, and
`TECHNICAL-ARCHITECTURE.md` before implementation. Documentation in
`rhythm-game-docs/` is compatibility reference material, not a specification
for implementing the NES game inside this repository.

## Browser-first workflow

- Prefer `npm run dev` for iterative frontend and domain development and keep
  Vite running to use HMR.
- Test browser-compatible behavior in the browser.
- Run focused TypeScript, lint, and unit checks during iteration.
- Run the full test suite before completing a phase.
- Use `npm run tauri:dev` for native filesystem, sidecar, and desktop behavior.
- Build the complete Tauri application only when native or packaging changes
  require it.
- Use GitHub Actions for cross-platform build verification.
- Browser success does not establish desktop or cross-platform success.

## Importer workflow

```sh
python3 -m pip install -r importer/requirements.txt
cd importer && python3 -m pytest -q
npm run importer:build
npm run tauri:dev
```

Develop importer behavior with Python tests and direct CLI execution. Use
Tauri development mode only for native integration.

## Final commands

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
npm run tauri:build
```

Do not require system Python or cc65 at runtime. Cross-platform packaging
requires corresponding GitHub Actions verification.
