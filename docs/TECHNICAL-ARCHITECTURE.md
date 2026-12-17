# Pickle Waterfall's NES Music Level Editor
## Technical Architecture Specification

**Version:** 0.1 Draft
**Status:** Proposed architecture
**Application:** Pickle Waterfall's NES Music Level Editor
**Initial target:** NES Rhythm Game
**Platforms:** Windows, macOS, Linux

---

## 1. Purpose

This document defines the technical architecture of Pickle Waterfall's
NES Music Level Editor.

It complements:

- LEVEL-FORMAT.md
- EDITOR-FUNCTIONAL-SPEC.md

Those documents define the data contracts and user-facing behavior.
This document defines how the application implements them.

The editor must:

1. Import MusicXML reliably.
2. Normalize music into a deterministic internal representation.
3. Display four read-only NES music tracks.
4. Support interactive projectile authoring.
5. Provide authentic NES audio playback.
6. Validate gameplay constraints immediately.
7. Save self-contained projects.
8. Export reusable, versioned JSON.
9. Compile and launch playable NES previews.
10. Build and distribute on Windows, macOS, and Linux.

The application must remain independent of any particular NES game's
runtime implementation.

---

## 2. Architectural Principles

### 2.1 Separation of responsibilities

The application consists of distinct subsystems:

- Desktop application shell.
- User interface.
- Project state and persistence.
- MusicXML importer.
- Musical data normalization.
- Timeline and projectile editing.
- Validation.
- NES audio preview.
- Export serialization.
- Playable ROM preview integration.

Each subsystem should have a documented interface.

### 2.2 Musical data is authoritative

All musical positions are represented using integer ticks.

The internal resolution is:

96 ticks per quarter note.

Pixel positions, audio playback times, and NES frame timestamps are
derived representations.

They must not replace musical ticks as the authoritative data.

### 2.3 Immutable imported music

Imported notes are immutable within the editor.

Users may modify:

- NES channel assignments.
- Track-wide instrument settings.
- Projectile events.
- Project metadata.
- Editor preferences.

Users may not modify imported note pitches, onsets, or durations.

Future MusicXML reimport replaces the normalized musical source through
an explicit, undoable operation; it is deferred beyond the initial release.

### 2.4 Game independence

The editor exports normalized musical and gameplay data.

It does not directly generate:

- 6502 machine code.
- APU register streams.
- PRG ROM banks.
- CHR ROM banks.
- Cartridge mapper configurations.

Each receiving NES game implements its own import and compilation
pipeline.

### 2.5 Offline operation

All core functionality must work without an internet connection.

This includes:

- MusicXML import.
- Project editing.
- Audio preview.
- Validation.
- Saving.
- JSON export.

Playable ROM previews require a configured local game repository and
its build dependencies.

---

## 3. Technology Stack

### 3.1 Desktop framework

Use Tauri 2.

Responsibilities:

- Native application windows.
- Native file dialogs.
- Filesystem access.
- Application preferences.
- Process management.
- Bundled importer execution.
- Clipboard integration.
- Application packaging.

Use Rust for native application services.

### 3.2 Frontend

Use:

- React.
- TypeScript.
- Vite.

TypeScript strict mode must be enabled.

Prefer functional React components and explicit state models.

Avoid unnecessary framework dependencies.

### 3.3 MusicXML importer

Use Python and music21.

The Python runtime and required dependencies must be bundled with the
application.

Users must not need to install Python separately.

The importer must operate offline.

### 3.4 NES audio emulation

Use an established NES APU emulation implementation.

JSNES is the initial candidate because the existing NES Rhythm Game
already uses it for automated testing and browser preview.

The immediate editor audio preview must not require a complete NES ROM.

The audio implementation must be isolated behind an interface so that
the underlying emulator can be replaced if necessary.

### 3.5 Data serialization

Use JSON for:

- Normalized importer output.
- Internal interchange interfaces.
- NES Music export.
- NES Rhythm Game Level export.
- Clipboard projectile data.

Use versioned schemas.

The editable project uses a separate self-contained container format.

---

## 4. Repository Organization

Suggested initial structure:

    pickle-waterfall-nes-music-level-editor/
      .github/
        workflows/
          ci.yml
          release.yml
        copilot-instructions.md

      docs/
        LEVEL-FORMAT.md
        EDITOR-FUNCTIONAL-SPEC.md
        TECHNICAL-ARCHITECTURE.md
        DEVELOPMENT-GUIDELINES.md
        IMPLEMENTATION-STATUS.md
        DECISIONS.md

      src/
        app/
        components/
        timeline/
        projectiles/
        audio/
        import/
        validation/
        export/
        state/
        types/
        utils/

      src-tauri/
        src/
        capabilities/
        tauri.conf.json
        Cargo.toml

      importer/
        musicxml/
        tests/
        requirements.lock

      schemas/
        music-v1.schema.json
        rhythm-level-v1.schema.json
        clipboard-v1.schema.json

      fixtures/
        musicxml/
        normalized/
        projectiles/
        exports/

      tests/
        unit/
        integration/
        e2e/

      scripts/
        build-importer/
        verify-packaging/

      package.json
      package-lock.json
      tsconfig.json
      vite.config.ts
      README.md

This is a proposed structure, not a requirement to create every
directory immediately.

Add directories as their corresponding implementation phases begin.

---

## 5. Application Layers

### 5.1 React presentation layer

Responsibilities:

- Rendering the timeline.
- Rendering piano-roll notes.
- Rendering projectile markers.
- Handling pointer and keyboard interactions.
- Displaying validation feedback.
- Displaying playback state.
- Presenting dialogs and menus.

The presentation layer must not implement NES projectile physics
or MusicXML parsing.

### 5.2 Application state layer

Responsibilities:

- Current project state.
- Track assignments.
- Projectile selection.
- Undo/redo.
- Playback state.
- Validation results.
- Editor view state.

State changes must occur through explicit actions.

### 5.3 Domain layer

Responsibilities:

- Musical timing.
- Projectile event operations.
- Staff assignment rules.
- Validation.
- Export normalization.

Domain functions should be deterministic and independently testable.

### 5.4 Native services layer

Implemented through Tauri and Rust.

Responsibilities:

- Project file access.
- Atomic saving.
- Process execution.
- Importer invocation.
- Native dialogs.
- Application preferences.
- Preview build management.

---

## 6. Internal Data Model

### 6.1 Normalized music

The importer produces a representation independent of music21.

Each note contains:

- Stable identifier.
- Source part identifier.
- Absolute onset tick.
- Duration ticks.
- MIDI pitch.

Musical timing uses integer values exclusively.

### 6.2 Imported parts

Each imported part contains:

- Stable identifier.
- Display name.
- Ordered normalized notes.
- Source metadata.

The initial importer requires one staff per MusicXML part.

### 6.3 Channel assignments

The project maintains four fixed channel assignments:

- Pulse 1.
- Pulse 2.
- Triangle.
- Noise.

Each assignment references an imported part identifier or None.

The same imported part cannot be assigned to multiple channels.

### 6.4 Projectile events

Each projectile contains:

- Stable identifier.
- Arrival tick.
- Color.
- Trajectory.
- Speed.

Projectile events are independent of the imported notes.

### 6.5 Project state

Project state includes:

- Embedded MusicXML.
- Normalized music.
- Channel assignments.
- Track-wide instrument settings.
- Projectile events.
- Metadata.
- Selected tempo.
- Editor view state.
- Preview settings, with Mute/Solo state transient.

Undo history is maintained separately from serialized project content.
The playhead is transient: historical `view.playheadTick` values are accepted
for compatibility but ignored on restore and written as zero. Historical
Mute/Solo fields are ignored on restore and written off on save.

---

## 7. MusicXML Import Architecture

### 7.1 Importer boundary

The Python importer must be an isolated executable component.

Input:

- MusicXML file.
- Import options.
- Import protocol version.

Output:

- Normalized musical JSON.
- Structured validation diagnostics.

The React interface must not depend on music21 objects.

### 7.2 Bundled Python

Package the importer as a platform-specific sidecar executable.

The sidecar must include:

- Python runtime.
- music21.
- Required Python dependencies.
- Importer implementation.

The application must not invoke an arbitrary system Python installation.

### 7.3 Importer packaging

Evaluate PyInstaller as the initial packaging mechanism.

The build process must produce compatible executables for:

- Windows.
- macOS Apple Silicon.
- macOS Intel.
- Linux.

The final packaging method must be validated on each target platform.

### 7.4 Import protocol

Use a versioned JSON request/response protocol.

For example:

    {
      "protocolVersion": 1,
      "operation": "importMusicXML",
      "inputPath": "/path/to/score.musicxml"
    }

The importer returns either:

- Successful normalized musical data.
- A consolidated list of validation errors.

Use standard output for machine-readable results.

Use standard error for diagnostics.

Do not mix logging text with JSON output.

### 7.5 Import validation

Validate:

- MusicXML structure.
- One staff per part.
- Monophony.
- Supported pitches.
- Supported rhythmic subdivisions.
- Supported time signatures.
- Repeat expansion.
- Tie consistency.
- Unsupported microtones.

Validation must collect multiple errors where practical.

### 7.6 Repeat expansion

Expand supported repeats before producing the final musical timeline.

Preserve:

- Expanded measure order.
- Absolute musical positions.
- Source measure references.
- Part identity.

The normalized output must represent the actual playback order.

### 7.7 Tie handling

Combine tied notes of the same pitch into one sustained event.

Reject malformed or ambiguous ties.

Slurs are ignored.

After tie consolidation, shorten an ordinary note by seven ticks, retaining at
least one tick, only if the next note is the same pitch and starts exactly
at its notated end. Preserve durations before different pitches, existing
rests and at the end of the part. A staccato mark on the final segment
halves that segment's duration, rounded up to an integer tick, without
shortening the preceding tied segments or applying the ordinary gap.
Ignore staccato marks on earlier segments. Keep notated onsets and composition
duration, and validate overlaps before shortening. The configured noise burst
length remains authoritative for noise playback.

### 7.8 Tempo

On initial import:

- Read the initial MusicXML tempo.
- Round to the nearest permitted multiple of 30 BPM.
- Default to 120 BPM when absent.

The editor's selected tempo becomes authoritative afterward.

Reimporting MusicXML must not overwrite that setting.

### 7.9 Import security

Treat MusicXML as untrusted input.

Requirements:

- Limit input file size.
- Limit decompressed MXL size.
- Reject unsafe archive paths.
- Prevent XML external-entity access.
- Avoid network retrieval.
- Limit parser resource consumption.
- Handle malformed files without crashing the application.

The importer must not execute commands embedded in imported content.

---

## 8. Timeline Rendering Architecture

### 8.1 Rendering strategy

Use a shared timeline coordinate system.

All tracks must derive horizontal positions from the same mapping:

    x = (tick - viewportStartTick) * pixelsPerTick

The inverse mapping converts pointer positions into musical ticks.

### 8.2 Rendering technology

Use SVG or Canvas for the timeline rendering surface.

React should manage controls and application state.

The renderer should avoid creating an excessive number of DOM nodes
for long compositions.

The implementation should support visible-range rendering.

### 8.3 Shared viewport

Maintain one shared horizontal viewport containing:

- Scroll position.
- Zoom level.
- Visible tick range.
- Playhead position.

All five tracks use this viewport.

### 8.4 Vertical layout

Each musical track maintains an independent pitch origin. All music tracks
share pitch-row spacing, fitted to the widest assigned range.

Track heights are fixed initially.

The projectile track is shorter.

### 8.5 Grid generation

Generate measure boundaries from the expanded time-signature map.

Generate:

- Downbeats.
- Quarter-note beats.
- Eighth-note subdivisions.

Do not assume constant measure length.

### 8.6 Zoom

Maintain continuous horizontal zoom.

Clamp the minimum scale to the viewport width divided by composition
duration, including after viewport resizing.

Wheel zoom preserves the musical tick beneath the pointer where scroll
bounds permit.

Button zoom uses the playhead or viewport center.

Zoom is a persisted editor view setting; it must not modify musical or
gameplay data.

### 8.7 Scrolling

Mouse-wheel input scrolls horizontally.

All tracks remain aligned.

Playback scrolling begins when the playhead approaches the right edge.

### 8.8 Rendering performance

Render only visible musical events where practical.

Avoid recalculating the complete score layout on every animation frame.

Cache derived geometry when appropriate.

Do not store pixel coordinates as authoritative event data.

---

## 9. Projectile Editing Architecture

### 9.1 Immutable update operations

Projectile editing should use explicit domain operations.

Examples:

- Create projectile.
- Delete projectile.
- Toggle color.
- Change trajectory.
- Change speed.
- Move projectile.
- Move group.
- Paste group.

Each operation returns a new valid project-editing state.

### 9.2 Snapping

All projectile arrival positions snap to multiples of 48 ticks.

Snapping is always enabled.

### 9.3 Unique arrivals

The editing model must maintain at most one projectile per arrival tick.

Pasting or moving projectiles into occupied positions replaces the
existing projectile where specified by the functional contract.

### 9.4 Selection

Maintain selected projectile identifiers separately from projectile data.

Support:

- Single selection.
- Shift selection.
- Rectangular selection.
- Select all.

### 9.5 Group operations

Group moves preserve relative musical spacing.

The operation must be atomic.

Partial group movement is not permitted.

### 9.6 Downbeat navigation

Use the imported measure-boundary map.

Shift+Left and Shift+Right navigate actual measure downbeats.

Occupied downbeats trigger directional searches for available
eighth-note positions.

Changing meters must not break navigation.

---

## 10. Undo and Redo Architecture

### 10.1 Command transactions

Represent editing operations as undoable transactions.

Each transaction records sufficient information to restore the
previous state.

### 10.2 Atomic operations

The following count as one transaction:

- Completed drag.
- Group paste.
- Group deletion.
- Group movement.
- MusicXML reimport (future enhancement).

### 10.3 History

Maintain an undo history for the active project; replacing the project starts
a fresh history.

Autosave must not clear undo history.

### 10.4 Validation

Undo and redo trigger validation updates.

### 10.5 Persistence

Undo history need not be serialized in the initial project format.

The current editing session must retain it.

---

## 11. Projectile Validation Engine

### 11.1 Shared rules

The editor's projectile validator must implement the same scheduling
rules as the NES Rhythm Game compiler.

The rules include:

- Exact NTSC tick-to-frame conversion.
- Projectile travel duration.
- Spawn-after-movement ordering.
- Conservative projectile lifetime.
- Eight-projectile capacity.
- Unique arrival frames.
- Supported spawn density.

### 11.2 Pure validation functions

Validation should be implemented as deterministic functions of:

- Tempo.
- Projectile list.
- Musical duration.
- Game compatibility profile.

No renderer state should affect validation.

### 11.3 Immediate validation

Revalidate after every scheduling-affecting edit.

For ordinary edits, recomputation may initially inspect the complete
projectile list.

Optimize incrementally only if profiling demonstrates a need.

### 11.4 Occupancy calculation

Use exact frame intervals.

Assume every projectile:

- Successfully enters the hull.
- Is not intercepted.
- Continues until its final inner-hull collision.

Evaluate occupancy using the same movement and slot-reuse ordering as
the NES compiler.

### 11.5 Validation results

Return structured diagnostics containing:

- Error code.
- Severity.
- Human-readable message.
- Affected projectile identifiers.
- Affected musical interval.
- Relevant frame interval where applicable.

### 11.6 Presentation

The React interface renders validation results as:

- Marker outlines.
- Timeline interval highlights.
- Inline warning messages.

Validation logic must not be embedded in UI components.

### 11.7 Export blocking

Blocking errors prevent the relevant export profile.

Music-only export ignores projectile-specific errors.

---

## 12. NES Audio Preview Architecture

### 12.1 Requirements

The editor must provide authentic NES APU audio without compiling
a complete NES ROM.

Supported channels:

- Pulse 1.
- Pulse 2.
- Triangle.
- Noise.

### 12.2 Emulator abstraction

Define an audio engine interface supporting:

- Initialize.
- Load arrangement.
- Play.
- Pause.
- Stop.
- Seek.
- Set master volume.
- Set track mute.
- Set track solo.
- Update instrument settings.
- Dispose.

The UI must not depend directly on JSNES internals.

Phase 7C provides Play/Stop over the Phase 7B compilation, PCM generation,
JSNES adapter, and Web Audio scheduling layers. Phase 7D extends the same
controller with active ruler seeking. Phase 7E adds transient Mute/Solo
controls through the existing pre-mixer gate. Phase 7F adds post-mixer master
volume. Pause remains deferred.

### 12.3 APU emulation

Use the pinned JSNES 3.1.0 APU implementation without loading a ROM or
executing CPU instructions. The adapter isolates and guards the private
JSNES APU/CPU surface it requires; upgrading JSNES requires revalidating this
boundary and its audio tests.

The integration must reproduce:

- NES pulse duty cycles.
- NES pulse volume.
- Triangle behavior.
- Noise periods.
- Hardware noise envelope.
- NES mixing characteristics.

Do not substitute generic oscillator synthesis while claiming
hardware-authentic playback.

Channel gating is applied to individual channel samples before JSNES's
nonlinear mixer. JSNES noise output may remain latched after channel disable;
gating suppresses that output without changing emulated channel state.

### 12.4 Audio scheduling

Convert normalized notes to absolute NTSC frames using the domain's checked
tick-to-frame conversion. Translate the compiled events to APU register
batches, then advance the APU continuously across PCM blocks without resetting
between blocks.

When a rest between notes collapses to zero frames, preview treats the notes
as adjacent without changing their imported tick durations. Such a transition
may not have an audible silence. Distinct note onsets that collide on the
same frame remain an error.

The preview must use the same musical timing and channel semantics as
the exported NES music.

Avoid accumulated timing drift.

### 12.5 Audio output

Phase 7B uses bounded, contiguous `AudioBufferSourceNode` buffers. The default
buffer size is three NTSC frames, with a 150 ms queue target and a 200 ms
maximum. Buffer start times derive from cumulative sample counts, not rounded
frame durations. A stream-level `GainNode` applies a single 20 ms linear fade
from silence at its scheduled origin; it is shared across every buffer in that
stream, so the fade is not repeated at buffer boundaries. Each seek creates a
fresh stream and ramp without shifting the audio-clock origin. A separate
master gain follows this fade and survives stream replacement. Sample-rate
mismatch, queue overflow, context suspension or closure, and missed scheduling
deadlines are reported as explicit errors.

An AudioWorklet backend is not part of Phase 7B.

Keep audio generation independent of React rendering frequency.

### 12.6 Seeking

The Phase 7D controller retains a stable composition snapshot and the original
playback start. An active ruler seek invalidates the current playback
generation, cancels and disposes its scheduler and PCM generator, and
recompiles from the selected absolute tick using `compileAudioEvents`.
It reuses the running `AudioContext`, starts a new bounded schedule
immediately, and establishes a new audio-clock origin from the scheduler's
scheduled start time. It does not fast-forward the APU through earlier audio
or reconstruct historical envelope phases.

The compiler emits frame-zero attacks for pitched notes active at the
destination and preserves their original note-off frames. Noise bursts are
restarted only while their absolute burst interval remains active; existing
hardware-envelope register writes and later retrigger precedence are retained.
Exact note onsets use their normal event, exact endings are no longer active,
and future events continue to use independently projected absolute frames.
Trailing rests remain scheduled through the original composition end.

The playhead follows the new tick and audio-time origin. The original start
captured by Play is never changed by a seek and remains the restoration point
for Stop, natural completion, or an error. A seek to the composition end
completes immediately without scheduling an empty stream. Positions from the
ruler are clamped to the composition and rounded to integer ticks; invalid
direct API positions are rejected.

Rapid seeks are synchronous once playback is active. Generation checks make
stale scheduler, source-ended, timer, and animation-frame callbacks inert.
While the initial `AudioContext.resume()` is pending, seeks replace the
pending destination; only the latest valid destination is compiled after
resume. A seek initialization failure cancels resources, stops playback,
restores the original start, and emits one structured notice.

### 12.7 Playback state

The Phase 7C controller tracks stopped, starting, playing, and stopping
transport states. The Phase 7B scheduler separately tracks idle, running,
completed, cancelled, failed, and disposed resource states.

The transport supports:

- Stopped.
- Starting.
- Playing.
- Stopping.

It captures the original starting tick once per Play operation. Seeking changes
only the active audio/playhead origin; it does not change the restoration tick
for Stop, natural completion, or error recovery. There is no Pause or Resume
state.

Stop returns to that position.

### Playback editing lock

The project session checks the bound transport's actual state at the mutation
boundary: all states except stopped reject persistent editor actions and
project saves or replacements. Transient playhead, selection, and preview
Mute/Solo actions remain available. The workspace disables editing controls;
native menu availability follows transport transitions, while project menu
dispatch is guarded independently. The native Edit submenu is disabled during
playback because predefined editing items cannot be individually disabled via
the Tauri API.

Playback cannot start during a pending application project operation or save.
An editing generation invalidates asynchronous clipboard reads, projectile
gestures, context menus, and pending project loads if playback starts before
they finish, even if it has stopped again. Closing the window first stops
playback and then follows the existing unsaved-change workflow.

Playback-time scroll and zoom use a workspace-local view instead of the
persisted project view. The transient view remains visible after Stop and is
persisted only on a subsequent stopped-state navigation. Neither the lock nor
this transient view is serialized or triggers recovery.

### 12.8 Master volume

The playback controller owns one master `GainNode` per active AudioContext.
Stream fade nodes connect to it after PCM generation; seeking and Mute/Solo
replacement do not recreate or change it. Volume is an integer percentage
mapped linearly to gain (`value / 100`). Live changes cancel prior automation
and ramp from the current interpolated level over 20 ms, independently of
the 20 ms stream-start fade. A zero gain does not stop scheduling or timing.
The gain is disconnected with the playback context.

Master volume is application-wide and preview-only, not an instrument or
project field. React passes the current preference to each new controller.
The vertical control maps captured pointer positions on its popover to
percentages; an accessible range input retains native keyboard operation.
The visual track and thumb remain within the popover.

### 12.9 Mute and Solo

Mute and Solo affect preview playback only.

They must not alter exported music.

Mute and Solo are mutually exclusive on each track. The editor resolves
channel audibility deterministically: if any track is
soloed, only soloed tracks are eligible, and explicit Mute always wins.
Effective audibility is applied through the APU adapter before nonlinear
mixing. While playing, a changed audible-channel set replaces the current
stream at the AudioContext-derived tick, preserving the original Play start
for Stop and completion. A new stream gets the existing 20 ms fade-in.

Stream replacement reconstructs every channel from the selected tick. Active
notes on unaffected sustained channels therefore receive a fresh attack too;
the implementation does not serialize APU state.

Mute/Solo flags are transient. Project containers retain their existing fields
for compatibility, but saves write both flags off and restores ignore
historical values. These changes do not affect dirty fingerprints, revisions,
recovery snapshots, or exports.

### 12.10 Session ownership

Editor audio belongs to the single active project session. Replacing that
session stops its playback. Cross-window ownership is deferred with
multi-window project management.

### 12.11 Audio verification

Test:

- Channel pitch.
- Note onset.
- Note-off.
- Retrigger.
- Sustained notes.
- Rests.
- Noise period mapping.
- Envelope behavior.
- Seeking.
- Pause/resume.
- Stop.
- Playback cleanup when replacing the active project.

Compare generated samples and register behavior against the compiled
NES ROM where practical.

Do not assume that correct event timestamps guarantee identical
audible latency.

Phase 7C and 7D tests verify frame-relative compilation, active note
retriggering and original note endings, queue cancellation, audio-clock
reanchoring, rapid seek generations, completion, error recovery, and resource
cleanup. The user manually confirmed Phase 7C audible output and Play/Stop,
mid-note startup, completion, and restoration behavior. Audible seeking and
cross-platform desktop acceptance still require manual verification.

---

## 13. Project Persistence

### 13.1 Self-contained format

Use one project file.

Suggested extension:

`.pwnme`

The project contains:

- Embedded original MusicXML.
- Normalized music.
- Staff assignments.
- Instrument settings.
- Projectile events.
- Metadata.
- Editor state.

### 13.2 Container format

The persistence library uses a ZIP container with stored
(uncompressed) entries:

    manifest.json
    project.json
    source/original.musicxml  or  source/original.mxl

The manifest identifies `pw-nes-editor-project`, the format version, the source
entry, and SHA-256 digests of the project JSON and the original source bytes.
Version 2 additionally records a validated project UUID, generated on import
and preserved across Save, Save As, and reopening. The
project JSON contains the normalized score and editable project and view
state. Serialization uses deterministic JSON and ZIP entry metadata.

The reader limits the archive, JSON and source sizes; verifies the ZIP
directory, entry checksums and manifest digests; and rejects extra, duplicate,
unsafe, compressed or otherwise unsupported entries. Versions 1 and 2 accept
only the stored ZIP subset written by this library. Compressed MXL input remains
byte-for-byte intact inside the stored source entry.

Version 1 has no project identity. Opening a version 1 file requires saving
an upgraded version 2 copy before editing; cancellation leaves the original
unchanged. The native writer rejects the original path, including aliases
resolved by filesystem canonicalization. Version 1 files remain readable by
the container library, while older editor versions cannot read version 2.

The typed project-file service serializes and validates a complete container
before invoking the native write command, and validates bytes returned by the
native read command before exposing a project. The native commands transport
opaque bytes; callers must use the typed service rather than invoking them
directly. The native File menu provides New Project, Open, Open Recent, Save,
Save As, Project Information, and return to the welcome screen; the editor
toolbar does not duplicate those navigation commands. Original input is read
once through a scoped native command, staged in a temporary file for the
importer, and retained as bytes in the session; the importer and container
therefore use the same snapshot. The temporary file is released after import.

Persistent data and editor view settings are captured in the existing
container. Selection, undo/redo history, and interaction state are transient.
The Project Information dialog keeps a local draft and dispatches one
`set-metadata` action on valid submission. Metadata and difficulty use the
existing project snapshot and undo stack; no container version change is
required. The editor limits submitted title and composer to 200 UTF-16 code
units each and description to 4,000 without changing the container reader's
existing acceptance of older data.
Restoration validates the entire snapshot before replacing the session and
starts a fresh history. The session tracks revisions and saved content;
an asynchronous save marks only its captured revision as persisted. File paths
remain outside the container. Save As requires a distinct `.pwnme` path;
the native dialog authorizes the selected path and handles overwrite
confirmation. Path comparison conservatively treats case-only differences
as the same path, including on case-sensitive filesystems.

Open and import prepare and validate the replacement before changing the
active session. Replacement and window close prompt to Save, Discard Changes,
or Cancel when the session is dirty. A cancelled or failed save leaves the
current session active. Project operations are serialized, and the active
revision is checked again after asynchronous confirmation or saving. Open
reloads its candidate after a protective save to avoid restoring stale data
when the selected file is the current project. File > Quit and, on macOS, the
application Quit menu item route through the same window-close protection.

### 13.3 Atomic saving

Native project reads and writes accept only absolute `.pwnme` paths authorized
by Tauri's filesystem scope, including paths selected by the native dialog.
No general filesystem plugin commands or static filesystem paths are granted
to the frontend, and dropped paths are not automatically scoped. The existing
dialog can authorize a selected directory, so its scope may include files
within that directory. Filesystem scope is application-wide.

The native writer creates a unique temporary file in the destination
directory, writes and synchronizes its contents, then uses `tempfile`'s
replacement operation. It uses rename on Unix and `MoveFileExW` with
replacement on Windows. The old destination is not removed first; errors
before replacement leave it intact and trigger temporary-file cleanup. Cleanup
errors are reported. On Unix the containing directory is synchronized after
replacement; if that fails, `durability_uncertain` explicitly reports that
the replacement occurred but its durability is unknown. Windows directory
synchronization is not implemented. Filesystem and hardware guarantees vary,
and macOS `F_FULLFSYNC` is not used.

Existing file permissions are copied to the replacement, but other metadata
such as ACLs and extended attributes is not preserved. Symbolic-link
destinations are rejected. The service does not detect external modifications
or coordinate concurrent writers. External-change detection is intentionally
deferred beyond the initial release: no project-file watcher, modification
timestamp or hash tracking, external-change notification, automatic reload,
merge, or conflict-resolution dialog is implemented. Container hashes check
integrity, not changes to an open file. The single-project, single-window
initial workflow does not justify monitoring and conflict-resolution complexity
under current requirements.

A later Save may overwrite changes made externally since the file was opened;
users should avoid editing the same project in multiple applications.
Existing validation, atomic saving, unsaved-change protection, and recovery
remain in place. The recovery storage ownership lock described below protects
recovery storage, not project files from concurrent editors.
The native scope check and path operations do not provide
a defense against a local process racing path or symlink changes.

### 13.4 Autosave

Capture unsaved project changes in application-managed recovery storage,
separate from the manually saved project. Autosave never marks the session
as manually saved or changes its associated path.

Use a configurable internal debounce interval, initially 30 seconds after the
latest persistent edit, to avoid excessive disk writes. Use the existing
validated, self-contained project container, including the original source
bytes; editable projectile arrangements remain recoverable even when invalid
for export.

Autosave must not interfere with active editing or playback.
Recovery storage failures, including insufficient disk space, must be
reported with a warning without interrupting ordinary editing.

Each project has a stable recovery identity and at most one committed
snapshot. A successful autosave atomically replaces that project's previous
snapshot, preserving the previous valid snapshot if the autosave fails.
Temporary files from interrupted writes may be cleaned up only when the last
valid snapshot remains intact; they must not be offered as recovery candidates.
Do not retain historical autosave versions.

Coordinate writes per project using captured identities and revisions: an
older autosave must never replace a newer committed snapshot, and a late
autosave must not modify another project's recovery. Undo/redo remains an
independent editor-session mechanism and is not recovery history.

The implementation stores UUID-named recovery records in the application's
data directory, outside the user's project files. Each record frames bounded
JSON metadata (project and snapshot UUIDs, revision, timestamp, original
path, and title) followed by the validated version 2 project container.
Frontend commands address project UUIDs, not arbitrary paths. Snapshot UUID
comparisons guard replacement and deletion, and writes for a session do not
overlap.

Replacement uses same-directory temporary writes and a synchronized hard-link
backup of the previous record; failure attempts rollback and retains a backup
if rollback fails. An unambiguous backup can be recovered if the primary is
missing. Filesystems without hard-link support cannot replace an existing
snapshot; the application warns and retains the previous record. On Windows,
directory synchronization is unavailable. Filesystem and hardware durability
remain subject to the limitations in section 13.3.

The Tauri single-instance plugin attempts to activate the existing window.
An independent exclusive OS file lock prevents a second instance from using
the recovery store even if activation fails. If ownership or storage is
unavailable, the editor warns and remains usable; a conflicting existing
snapshot cannot be overwritten by a later retry.

### 13.5 Crash recovery

Maintain recoverable state for projects with unsaved changes.

Recovery must distinguish:

- Saved project state.
- Pending autosave state.
- Recovery snapshot.

Never silently overwrite a newer valid project.

Startup recovery presents explicit Recover and Discard Recovery choices;
there is no deferred Not Now option. Exiting without making a choice is not
an explicit discard. A recovered project remains dirty and must be saved
through Save As; its original path is recovery metadata, not an authorized
active save path.

Candidates are validated individually before restoration. Corrupt or
unsupported records remain available for explicit discard. For multiple
candidates, the previously recovered session must be saved with Save As
before recovering another; canceling or failing the save retains the
unresolved snapshots. The last recovered session may remain open and dirty.

There is no global maximum number of projects with snapshots. Do not delete
unresolved snapshots because of age, project count, or storage consumption.
Discard Recovery deletes only the selected project's snapshot, and a failed
deletion must be reported without claiming success. Restoration alone does
not delete the snapshot.

A successful manual Save or Save As may retire a snapshot only when the
saved project demonstrably includes all changes protected by that snapshot.
Coordinate cleanup with in-flight writes so a manual save cannot delete a
newer snapshot. Explicitly discarding unsaved changes may retire the
corresponding snapshot when safe. Failed saves, failed restoration, canceled
operations, and failed project replacement must preserve relevant recovery
data. Project replacement must not affect other projects' snapshots. The
current implementation retains the snapshot when unsaved changes are
discarded during project replacement.

### 13.6 Single-project ownership

The active session owns its persistence state. Replacing it requires safely
handling unsaved changes. Multi-window coordination and concurrent-writer
conflict handling are deferred.

---

## 14. Reimport Architecture (Deferred)

MusicXML reimport is a future enhancement, not a Phase 6 or initial-release
requirement. The following sections describe intended future behavior; the
existing standalone reconciliation helper is not integrated into the editor.

### 14.1 Transactional replacement

Reimport must be transactional.

The existing project remains unchanged until the revised MusicXML
has been fully parsed and validated.

### 14.2 Preserved state

Preserve:

- Selected tempo.
- Projectile arrival ticks.
- Projectile properties.
- Metadata.
- Compatible track settings.
- Staff assignments where possible.

### 14.3 Stable identifiers

Use stable MusicXML part identifiers where available.

Do not rely solely on display names.

When identifiers change, use a deterministic reconciliation strategy.

Ambiguous matches must be reported rather than silently reassigned.

### 14.4 Undo

Reimport is one undoable transaction.

The previous normalized score and assignments must be recoverable.

---

## 15. Export Architecture

### 15.1 Export profiles

Initially support:

1. NES Music.
2. NES Rhythm Game Level.

Additional profiles are deferred.

### 15.2 Serialization

Export versioned JSON according to LEVEL-FORMAT.md.

Use deterministic field and event ordering.

### 15.3 Profile-specific validation

NES Music export validates music only.

Rhythm Game Level export validates music and projectile data.

### 15.4 Atomic export

Validate before writing.

Write to a temporary destination and replace the target only after
successful serialization.

An invalid export must not overwrite a previous valid file.

### 15.5 Mapper independence

Exports contain no:

- ROM bank assignments.
- CPU addresses.
- Mapper-specific structures.
- Binary APU event records.

Those belong to the receiving game.

---

## 16. Playable NES Preview Architecture

### 16.1 Game repository configuration

Store the configured NES Rhythm Game repository path in application
preferences.

Validate the expected compiler and build entry points.

### 16.2 Preview adapter

Define a game-preview adapter interface.

Responsibilities:

- Accept a validated level export.
- Prepare an isolated build.
- Invoke the game's compiler.
- Return a ROM path or structured errors.

The initial implementation supports NES Rhythm Game only.

### 16.3 Build isolation

Use a temporary build directory.

Do not modify:

- Checked-in game source.
- Existing test fixtures.
- Normal game build outputs.
- Saved editor projects.

### 16.4 Toolchain

The preview adapter may invoke the game's existing Python tools,
Makefile, and cc65 toolchain.

The editor must not assume cc65 is bundled.

Missing dependencies must produce actionable errors.

### 16.5 Embedded emulator

Use JSNES in a separate Tauri preview window.

The preview supports:

- Controller input.
- NES audio.
- Restart.
- Rebuild Preview.
- Close.

### 16.6 Explicit rebuilding

Editor changes do not automatically rebuild the ROM.

Rebuild Preview uses the latest in-memory project state.

### 16.7 Failure recovery

If compilation fails:

- Display the errors.
- Preserve the previous successful ROM.
- Do not replace the active preview with invalid data.

### 16.8 Current-state preview

Preview builds must use current in-memory project data.

They must not depend on autosave having completed.

---

## 17. Application Preferences

Global preferences include:

- Master volume.
- Recent projects.
- Last project directory.
- Last export directories.
- Configured game repository.
- Preview settings.

Store preferences using Tauri-compatible application data storage.

Do not mix global preferences with exported level data.

Master volume is stored as a single validated integer in the WebView's
persistent local storage. Loading is synchronous before the editor can accept
input, so there is no late load to overwrite a newer value. Writes are
debounced, synchronous, and flushed on page hide or application close; errors
are reported without interrupting playback. Missing or invalid values default
to 100%.

Recent project paths are stored separately from recovery in an application-data
`recent-projects.json` registry, with a version and an ordered array of paths.
The native service canonicalizes successfully accessed paths, deduplicates them,
retains at most ten, and atomically replaces the registry. The File menu is
refreshed after registry changes. Selecting an entry authorizes only its stored
path and uses the existing validated project-open workflow. Registry errors are
reported without changing project save or recovery state.

---

## 18. Single-Project Architecture

The editor window owns one active project session. Replacing or closing it
must stop its audio, safely handle unsaved changes and pending saves, and
release native resources. Clipboard, preferences, recent projects, and preview
process management are application-wide services.

Multi-window project management and cross-window audio coordination are
deferred. The separate Phase 9 playable NES preview window remains in scope.

---

## 19. Testing Strategy

### 19.1 Unit tests

Test pure domain logic:

- Tick arithmetic.
- Measure boundaries.
- Staff assignment.
- Projectile snapping.
- Group movement.
- Downbeat navigation.
- Clipboard transformations.
- Validation.
- Export serialization.

### 19.2 MusicXML importer tests

Use representative MusicXML fixtures covering:

- Multiple parts.
- Ties.
- Repeats.
- First and second endings.
- Changing meters.
- Triplets.
- Invalid polyphony.
- Invalid pitches.
- Unsupported percussion notes.
- Malformed XML.

### 19.3 Audio tests

Test NES APU behavior independently of the UI.

Include:

- Pulse duty and volume.
- Triangle pitch.
- Noise periods.
- Hardware envelopes.
- Retriggers.
- Sustained notes.
- Seeking.
- Stop and pause.

### 19.4 Integration tests

Test:

- MusicXML to normalized data.
- Normalized data to project.
- Project to export JSON.
- Export JSON to NES compiler.
- Compiler output to playable ROM.

### 19.5 UI tests

Test:

- Five-track rendering.
- Timeline alignment.
- Projectile placement.
- Dragging.
- Multi-selection.
- Undo/redo.
- Validation warnings.
- Staff reassignment.
- Playback controls.
- Project saving.

### 19.6 Cross-platform tests

Test on:

- Windows.
- macOS.
- Linux.

Verify:

- Bundled importer execution.
- File dialogs.
- Project saving.
- Audio initialization.
- Clipboard.
- The single editor window and the separate playable preview window.
- Installer startup.

---

## 20. GitHub Actions

### 20.1 Continuous integration

Create:

`.github/workflows/ci.yml`

Run on:

- Every push.
- Every pull request.

Build on:

- Windows.
- macOS.
- Linux.

Required checks:

- Dependency installation.
- TypeScript type checking.
- Linting.
- Unit tests.
- MusicXML importer tests.
- Rust checks.
- React production build.
- Tauri application build.

Build artifacts should be retained for inspection.

### 20.2 Release workflow

Create:

`.github/workflows/release.yml`

Trigger on version tags:

`v*`

The workflow must:

1. Validate the tag and application version.
2. Build all supported platforms.
3. Package installers.
4. Create a GitHub Release.
5. Attach release artifacts.
6. Mark versions below 1.0.0 as prereleases.

### 20.3 Release artifacts

Initial targets:

| Platform | Artifact |
|---|---|
| Windows | MSI |
| macOS | DMG |
| Linux | AppImage |
| Linux | DEB |

Support both Apple Silicon and Intel macOS builds.

### 20.4 Signing

Code signing and notarization are deferred.

The architecture must permit adding them later without redesigning
the release workflow.

Unsigned development releases must clearly document operating-system
security warnings.

### 20.5 Dependency reproducibility

Commit lockfiles.

Pin:

- Node dependencies.
- Rust dependencies.
- Python dependencies.
- Build tooling.

CI must not depend on unpinned development environments.

---

## 21. Versioning

Use Semantic Versioning for the application.

Initial version:

`0.1.0`

Application versions are independent of:

- Project container versions.
- Music interchange versions.
- Rhythm Game level format versions.
- Importer protocol versions.

Before version 1.0.0, GitHub Releases are marked as prereleases.

---

## 22. Performance Requirements

### 22.1 Timeline

The editor must remain responsive with long compositions.

Use visible-range rendering and cached geometry where appropriate.

### 22.2 Validation

Projectile validation should complete promptly after ordinary edits.

Begin with a straightforward deterministic implementation.

Optimize only when profiling demonstrates a bottleneck.

### 22.3 Audio

Audio generation must not depend on React render timing.

Use buffered audio generation and an appropriate audio processing
mechanism.

### 22.4 Import

MusicXML parsing should run outside the UI rendering thread.

Display progress or a busy state during import.

### 22.5 ROM builds

Playable preview compilation runs asynchronously relative to the UI.

The editor must remain responsive while compilation occurs.

---

## 23. Security and Reliability

### 23.1 File handling

Treat imported MusicXML and project files as untrusted data.

Validate file structure and size.

### 23.2 Native process execution

Invoke only explicitly configured or bundled executables.

Do not construct shell commands from untrusted filenames.

Use argument arrays and validated paths.

### 23.3 Tauri permissions

Use least-privilege capabilities.

Restrict filesystem and process access to required operations.

### 23.4 Temporary files

Use application-managed temporary directories.

Clean up obsolete preview builds safely.

### 23.5 Data integrity

Never partially overwrite a valid project or export.

### 23.6 Error handling

Errors must be surfaced to the user.

Avoid silent fallback behavior that changes musical or gameplay data.

---

## 24. Incremental Implementation Roadmap

Implementation should proceed through independently verifiable phases.

### Phase 1: Repository and application shell

- Initialize Tauri, React, and TypeScript.
- Establish project structure.
- Configure GitHub Actions.
- Verify Windows, macOS, and Linux builds.
- Establish documentation and testing conventions.

### Phase 2: Domain models and validation

- Implement normalized music types.
- Implement projectile types.
- Implement tick arithmetic.
- Implement level schemas.
- Implement pure validation functions.
- Add deterministic fixtures.

### Phase 3: MusicXML importer

- Bundle Python and music21.
- Implement import protocol.
- Parse and normalize MusicXML.
- Expand repeats.
- Validate supported notation.
- Test packaged importer execution.

### Phase 4: Editor workspace

- Implement five-track layout.
- Implement timeline ruler.
- Implement piano-roll rendering.
- Implement staff assignments.
- Implement scrolling and zoom.

### Phase 5: Projectile editing

- Implement markers.
- Implement placement and color toggling.
- Implement trajectory and speed controls.
- Implement selection and dragging.
- Implement keyboard navigation.
- Implement copy/paste.
- Implement undo/redo.
- Implement immediate validation feedback.

### Phase 6: Project persistence — complete

- Project container and editor session integration.
- Open, Save, Save As, and unsaved-change protection.
- Autosave and crash recovery.
- Recent Projects and Project Information.
- External project-file change detection is deferred beyond the initial release.

### Phase 7: NES audio preview — Phase 7G implemented

- Phase 7A prototype: complete; see `experiments/jsnes-apu/`.
- Phase 7B production audio compilation and scheduling: complete.
- Phase 7C basic Play/Stop transport and UI integration: complete.

Phase 7D active seeking, Phase 7E live Mute/Solo, Phase 7F master volume,
and Phase 7G playback editing locks are implemented. Pause/Resume and
cross-platform desktop audio acceptance remain deferred.

### Phase 8: JSON export

- Implement NES Music export.
- Implement Rhythm Game Level export.
- Implement profile-specific validation.
- Verify deterministic output.

### Phase 9: Playable NES preview

- Configure local game repository.
- Implement isolated build adapter.
- Compile temporary ROMs.
- Integrate JSNES preview window.
- Implement Restart and Rebuild Preview.

### Phase 10: Packaging and release verification

- Verify bundled importer on all platforms.
- Verify installers.
- Verify GitHub Actions releases.
- Perform cross-platform acceptance testing.

Each phase must preserve completed functionality.

Do not implement later phases merely because their interfaces have
already been specified.

---

## 25. Technical Acceptance Criteria

The architecture is ready for initial release when:

1. All three desktop platforms build successfully.
2. MusicXML import works without external Python installation.
3. Imported notes remain immutable.
4. Four NES channels display and play correctly.
5. Projectile editing follows the functional specification.
6. Validation agrees with the NES game compiler.
7. Audio preview uses authentic NES APU emulation.
8. Seeking and transport controls work correctly.
9. Projects save and reopen without external MusicXML files.
10. Autosave and recovery protect project data.
11. Music and Game Level exports are deterministic.
12. Playable preview builds use isolated temporary files.
13. JSNES launches the compiled level correctly.
14. GitHub Actions builds on every push and pull request.
15. Version tags produce downloadable platform releases.

---

## 26. Deferred Technical Work

The following are outside the initial architecture implementation:

- Musical FX engines.
- Arpeggio and portamento.
- Per-note automation.
- DPCM support.
- Sound-effect editing.
- Presentation editor.
- Timed text pages.
- Custom graphics.
- Plugin-based exporters.
- NES cartridge mapper management.
- Automatic orchestration.
- Music notation editing.
- Multi-window project management and cross-window audio coordination.
- Cloud synchronization.
- Online project sharing.

The architecture should permit future extensions without requiring
these systems to be implemented now.

---

## 27. Outstanding Technical Investigations

Before implementing the corresponding subsystem, verify:

1. music21 repeat expansion and MusicXML normalization behavior.
2. Cross-platform packaging of the bundled Python importer.
3. JSNES APU reuse without running a complete NES ROM.
4. Seeking into sustained NES notes.
5. Hardware noise-envelope support and preview parity.
6. Exact projectile validation parity with the game compiler.
7. Audio ownership when deferred multi-window support is considered.
8. Isolated ROM builds using the configured game repository.
9. Cross-platform installer behavior.
10. Compatibility of future bank-switched NES games with the exported
    interchange formats.

These investigations must be resolved through targeted prototypes
and tests rather than assumptions.

---

## 28. Status

This document defines the proposed technical architecture for
Pickle Waterfall's NES Music Level Editor.

It is intended to guide incremental implementation while preserving:

- Musical timing accuracy.
- Deterministic gameplay data.
- Cross-platform compatibility.
- Authentic NES audio behavior.
- Independent game-specific compilation.
- Reliable project persistence.
- Reproducible builds and releases.

The technical architecture must remain subordinate to the approved
functional specification and level-format contract.

Changes to implementation technology must not silently alter the
established user-facing behavior or exported data semantics.