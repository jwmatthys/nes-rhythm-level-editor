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

Deferred at the end of Phase 2:

- Piano-roll and timeline rendering.
- Projectile editing and validation.
- Project persistence and reimport.
- NES APU preview.
- JSON exports and playable ROM preview.
- Presentation features, FX, DPCM, graphics editing, and plugins.

The application and game repositories remain independent.

## Phase 3 — MusicXML Importer

Status: implemented and locally tested; native Tauri import is manually
verified on macOS Apple Silicon, while Windows, macOS Intel, and Linux
packaging remain unverified.

Implemented:

- Isolated Python importer under `importer/`.
- Pinned music21, PyInstaller, and pytest dependencies.
- Version 1 JSON request/response protocol.
- XML/MXL size, archive-path, entity, and decompression safeguards; the standard
  MusicXML 4.0 partwise DOCTYPE is removed before parsing.
- Repeat expansion, tie consolidation, changing meters, triplets, pitch
  validation, stable part identifiers, and 96-PPQ normalization.
- Seven-tick gaps between adjacent repeated notes and half-duration staccato
  imports; preview treats rests that collapse to zero frames as adjacent notes.
- Tauri shell integration and target-specific sidecar configuration.
- TypeScript response parsing and Phase 2 normalized-score validation.
- Python and Vitest importer tests.

Verified locally:

- 14 Python importer tests passed.
- The packaged macOS Apple Silicon sidecar built and directly imported the
  changing-meter fixture using protocol version 1.
- The importer response is parsed and validated by the frontend wrapper.
- Native Tauri file-picker imports of both compressed `.mxl` and uncompressed
  `.musicxml` compositions succeeded and opened in the editor.

Not yet verified:

- Windows, macOS Intel, and Linux sidecars.
- Cross-platform GitHub Actions packaging jobs.

Deferred at the end of Phase 3:

- All roadmap phases after Phase 4.

## Phase 4 — Read-Only Editor Workspace

Status: complete; automated and browser-preview checks pass, and native
MusicXML import was manually verified on macOS Apple Silicon.

Implemented:

- MusicXML/MXL welcome and import flow using the native Tauri dialog plugin.
- Rust minimum version raised to 1.94 to meet the dialog plugin requirement.
- Five ordered lanes with shared tick/pixel mapping, meter-aware ruler,
  read-only notes, and a manually positioned static playhead.
- Part-to-channel assignment and in-memory tempo, instrument, volume, mute,
  and solo controls.
- Timeline zoom, horizontal scrolling, and a clearly labeled browser-only
  normalized-score fixture.
- Scoped Tauri sidecar execution permission and standard MusicXML 4.0
  partwise DOCTYPE handling.

Verified locally:

- 55 TypeScript/Vitest tests passed, including workspace and timeline behavior.
- TypeScript checking, lint, production frontend build, Rust check, and all
  14 Python importer tests passed.
- The Vite browser preview rendered the fixture workspace and zoom interaction.
- `tauri:dev` compiled and launched on macOS; the packaged importer was run
  directly against a MusicXML fixture.
- The macOS Apple Silicon Tauri bundle built successfully.
- Native Tauri file-picker imports of compressed `.mxl` and uncompressed
  `.musicxml` files succeeded; both compositions opened in the editor.

Not yet verified:

- Windows, macOS Intel, and Linux builds; cross-platform CI remains authoritative.

Deferred at the end of Phase 4:

- Playback, audio preview, note editing, project persistence, and all later
  roadmap features.

## Phase 5 — Projectile Editing

Status: tentatively complete; the main projectile-editing implementation is
finished and the interface has been reviewed and refined by the user.

Implemented:

- In-memory projectile placement, color, trajectory, and speed editing;
  selection, movement, deletion, and immediate scheduling diagnostics.
- Versioned projectile clipboard data with Tauri clipboard integration and a
  browser clipboard fallback; bounded transactional undo and redo.
- Compact downward-pointing markers, borderless when unselected and outlined
  with a thin white border when selected; theme-aware trajectory indicators.
- An eight-segment radial trajectory and speed menu, accessible by right-click
  or macOS Command-click, with no Delete command. An outside click dismisses
  the menu without activating the underlying control.
- Undoable deletion of a projectile or selected group by dragging vertically
  off the lane; centered warning exclamation marks and dismissible capacity
  warnings anchored near the first affected projectile.
- Aligned timeline lanes, a proportional rounded scrollbar, and zoom bounded
  by a full-song view.
- Snapping to 48 ticks, including a projectile arriving exactly at the
  composition end, as explicitly chosen for this phase.
- A single click on empty space places a projectile even with an existing
  selection; Escape clears selection when no gesture or menu is active.

User-reviewed:

- The projectile interface and its subsequent interaction refinements.

Verified locally:

- TypeScript checking, lint, 98 Vitest tests, and the frontend production
  build passed after the latest Phase 5 refinements. The earlier Phase 5 Rust
  check also passed.
- Browser-preview checks covered placement, editing, movement, deletion,
  warnings, selector dismissal, scrolling, zoom, and the hover indicator.
  Clipboard interaction tests use mocked clipboard adapters.
- `tauri:dev` compiled and launched, and the Tauri app and DMG bundled
  successfully on macOS Apple Silicon with the clipboard plugin registered.

Not yet verified:

- Native clipboard operation and complete native keyboard/focus behavior were
  not verified end-to-end in the Phase 5 implementation session.
- Complete cross-platform desktop interaction verification.
- The trajectory-distance mapping's game parity remains unconfirmed, as noted
  in Phase 2.

Deferred:

- Playback, audio preview, note editing, project persistence, exports, and
  later roadmap features.

## Phase 6 — Project Persistence

Status: **complete**. Phases 7A through 7G are implemented. Pause/Resume
and cross-platform desktop audio acceptance remain.

Completed subphases:

- 6A — Native Project Persistence.
- 6B — Editor Session Integration.
- 6C — Save/Open Workflow.
- 6D — Autosave and Crash Recovery.
- 6E — Recent Projects.
- 6F — Project Information.

Implemented:

- A ZIP container library supporting version 2 identities and version 1
  compatibility, with structural validation and original MusicXML or MXL
  byte preservation.
- A typed project-file service and native, scope-checked binary read/write
  commands. Writes use same-directory temporary files and atomic replacement;
  Unix directory synchronization failures are reported separately after replacement.
- Container tests covering round trips, integrity and malformed archives.
- Phase 6B session integration connects the active editor state and view to
  the existing project container and file service.
  Restores validate before replacement and reset selection and history.
- Phase 6C adds Open, Save, Save As, Cmd/Ctrl+S, a native File menu, project
  status, and unsaved-change protection for project replacement and window
  close. File > Quit and the macOS application Quit menu use the same protection.
  Save As requires a distinct `.pwnme` path. Its path comparison conservatively
  treats case-only differences as identical on case-sensitive filesystems.
- Opening and importing validate a candidate before replacing the current
  session. The Save, Discard Changes, and Cancel prompt preserves the active
  project if saving fails or is cancelled. Operations are serialized and
  recheck the active revision after asynchronous work.
- Import reads the dialog-authorized source once, stages those exact bytes for
  the sidecar, and retains them in the project session. Imported projects use
  `Untitled`, `Unknown`, and `easy` as initial metadata placeholders.
- Revision and saved-content tracking handles undo/redo, view and preview
  settings, failed saves, and edits made while a save is in flight. Paths are
  held outside the serialized project.
- The initial release has one active project in one editor window;
  multi-window project management and cross-window audio coordination are
  deferred. The separate Phase 9 playable preview window remains planned.

Verified locally:

- TypeScript checking, lint, 153 Vitest tests, and the frontend build passed.
- Eleven Rust tests and `cargo check` passed on macOS, including native
  filesystem and mocked-Tauri IPC tests for scoped source reads, temporary
  staging, binary transfer, replacement, and failed-write cleanup.
- The macOS Apple Silicon Tauri application and DMG built successfully; the
  packaged importer also parsed a MusicXML fixture in a direct process test.
- Interactive macOS checks exercised import, saving and reopening after
  moving a copied source file, corrupt-file rejection, native menu Open and
  Save As, Cmd+S, and unsaved-change prompts for window close and Cmd+Q.
  Complete native acceptance, including all prompt choices and operating
  system shutdown paths, has not been performed.
- Windows and Linux behavior remains unverified.

External project-file change detection is intentionally deferred beyond the
initial release. The single-project, single-window workflow does not justify
monitoring and conflict-resolution complexity under current requirements.
External modifications are not automatically detected, and a later Save may
overwrite changes made since opening the file. Users should avoid editing the
same project simultaneously in multiple applications. Validation, atomic
saving, unsaved-change protection, and recovery remain in place.

Phase 6 closure verification: typecheck, lint, 182 frontend tests, frontend
build, 25 Rust tests, and `cargo check` passed on macOS. No new native manual
acceptance testing or Tauri rebuild was performed for this documentation task.

Phase 6D — Autosave and Crash Recovery: **implemented**. Version 2 project
containers carry a stable UUID across Save, Save As, and reopening. Version 1
projects require an upgraded copy before editing; the original is not rewritten.
Recovery uses a 30-second persistent-edit debounce, scoped application-data
storage, atomic replacement with rollback, and revision-aware save cleanup.
There is one committed snapshot per project, without a global project limit,
historical versions, or age- or quota-based eviction. Startup offers Recover
or Discard Recovery; closing without choosing preserves data. Recovered projects
are dirty and require Save As. When recovering several projects, the previous
one must be saved before recovering another. Discarding ordinary unsaved edits
conservatively retains their recovery snapshot.

Single-instance activation is best effort; a separate exclusive storage lock
prevents competing recovery writers. If ownership or storage is unavailable,
the editor warns without blocking normal editing. Replacement requires
filesystem hard-link support; Windows directory synchronization is unavailable.
See the architecture for durability and backup limitations.

On macOS, an isolated Tauri application imported a MusicXML fixture, autosaved
an edit, was force-quit, and restored the edit as dirty after relaunch. Save As
created a project with identical source bytes and removed the covered recovery.
Type checking, lint, 174 frontend tests, the frontend build, 23 Rust tests,
and `cargo check` passed. The isolated macOS app bundle build reused the
existing importer binary; the default importer build and DMG were not run.
Native multiple-
candidate and Discard Recovery workflows and second-launch activation were
not interactively verified; Windows and Linux remain unverified. Automated
tests cover recovery choices, concurrent writes, storage locking, and a
force-terminated child process.

Browser fixtures have no original source and cannot be saved as projects.
An interrupted process may leave an import staging file in the temporary
directory; crash cleanup is not implemented. Concurrent writers and external
file changes are not detected. Windows replacement and directory durability
remain subject to the limitations described in the architecture.

Phase 6E — Recent Projects: **complete**. It uses a versioned, application-local
`recent-projects.json` path registry separate from recovery. The native File
menu displays up to ten entries, newest first, with parent paths. Successful
opens and saves update the list; legacy upgrades register only their copies,
and recovered projects register after Save As. Missing or inaccessible files
offer removal, while clearing the registry leaves project and recovery files
untouched. Registry failures produce a nonblocking warning.

Type checking, lint, 178 frontend tests, the frontend build, 25 Rust tests,
`cargo check`, and the macOS Tauri application and DMG build passed.
An isolated macOS application verified native menu updates, ordering, restart
persistence, reopening an entry, and clearing the list without deleting the two
test project files. Native missing-file and unsaved-change acceptance were not
completed; Windows and Linux remain unverified.

Phase 6F — Project Information: **complete**. The native File menu and
composition title open a modal metadata editor. Valid submissions trim required
names and apply all fields as one undoable change; unchanged or cancelled
drafts do not change the project. Metadata uses the existing persistence and
autosave paths, and the window title follows the composition and dirty state.
The dialog's editing limits are documented in the functional specification.

Type checking, lint, 182 frontend tests, the frontend build, 25 Rust tests,
`cargo check`, and the macOS Tauri application and DMG build passed. An
isolated macOS app imported a MusicXML fixture and opened the dialog from the
native menu with the expected initial values and focus. Desktop-control
authorization was interrupted before the remaining native acceptance steps;
Windows and Linux interaction remain unverified.

MusicXML reimport is explicitly deferred beyond Phase 6 and the initial
release. The previously added standalone reconciliation helper remains
unintegrated. The container retains the original source for future use.

## Phase 7B — Production Audio Compilation and Scheduling

Status: **complete**. This subphase implements the audio engine foundation
without UI or transport integration.

Implemented:

- Pinned JSNES 3.1.0 adapter that initializes without a ROM or CPU execution,
  advances the NTSC APU by absolute frame time, captures continuous PCM, and
  gates channels before nonlinear mixing.
- Deterministic conversion from validated normalized notes to absolute NES
  frame events and APU register batches, including retriggers, noise bursts,
  collisions, timer-range checks, and structured diagnostics.
- Continuous stereo PCM generation across frame-aligned blocks, with reset
  and disposal support.
- Injected Web Audio scheduling with contiguous sample-count timing, bounded
  rolling buffers, lifecycle cleanup, cancellation, and explicit underrun,
  context-state, and audio-graph errors.
- Focused compiler, PCM, and scheduler tests.

Not included:

- Play/Pause/Stop controls, playhead movement, seeking, or mid-note state
  reconstruction.
- UI connection for Mute/Solo, master volume, or project-session ownership.
- Changes to persisted preview settings or project format.
- AudioWorklet output or native desktop acceptance testing.

The transport and Mute/Solo integration were completed in Phases 7C and 7E.
Historical project Mute/Solo values remain readable but are ignored on restore
and saved with both flags off.

## Phase 7C — Basic Play/Stop Transport Integration

Status: **implemented**. Automated verification and native builds have passed.
The user manually confirmed Phase 7C audible output, Play/Stop, mid-note
startup, completion, and playhead restoration, and subsequently confirmed
Phases 7A–7E manually.

Implemented:

- A dedicated transport controller snapshots and compiles the active score,
  creates/resumes Web Audio only on Play, and uses the AudioContext's actual
  sample rate.
- Playback starts at the current playhead. The frame-relative compiler
  restarts sustained notes at frame zero with their original ending time and
  schedules only the remaining composition, including trailing rests.
- The displayed playhead derives from `AudioContext.currentTime`, scheduled
  start time, and the fixed tempo. Stop, completion, startup failure, and
  underrun restore the original starting tick.
- Stop cancels queued buffers and stale callbacks. Project replacement and
  workspace/window teardown dispose the playback controller and audio context.
- Playback position is transient: it does not affect project fingerprints,
  dirty state, undo/redo, or recovery. Historical project playhead values are
  ignored on restore and retained as zero on save for container compatibility.
- Play/Stop controls and nonblocking playback notices are connected to the
  editor. No Pause/Resume, active seeking, Mute/Solo audio integration, master
  volume, or full editing lock was added.
- Focused compiler, scheduler, controller, project-session, recovery, and
  React integration tests.

Verified locally:

- TypeScript checking, lint, all 230 frontend tests, the production frontend
  build, 18 isolated JSNES APU prototype tests, and `cargo check` passed.
- The macOS Apple Silicon Tauri application and DMG bundles built successfully.
- `tauri:dev` compiled and launched the editor.

Remaining:

- Phase 7D active seeking, Phase 7E Mute/Solo, Phase 7F master volume, and
  Phase 7G editing locks are implemented below. Pause/Resume remains deferred.

## Phase 7D — Seeking During Playback

Status: **implemented**. Automated verification and the macOS Apple Silicon
Tauri application/DMG build passed. The user subsequently confirmed Phase 7D
manually; cross-platform playback acceptance remains unverified.

Implemented:

- Clicking the timeline ruler while playing immediately replaces the queued
  stream and continues from the selected, clamped integer tick. While stopped,
  ruler clicks retain the existing transient-playhead behavior.
- The controller reuses the active AudioContext, invalidates the old
  generation, cancels and disposes queued audio, and recompiles from the
  destination without advancing through earlier APU state.
- Sustained pulse and triangle notes, plus active noise bursts, receive fresh
  attacks at the destination and retain their original note-off/burst
  termination frames. Future notes retain independently projected absolute
  timing; rests remain silent.
- The selected tick and scheduler start time establish a new audio-clock
  origin. The original tick captured by Play remains the restoration point
  after Stop, completion, or an error, regardless of repeated seeks.
- Every new playback stream ramps from silence to full output over 20 ms using
  one gain node shared by its buffers, avoiding per-buffer volume dips.
- Rapid active seeks replace each other synchronously. Seeks during initial
  AudioContext resume update the pending destination; stale sources, timers,
  completion events, and animation callbacks cannot revive older streams.
- Seeking does not alter project fingerprints, dirty state, Undo/Redo,
  recovery snapshots, or exported data.
- Focused compiler, transport lifecycle, and React ruler integration tests
  cover boundaries, sustained notes, noise retriggers, rapid seeks,
  cancellation, reanchoring, restoration, and errors.

Verified locally:

- `npm run typecheck`, `npm run lint`, and `npm run build` passed.
- `npm test` passed all 246 tests across 25 files; the isolated JSNES APU
  prototype passed all 18 tests.
- `cargo check --manifest-path src-tauri/Cargo.toml` passed.
- `npm run tauri:build` produced the macOS Apple Silicon application and DMG.
- `tauri:dev` compiled and launched. No manual interaction or listening check
  for active seeking was performed.

Remaining:

- Cross-platform playback acceptance remains for CI and platform testing.
- Phases 7E through 7G are implemented below. Pause/Resume remains deferred.

## Phase 7E — Live Mute/Solo Integration

Status: **implemented**. Automated verification passed, and the user confirmed
that live Mute/Solo works during playback.

Implemented:

- A deterministic resolver applies explicit Mute before Solo across the four
  NES channels. On each track, enabling Mute clears Solo and enabling Solo
  clears Mute.
- The APU adapter's existing pre-mixer gates are driven before PCM generation.
- Effective Mute/Solo changes replace the active stream at the
  AudioContext-derived tick, reusing the AudioContext and preserving the
  original Play start for Stop and completion. Startup changes are applied
  before the first stream is generated, and unchanged audible-channel sets do
  not rebuild.
- Active notes are reconstructed with their original ending frames, and each
  replacement uses the existing 20 ms stream fade-in. Because the APU is
  rebuilt as a whole, unaffected sustained channels also receive fresh attacks.
- Mute/Solo flags do not affect dirty fingerprints, revisions, Undo/Redo,
  manual saves, or recovery. New saves write both flags off; historical values
  are accepted and ignored on restore without changing the container format.
- Focused resolver, APU gating, playback lifecycle, React control, project
  persistence, and recovery tests cover the behavior and compatibility cases.

Verified locally:

- `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` passed;
  the frontend suite passed all 257 tests across 26 files.
- The isolated JSNES APU prototype passed all 18 tests.
- `cargo check --manifest-path src-tauri/Cargo.toml` passed.
- `npm run tauri:build` produced the macOS Apple Silicon application and DMG.

The user confirmed live Mute/Solo during playback.
The user has since confirmed Phases 7A–7E manually.

## Phase 7F — Master Volume

Status: **implemented**; desktop interaction and listening verification remain.

- A persistent application-wide integer volume uses a separate post-fade
  master gain with 20 ms smoothing. Volume changes do not replace streams,
  affect timing, or change project data.
- The transport's ascending-ramp button opens a same-width vertical slider
  over the button and downward over the editor. Hover, pointer dragging,
  keyboard operation, and accessible percentage values are supported.
- The synchronous WebView preference is validated and debounced writes are
  flushed at page hide and application close. Storage failures are reported.
- Browser interaction checks and automated tests exercise volume, transport
  isolation, project transitions, persistence, and input handling.

Verification:

- `npm run typecheck`, `npm run lint`, `npm test` (296 tests),
  `npm run build`, the JSNES experiment tests (18), and
  `cargo check --manifest-path src-tauri/Cargo.toml` passed.
- `npm run tauri:build` produced the macOS Apple Silicon application and DMG.
  The application launched; desktop interaction was blocked by the
  computer-use focus guard. No listening verification was performed.
- Browser checks covered the overlay geometry, hover dismissal, keyboard
  controls, silent-playback timing, and restoring 35% after a reload.
  Native persistence and cross-platform desktop behavior remain unverified.
- After a desktop report of slider overflow and unreliable dragging, the
  popover was changed to render its own inset track and handle pointer
  capture separately from the native keyboard-accessible range input.
  An isolated macOS build passed; native drag verification was blocked by
  the computer-use window-focus guard.

## Phase 7G — Playback Editing Locks

Status: implemented; desktop interaction verification remains.

- The project session derives editing availability from transport state and
  guards persistent actions, saves, and replacements. Pending gestures,
  clipboard reads, and loads are invalidated when playback starts.
- Editing controls and native project/Edit menus are disabled during playback;
  menu dispatch is independently guarded. Project operations in progress prevent
  playback starting, and window close stops playback before its normal
  unsaved-change protection.
- Seeking, Mute/Solo, master volume, inspection, and navigation remain
  available. Playback-time scrolling and zoom use a transient view.

Verification:

- Typecheck, lint, the frontend test suite (305 tests), frontend build,
  isolated JSNES tests (18), and Rust check passed.
- An isolated macOS Apple Silicon application and DMG built with the existing
  importer sidecar; the importer rebuild was skipped to preserve tracked build
  intermediates. The app launched, but the file-picker focus guard prevented
  opening a fixture and completing desktop interaction checks.
- Browser preview showed editing controls disabled during playback and
  available again after natural completion. Native menu behavior, desktop
  listening, and other platforms remain unverified.
