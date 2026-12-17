# Pickle Waterfall's NES Music Level Editor
## Editor Functional Specification

**Version:** 0.1 Draft
**Status:** Proposed specification incorporating confirmed design decisions
**Application:** Pickle Waterfall's NES Music Level Editor
**Initial game target:** NES Rhythm Game
**Platforms:** Windows, macOS, Linux
**Framework:** Tauri + React + TypeScript

---

## 1. Purpose

Pickle Waterfall's NES Music Level Editor is a desktop application for importing
MusicXML compositions, arranging them for the NES Audio Processing Unit,
and authoring synchronized gameplay events.

The initial application supports NES Rhythm Game, but its reusable music
export format is intended for future NES projects.

The editor provides:

1. MusicXML import and validation.
2. Four read-only musical tracks corresponding to NES audio channels.
3. One editable projectile track.
4. Authentic NES audio preview.
5. Projectile placement and editing.
6. Immediate validation of gameplay constraints.
7. Project saving and undo/redo.
8. Reusable NES Music export.
9. NES Rhythm Game Level export.
10. Playable NES preview through a configured game repository.

The editor is not a music composition application.

Musical notes are authored in external notation software and imported
as immutable musical data.

The editor allows users to configure NES playback and gameplay events
without modifying the underlying notes.

---

## 2. Application Structure

### 2.1 Main windows

The application supports:

- A welcome screen.
- One active project in a single editor window.
- A separate playable NES preview window.
- Modal dialogs for project information, import errors, and settings.

The active editor session maintains:

- Project data.
- Undo/redo history.
- Playback position.
- Staff assignments.
- Projectile selection.
- Zoom and scroll position.
- Autosave state.

### 2.2 Main editor layout

The editor contains three principal regions:

1. Playback toolbar at the top.
2. Left sidebar containing track controls.
3. Shared musical timeline occupying the main workspace.

The timeline contains five vertically stacked tracks, in this order:

1. Projectiles
2. Pulse 1
3. Pulse 2
4. Triangle
5. Noise

The projectile track is shorter than the music tracks.

All tracks share the same horizontal timeline, scrolling position,
zoom level, and playhead.

The initial implementation uses fixed track heights.

Individual track resizing is deferred.

### 2.3 Visual hierarchy

The musical timeline is the primary workspace.

The interface should emphasize:

- Clear rhythmic alignment.
- Readable projectile markers.
- Compact musical reference tracks.
- Immediate editing feedback.
- Minimal visual clutter.

The piano rolls are references for gameplay authoring, not conventional
full-height MIDI editing surfaces.

---

## 3. Welcome Screen

### 3.1 Startup

Launching the application opens a welcome screen.

The desktop welcome window is compact and non-resizable. Opening or creating a
project changes it to a centered, resizable 1280 × 800 logical-pixel editor window.
Returning to the welcome screen restores its compact, non-resizable size.
Opening a project places keyboard focus in the editor when its window is active.

Primary actions:

- New Project
- Open Project

### 3.2 Recent projects

The native File > Open Recent menu lists up to ten successfully opened or
saved projects, newest first. Entries display the filename and parent path.
The list persists between launches; reopening an entry moves it to the top.
Legacy projects are listed only as their successfully upgraded copies, and
recovered projects are listed after a successful manual Save As.

Selecting an entry uses the normal validated Open workflow and unsaved-change
protection. A missing or inaccessible project offers removal from the list.
Clear Recent Projects removes the list without deleting project or recovery
files or changing the active session. Registry failures produce a warning.

### 3.3 Returning to the welcome screen

The welcome screen remains accessible through the File menu.

Opening or creating another project replaces the active session only after
unsaved changes have been safely handled. A failed or cancelled operation
leaves the active project intact.

File > Quit (Cmd+Q on macOS, Ctrl+Q on Windows and Linux) uses the same
unsaved-change protection as closing the window.

---

## 4. Creating a Project

### 4.1 New Project

Selecting New Project immediately opens a MusicXML file picker.

Supported extensions:

- `.musicxml`
- `.xml`
- `.mxl`

A MusicXML file is required.

Empty projects are not supported initially.

### 4.2 Import workflow

After selecting a file:

1. Parse the MusicXML using the bundled music21 importer.
2. Expand supported repeats and endings.
3. Validate the musical structure.
4. Normalize notes to the internal 96-PPQ timeline.
5. Combine tied notes.
6. Determine the composition duration.
7. Initialize the level tempo.
8. Identify available MusicXML parts.
9. Assign initial NES channels.
10. Open the editor.

If validation fails, do not create a project.

Display a consolidated import error report.

### 4.3 MusicXML requirements

The initial importer requires:

- One staff per MusicXML part.
- Monophonic musical parts.
- No simultaneous chords.
- No overlapping sounding notes.
- Conventional pitched notes.
- Supported pitches and rhythms.
- Time signatures with denominator 4.
- Valid repeat and ending structures.
- Valid ties.
- No unsupported microtones.

Multi-staff parts, including conventional piano grand staves, are not
supported initially.

Users must export independent MusicXML parts from their notation software.

### 4.4 Musical interpretation

The importer must:

- Preserve actual sounding pitches.
- Support chromatic notes.
- Combine valid ties into sustained notes.
- Shorten an ordinary note by seven ticks, down to a minimum of one tick,
  only when the next note has the same pitch and begins immediately after
  it. Treat a tied chain as one note. Preserve other notated durations and
  rests.
- Import a staccato note at half its notated duration, rounding an odd tick
  count up. On a tied chain, only a mark on the final segment applies, and
  only that segment is shortened. Ignore earlier marks; no additional
  seven-tick gap is applied when the final segment is staccato.
- Ignore slurs.
- Expand repeats into a linear timeline.
- Preserve changing measure structures.
- Reject rhythms not exactly representable at 96 PPQ.

Note onsets and composition duration remain based on the notation. Noise
playback instead uses the configured burst duration.

Unsupported expressive markings may be ignored for NES playback.

They must not silently change note pitch, onset, or duration.

### 4.5 Import errors

The importer should collect all identifiable errors.

Each error should identify, where available:

- Part or staff name.
- Measure number.
- Note or musical position.
- Error category.
- Explanation.

An invalid import must not modify an existing project.

---

## 5. Musical Timeline

### 5.1 Time representation

All editor events use absolute musical ticks.

Resolution:

**96 ticks per quarter note.**

The timeline must not use floating-point screen positions as the
authoritative representation of musical events.

Pixel coordinates are derived from musical ticks and the current zoom.

### 5.2 Timeline ruler

A musical ruler appears above the projectile track.

It displays:

- Measure numbers.
- Measure boundaries.
- Quarter-note beats.
- Eighth-note subdivisions.
- Time-signature changes.

Downbeats use stronger visual emphasis than ordinary beats.

Quarter-note beats use medium-weight lines.

Eighth-note subdivisions use subtle lines.

Grid detail adapts to zoom.

### 5.3 Changing meters

Time signatures may change between measures.

All supported time signatures have denominator 4.

For example:

4/4 -> 3/4 -> 4/4 -> 2/4

The editor must calculate measure boundaries from the expanded
MusicXML timeline.

Measure widths are proportional to their actual durations.

A 3/4 measure is narrower than a 4/4 measure at the same zoom.

The underlying quarter-note pulse remains unchanged.

### 5.4 Default view

When opening a newly imported composition:

- Position the timeline at the beginning.
- Show approximately four measures.
- Ensure eighth-note positions are visually distinguishable.

When reopening a saved project:

- Restore its saved zoom.
- Restore its saved scroll position.

### 5.5 Horizontal scrolling

Supported interactions:

- Mouse wheel: horizontal scrolling.
- Shift + wheel: horizontal scrolling.
- Native trackpad horizontal gestures.
- Horizontal scrollbar.

All five tracks scroll together.

The scrollbar thumb is proportional to the visible portion of the composition.
The neutral-colored thumb and track have rounded ends.

### 5.6 Horizontal zoom

Supported interactions:

- Ctrl/Cmd + wheel: continuous horizontal zoom.
- [+] button: zoom in.
- [-] button: zoom out.

The zoom buttons appear at the bottom-right of the timeline.

Wheel zoom is centered on the mouse pointer.

Button zoom centers on the playhead when visible, otherwise on the
viewport center.

The minimum zoom fits the entire composition to the viewport. Resizing the
viewport must not leave the timeline zoomed out beyond that limit.

Zooming preserves the musical position beneath its anchor where scrolling
bounds permit.

Zoom does not change musical timing or projectile snapping.

### 5.7 Timeline overview

No miniature overview strip is required initially.

Navigation uses the ruler, scrollbar, wheel, zoom controls, and playhead.

---

## 6. Track Layout

### 6.1 Track order

The five tracks are always displayed in this order:

1. Projectiles
2. Pulse 1
3. Pulse 2
4. Triangle
5. Noise

Track reordering is not supported initially.

### 6.2 Track heights

Tracks have fixed, compact heights.

The projectile track is shorter than the musical tracks.

The four musical tracks share the same height and note-rectangle height.
They should provide enough vertical resolution to distinguish notes without
occupying excessive screen space.

Exact pixel heights are implementation-level design values.

### 6.3 Musical note appearance

Imported notes appear as colored rectangles.

Each rectangle represents:

- Note onset.
- Note duration.
- MIDI pitch.

Notes are read-only.

Track colors:

| Track | Note color |
|---|---|
| Pulse 1 | Blue |
| Pulse 2 | Purple |
| Triangle | Green |
| Noise | Orange |

Colors should be muted enough that red and blue projectile markers
remain visually prominent.

### 6.4 Vertical pitch layout

Each musical track has an independent pitch origin. Pitch spacing is shared
across the music tracks and fits the widest assigned pitch range.

The visible range should automatically accommodate the assigned notes.

Pulse 1, Pulse 2, and Triangle use chromatic MIDI pitches.

Noise uses the approved MIDI-to-noise-period mapping.

The editor may display pitch labels where space permits.

There is no requirement for a conventional piano keyboard beside
each compact track.

### 6.5 Read-only musical data

Users cannot:

- Create notes.
- Delete notes.
- Move notes.
- Resize notes.
- Change imported pitches.
- Change imported note durations.

MusicXML reimport is a deferred future enhancement.

Track assignments and NES playback settings remain editable.

---

## 7. Left Sidebar

### 7.1 General behavior

The left sidebar aligns vertically with the five tracks.

It contains controls specific to each track.

Controls remain available throughout editing.

They are not restricted to the MusicXML import process.

### 7.2 Staff assignment

Each NES audio track has a dropdown listing:

- None
- Available imported MusicXML parts, identified by name

The dropdown displays the assigned MusicXML part name.

Examples:

- Melody
- Bass
- Piano RH
- Piano LH
- Percussion

A MusicXML part may be assigned to only one NES channel.

Already assigned parts are unavailable in other dropdowns.

None is always available.

Selecting None:

- Clears the displayed notes for that NES track.
- Silences the track in editor playback.
- Excludes that track's notes from NES export.

Changing an assignment immediately updates the piano roll and
subsequent audio preview.

### 7.3 Automatic initial assignments

On initial import:

1. Identify the first monophonic part containing only supported
   NES percussion pitches.
2. Assign it to Noise.
3. If none exists, leave Noise set to None.
4. Assign the first remaining compatible pitched part to Pulse 1.
5. Assign the next available pitched part to Pulse 2.
6. Assign the next available pitched part to Triangle.
7. Leave unavailable channels set to None.

Automatic assignment occurs only during initial import.

It must not override manual selections during ordinary editing.

### 7.4 Pulse 1 controls

- Staff dropdown.
- Duty-cycle dropdown.
- Volume slider.
- Mute button.
- Solo button.

Defaults:

- Duty cycle: 50%.
- Volume: 12.
- Mute: Off.
- Solo: Off.

Available duty cycles:

- 12.5%
- 25%
- 50%
- 75%

Volume range:

1–15

### 7.5 Pulse 2 controls

Identical to Pulse 1.

Settings are independent.

Defaults:

- Duty cycle: 50%.
- Volume: 12.
- Mute: Off.
- Solo: Off.

### 7.6 Triangle controls

- Staff dropdown.
- Mute button.
- Solo button.

No volume or duty-cycle controls.

### 7.7 Noise controls

- Staff dropdown.
- Volume slider.
- Burst-duration dropdown.
- Envelope dropdown.
- Mute button.
- Solo button.

Volume range:

1–15

Provisional default:

10

Burst-duration choices:

- 3 frames
- 6 frames
- 9 frames
- 12 frames
- 15 frames

Default:

6 frames

Envelope choices:

- Sustain (`constant`)
- Decay (`hardwareDecay`)

Default:

Decay

Noise mode remains the NES long-noise mode.

### 7.8 Track-wide settings

All instrument settings apply to the entire track.

No per-note instrument effects or automation are supported initially.

Changing a setting updates subsequent editor audio preview and the
eventual NES export.

---

## 8. Mute and Solo

### 8.1 Mute

Each music track has an M button in its controls.

Mute affects editor audio preview only.

Enabling Mute clears Solo on the same track.

Muted tracks:

- Remain visible.
- Retain their staff assignments.
- Remain included in NES export.

### 8.2 Solo

Each music track has an S button next to M.

Enabling Solo clears Mute on the same track.
The active Solo button is red.

When one or more tracks are soloed:

- Only soloed tracks are eligible for playback.
- Explicitly muted tracks remain silent.
- Multiple tracks may be soloed simultaneously.

Clearing all Solo buttons restores the ordinary mute configuration.

### 8.3 Persistence

Mute and Solo are transient preview controls. New and reopened projects start
with all tracks unmuted and unsoloed. Historical Mute/Solo values in project
files are ignored; the existing project fields are retained for compatibility
and saved with both flags off.

They are excluded from exported NES music and game levels.

---

## 9. Projectile Track

### 9.1 Purpose

The projectile track is the only initially editable timeline track.

It displays the scheduled arrival positions of projectiles.

It does not display projectile spawn times or animate trajectories.

### 9.2 Placement grid

Projectile arrival positions are restricted to:

- Quarter-note beats.
- Eighth-note subdivisions.

At 96 PPQ, valid positions are multiples of 48 ticks.

Snapping is always enabled.

There is no user-selectable snapping resolution.

### 9.3 Unique arrivals

Only one projectile may occupy a given arrival position.

The interface must never create duplicate authored arrival times.

This constraint applies to:

- Clicking.
- Dragging.
- Keyboard nudging.
- Pasting.
- Undo/redo.
- Imported project data.

### 9.4 Projectile properties

Every projectile contains:

- Stable identifier.
- Arrival tick.
- Color.
- Trajectory.
- Speed.

Colors:

- Red
- Blue

Trajectories:

1–8

Speeds:

1–4

### 9.5 Projectile marker appearance

Projectiles appear as downward-pointing pentagons.

Shape:

- Flat horizontal top.
- Vertical left side.
- Vertical right side.
- Two diagonal lower edges.
- Point at the bottom center.

The shape resembles a baseball home plate.

The bottom point aligns with the exact musical arrival position.

Marker fill:

- Red for red projectiles.
- Blue for blue projectiles.

Unselected markers have no border. Selected or keyboard-focused markers have a
1-pixel white border.

The marker contains its speed number:

1, 2, 3, or 4.

All markers have the same compact size, only slightly larger than the digit.

Trajectory numbers are not displayed inside markers.

### 9.6 Hover behavior

Hovering over a projectile displays a simple arrow indicating
its approach trajectory.

The arrow:

- Points toward the center along the projectile's approach direction.
- Is black in light mode and white in dark mode.
- Is centered directly above the marker.
- Appears above the exclamation mark when the marker has a warning.
- Is not animated.
- Disappears when the pointer leaves the marker.

No spacecraft diagram or separate preview panel is required.

### 9.7 Creating projectiles

Left-clicking an empty valid position creates and selects a projectile,
even when other projectiles are selected.

Defaults:

- Color: Red.
- Speed: 1.
- Trajectory: Last-used trajectory.

For the first projectile, trajectory defaults to 1.

New projectiles inherit the trajectory of the most recently created
or edited projectile.

### 9.8 Color toggling

Left-clicking an existing projectile toggles its color:

Red <-> Blue

Color changes are immediately visible and undoable.

### 9.9 Context menu

Right-clicking a projectile, or Command-clicking it on macOS, opens a context
menu containing:

1. Eight-direction radial trajectory selector.
2. Speed choices 1–4.

The selected trajectory and speed are highlighted.

Changes take effect immediately.

Clicking outside the selector closes it without activating the underlying
control or placing a projectile. Clicks within the selector keep it open.

### 9.10 Trajectory selector

The trajectory selector is an eight-segment wheel with arrows pointing
toward its center. Hovering highlights a segment; clicking or keyboard
activation selects it.

Trajectory 1 begins 22.5 degrees right of vertical.

Each successive trajectory advances 45 degrees.

The selector must use the same numbering as LEVEL-FORMAT.md.
The speed choices have a visible label.

---

## 10. Projectile Selection

### 10.1 Single selection

A projectile can be selected for editing.

Selection must be visually distinguishable from ordinary hover.

### 10.2 Multiple selection

Supported methods:

- Shift+click to add or remove a projectile.
- Drag a selection rectangle across empty projectile-lane space.
- Cmd/Ctrl+A to select all projectiles.

The selection rectangle affects only the projectile track.

It must not select musical notes.

### 10.3 Clearing selection

Press Escape in the projectile lane when no drag or settings menu is active.

### 10.4 Deleting

Delete or Backspace removes selected projectiles.

Deleting multiple projectiles is one undoable operation.

Dragging a projectile vertically off the track and releasing deletes it.
If it is selected, the entire selection is deleted as one undoable operation.
Cancelling the drag or releasing back inside the track does not delete it.

---

## 11. Moving Projectiles

### 11.1 Single dragging

Dragging a projectile changes its arrival time.

Movement snaps to the nearest eighth-note position.

### 11.2 Group dragging

Dragging a selected projectile moves the entire selection.

Requirements:

- Preserve relative rhythmic spacing.
- Move in 48-tick increments.
- Preserve colors, trajectories, and speeds.
- Treat the entire drag as one undoable operation.

### 11.3 Occupied destinations

Dragging or pasting may overwrite existing projectiles at destination
positions.

Overwritten projectiles are removed.

Projectiles outside destination positions remain unchanged.

Undo restores the previous arrangement, including overwritten events.

### 11.4 Timeline boundaries

Movement cannot place projectiles:

- Before tick zero.
- Outside the composition's valid arrival range.

Invalid moves are rejected without partially moving a group.

---

## 12. Keyboard Projectile Navigation

### 12.1 Eighth-note nudging

Left Arrow:

Move selected projectiles 48 ticks earlier.

Right Arrow:

Move selected projectiles 48 ticks later.

### 12.2 Downbeat navigation

Shift+Left and Shift+Right navigate measure downbeats.

Behavior depends on the current position.

| Position | Shift+Left | Shift+Right |
|---|---|---|
| Between downbeats | Current measure downbeat | Next measure downbeat |
| Exactly on downbeat | Previous measure downbeat | Next measure downbeat |

### 12.3 Occupied downbeats

If the target downbeat is occupied:

- Shift+Right searches forward in eighth-note increments.
- Shift+Left searches backward in eighth-note increments.

The first available position in the requested direction is used.

### 12.4 Group navigation

For multiple selected projectiles:

- Preserve relative spacing.
- Use the earliest selected projectile as the group's timing anchor.
- Search for a destination where the complete group fits.
- Do not overwrite unrelated projectiles during downbeat search.
- Treat the entire move as one undoable operation.

Ordinary arrow-key nudging retains the established overwrite behavior.

### 12.5 Changing meters

Downbeat navigation uses actual imported measure boundaries.

It must not assume four beats per measure.

### 12.6 Undo

Each completed keyboard move is one undoable action.

---

## 13. Copy and Paste

### 13.1 System clipboard

Projectile copy/paste uses the operating system clipboard.

The clipboard representation is structured, versioned JSON.

It contains:

- Relative arrival positions.
- Colors.
- Trajectories.
- Speeds.

It must not depend on absolute NES frame timestamps.

### 13.2 Copy

Cmd/Ctrl+C copies the selected projectiles.

Relative positions are calculated from the earliest selected arrival.

### 13.3 Paste

Cmd/Ctrl+V pastes the copied group at the selected timeline position.

The group:

- Preserves relative spacing.
- Preserves projectile properties.
- Snaps to the eighth-note grid.
- Receives new stable identifiers.

### 13.4 Overwriting

If destination positions are occupied, pasted projectiles replace
the existing projectiles.

No confirmation dialog is required.

The complete paste, including replacements, is one undoable operation.

### 13.5 Cross-project clipboard

Projectiles may be copied between projects, including after replacing the
active session. Simultaneous project windows are not required.

The destination project applies its own:

- Timeline boundaries.
- Tempo.
- Frame conversion.
- Projectile-capacity validation.

### 13.6 Invalid clipboard data

Unsupported or malformed clipboard data must not modify the project.

The editor should display a concise error.

---

## 14. Undo and Redo

### 14.1 Shortcuts

- Cmd/Ctrl+Z: Undo.
- Cmd/Ctrl+Shift+Z: Redo.

### 14.2 Undoable operations

Include:

- Projectile creation.
- Projectile deletion.
- Color changes.
- Speed changes.
- Trajectory changes.
- Dragging.
- Group movement.
- Keyboard nudging.
- Copy/paste.
- Tempo changes.
- Staff assignments.
- Instrument settings.
- MusicXML reimport (future enhancement).
- Project metadata changes.

### 14.3 Transaction boundaries

A completed drag is one operation.

A group paste is one operation.

In the future, a MusicXML reimport is one operation.

Undo must restore overwritten projectiles and associated state.

### 14.4 Validation

Undo and redo immediately recalculate relevant validation results.

Autosaving must not clear undo history during the current editing session.

---

## 15. Projectile Validation

### 15.1 Immediate validation

Projectile validation runs after every operation that may affect scheduling.

This includes:

- Placement.
- Movement.
- Deletion.
- Speed change.
- Trajectory change.
- Tempo change.
- Paste.
- Undo/redo.
- MusicXML reimport (future enhancement).

### 15.2 Capacity

The NES Rhythm Game supports no more than eight simultaneously active
projectiles.

The editor must calculate conservative projectile lifetimes using
the same rules as the NES game compiler.

Validation assumes:

- Successful hull admission.
- No interception.
- Travel through the opposite inner hull.

The editor must not estimate capacity from visual marker spacing alone.

### 15.3 Validation feedback

Invalid arrangements remain editable.

Warnings appear immediately.

Use:

- Exclamation marks centered above affected markers.
- Subtle highlighting of affected timeline intervals.
- Concise capacity warning text below the projectile lane, aligned with the
  first affected projectile where space allows.

Selecting a warning identifies the affected projectiles.
Closing the capacity warning hides the box until the capacity problem resolves
and recurs; the exclamation marks and interval highlighting remain visible.

Example:

"Too many simultaneous projectiles."

### 15.4 Export blocking

Blocking validation errors prevent Game Level export.

They do not prevent ordinary editing or saving.

Projectile-specific errors do not prevent standalone NES Music export.

### 15.5 Other scheduling errors

Validation must also detect:

- Duplicate arrival positions.
- Distinct arrival ticks quantizing to the same NES frame.
- Multiple projectiles requiring the same spawn frame.
- Invalid trajectory or speed values.
- Arrival times outside the composition.
- Timestamp overflow.
- Unsupported event density.

---

## 16. Playback Toolbar

### 16.1 Layout

A compact single-row toolbar appears above the timeline.

Controls:

- Rewind to beginning.
- Play.
- Stop.
- Musical position display.
- Tempo dropdown.
- Master volume button with a vertical slider popover.
- Playable NES Preview button.

Play uses a green triangle icon and Stop uses a red square icon.

### 16.2 Tempo

Available values:

30, 60, 90, 120, 150, 180, 210, 240 BPM.

Changing tempo:

- Changes music playback speed.
- Changes compiled projectile timing.
- Preserves musical tick positions.
- Preserves measure structure.
- Immediately recalculates projectile validation.

### 16.3 Master volume

Master volume is an integer from 0–100%, defaulting to 100%, with linear
amplitude scaling after the emulated NES APU mixer and stream-start fade.
Changes are smoothed and take effect during playback without restarting it;
at zero, playback and playhead timing continue silently.

The transport button matches the other transport buttons and shows an
ascending right-triangle ramp. Hovering transforms it into a same-width
vertical slider extending downward over the editor, with 100% at the top.
The popover closes on pointer exit unless dragging or keyboard interaction
retains focus. Enter or Space opens it; arrows, Home, and End adjust the
slider; Escape closes it and restores button focus. Its percentage is exposed
to assistive technology rather than displayed alongside the slider.

The application remembers volume across launches and projects. It is not
stored in projects, recovery, undo history, or exports.

### 16.4 Position display

Display the current musical position using measure and beat.

The display must account for changing meters.

---

## 17. Editor Audio Playback

### Phase 7C, 7D, and 7E transport

Phase 7C connects Play and Stop to the production compiler, JSNES APU adapter,
continuous PCM generator, and bounded Web Audio scheduler. Phase 7D adds active
seeking from the timeline ruler. Playback and seeking use the transient
playhead, which follows `AudioContext.currentTime` while audio is scheduled.
Stop, natural completion, and errors restore the original starting tick,
including after one or more seeks. Historical saved playhead fields are
ignored when opening and written as zero for compatibility.

Phase 7E connects Mute/Solo to pre-mixer channel gating. Mute takes precedence
over Solo, and changing effective audibility during playback replaces the
stream at the current audio-clock position. The replacement uses the existing
20 ms fade-in and reconstructs sustained notes from that tick; this also
restarts unaffected sustained channels because the APU stream is rebuilt.
Mute/Solo state does not affect project dirty state, recovery, or saved
settings, and historical values are ignored.

Play/Stop transport does not provide Pause/Resume. From playback initialization
until Stop, natural completion, or an error returns the transport to stopped,
project edits, Undo/Redo, Save/Save As, New/Open/Recent, Project Information,
and Welcome Screen navigation are disabled. The native File commands and Edit
menu are disabled as well; command dispatch independently enforces the lock.
An in-progress project operation prevents playback from starting. Closing the
window stops playback and retains normal unsaved-change protection.

Seeking, Rewind, Mute/Solo, master volume, inspection, selection, scrolling,
and zoom remain available. Scrolling and zoom during playback use a transient
view, without changing project history, fingerprints, or recovery. The
displayed view remains after stopping; a later stopped-state navigation saves
the new view normally. Pending projectile gestures, context menus, and
clipboard reads begun before playback cannot commit afterward.

Space starts playback or stops it and restores the original starting tick.
Focused controls retain their normal Space behavior; text entry, dialogs, and
modified shortcuts are not intercepted.

### 17.1 Audio engine

Editor playback must use authentic NES APU emulation.

It must reproduce the supported behavior of:

- Pulse 1.
- Pulse 2.
- Triangle.
- Noise.

Generic MIDI synthesizer playback is not acceptable as the primary
audio preview.

The preview should reflect the exported NES channel settings.

### 17.2 Immediate playback

Editor audio playback must not require compiling a complete NES ROM.

The editor should translate normalized musical events into commands
for its APU emulation component.

### 17.3 Playback from playhead

Users may position the playhead anywhere in the composition.

Clicking the timeline ruler while stopped sets the playhead without starting
audio. Clicking it during playback immediately cancels queued audio and
continues playback from the selected tick. The ruler's existing tick mapping
clamps pointer positions to the composition and rounds them to integer ticks.
Rewind and the W shortcut seek to the beginning in the same way, preserving
the original Play start as the restoration point during playback.

Pressing Play or Space begins playback from that position.

When Play begins inside a sustained note, restart it with a fresh attack and
play only its remaining duration. Do not fast-forward the APU through earlier
composition audio.

Active seeking uses the same frame-relative compiler as Play from a stopped
playhead. Sustained notes active at the destination restart with fresh attacks
and retain their original ending frames. Notes that have ended do not restart;
future events retain their absolute musical timing, and a rest stays silent
until its next event. A seek to the composition end completes playback without
scheduling zero-length audio.

Every new playback stream, including a seek, ramps its output from silence to
full level over 20 ms. The ramp spans the stream's contiguous audio buffers and
does not add delay to the selected musical position.

Every seek invalidates the previous playback generation, stops its queued
sources, and discards its scheduler and PCM generator before starting the new
stream. Rapid seeks replace one another; stale timers, source callbacks,
animation callbacks, and initialization promises cannot restart or stop the
latest stream. A failed seek stops playback, reports one nonblocking error,
and restores the original playback start.

Seeking immediately moves only the transient playhead. It does not modify
project data, create Undo/Redo entries or recovery snapshots, or affect either
export format.

### 17.4 Playhead movement

During playback:

- The playhead follows elapsed audio time using `AudioContext.currentTime`,
  including the scheduler's initial lead time.
- After a seek, a new scheduled audio start time and selected tick establish
  the position origin. Updates derive from the fixed tempo and that origin,
  rather than accumulated animation-frame intervals.
- The original tick captured by Play remains unchanged by all seeks and is
  restored by Stop, natural completion, and errors.
- The position is clamped to the composition duration.
- The timeline remains stationary initially.
- Scrolling begins when the playhead approaches the right edge.
- The playhead remains visible.
- Zoom does not change automatically.

A provisional scrolling threshold is approximately 80% of the visible
timeline width.

### 17.5 Pause and Resume

Pause and Resume are not supported by the basic Play/Stop transport.

Do not expose a Pause control.

### 17.6 Stop

Stop:

- Immediately cancels queued audio and stops playhead progression.
- Returns the playhead to the position where this playback began.

This allows repeated auditioning of excerpts without repositioning
the playhead.

### 17.7 End of composition

At the end of the composition:

- Wait for the final scheduled audio buffer to finish, then stop playback.
- Silence the APU preview.
- Return the playhead to the original starting position.

Trailing rests are part of the composition duration and play through.

### 17.8 Looping

Looping is not supported initially.

No region-loop selection interface is required.

### 17.9 Projectile display during playback

Projectile markers remain fixed to their musical positions.

They do not animate or travel toward the spacecraft.

The moving playhead indicates their scheduled arrival times.

---

## 18. Editor Audio Session

The single active editor session retains its own:

- Master volume.
- Mute and Solo states.
- Playback start position.
- Timeline view.

Playable NES previews are separate from this editor audio system.
Cross-window audio coordination is deferred with multi-window project
management.

---

## 19. Project Information

### 19.1 Dialog

Project metadata is edited in a Project Information dialog.

The dialog is accessible through:

- File menu.
- Composition title control.

### 19.2 Fields

Required:

- Title.
- Composer/Author.
- Level difficulty.

Optional:

- Description.

Difficulty values:

- Easy.
- Intermediate.
- Hard.
- Extreme.

Difficulty is informational only.

It is independent of the NES game's Easy/Normal/Hard timing windows.

Title and composer must contain non-whitespace text; leading and trailing
whitespace is trimmed on submission. The dialog limits each to 200 UTF-16 code
units and the optional description to 4,000. Existing longer values remain
readable but must be shortened before submitting the dialog. Validation
errors are shown inline.

Save Changes applies all fields as one undoable edit. Cancel, Escape, and the
close control discard the draft; an unchanged submission creates no edit.
Metadata changes participate in the normal dirty tracking and autosave.

New imports start with title `Untitled`, composer `Unknown`, and difficulty
`easy`; these placeholders can be changed through Project Information.

### 19.3 Window title

The application window title displays the composition title.

Examples:

- Meteor Storm | NES Music Level Editor
- Fugue in D Minor | NES Music Level Editor
- Untitled | NES Music Level Editor

The title updates when project metadata changes.

An unsaved-change indicator reflects changes not yet manually saved,
including changes captured by autosave.

---

## 20. Saving Projects

### 20.1 Project format

Each project is stored in one self-contained file.

Suggested extension:

`.pwnme`

The file contains all information necessary to reopen and edit the project
without the original MusicXML file.

Version 2 projects have a stable UUID preserved across Save, Save As, and
reopening. Opening validates the project before replacing the active session;
unsaved changes are protected by the existing Save, Discard Changes, or Cancel
prompt. Recent projects and Project Information are available through the
native File menu.

Opening a version 1 project requires saving an upgraded copy before editing.
Canceling the upgrade leaves the original file unchanged.

### 20.2 Autosave

Unsaved changes are automatically captured in a separate recovery snapshot.
Autosave does not overwrite the manually saved project or mark it saved.
It waits 30 seconds after the latest persistent edit; selection and other
transient interactions do not restart the timer.

Each project has a stable recovery identity and at most one committed
recovery snapshot. A successful autosave atomically replaces that project's
previous snapshot; a failed autosave preserves the previous valid snapshot.
Different projects have independent snapshots, not a history of autosaves.

Recovery storage failures, including insufficient disk space, must produce
a warning without interrupting ordinary editing. Autosave and recovery
snapshots are independent of undo/redo history.

Autosaving must not rebuild or export NES ROM data.

### 20.3 Manual saving

Cmd/Ctrl+S saves the project.

Save As creates an independent project file.

### 20.4 First save

New projects prompt for a filename and location when first saved.

Before the first explicit save, recovery data should protect against
unexpected application termination.

### 20.5 Crash recovery

The editor should preserve recoverable work after an unexpected crash.

Recovery must not silently overwrite a newer valid project file.

At startup, each recovery candidate requires an explicit Recover or Discard
Recovery decision. There is no Not Now option. Closing the application without
choosing does not discard recovery data. Recovered projects remain dirty and
require Save As, rather than automatically reusing the original project path.
The original path may be retained for reference but is not automatically
authorized for writing.

When multiple projects need recovery, each is considered separately. Before
recovering another project, save the previously recovered project with
Save As. Canceling or failing that save preserves the recoveries; the last
recovered project may remain open and dirty.

There is no global limit on projects with recovery snapshots. Unresolved
snapshots are not automatically deleted because of age, the number of
projects, or storage consumption. Discard Recovery deletes only the selected
project's snapshot; failures must be reported and the snapshot retained.
Restoring a snapshot does not itself delete it.

A successful manual Save or Save As may remove a snapshot only if the saved
project demonstrably includes all changes protected by that snapshot.
Explicitly discarding unsaved changes may remove the corresponding snapshot
when safe. Failed saves or restoration and canceled operations preserve
relevant recovery data. The current implementation conservatively retains
the snapshot when unsaved changes are discarded during project replacement.

### 20.6 External project-file changes

External modification detection is intentionally deferred beyond the initial
release. The editor does not watch open project files, notify users, reload or
merge external changes, or coordinate concurrent editors and resolve their
conflicts. The initial release uses one project in one window; monitoring and
conflict resolution are not justified by current requirements.

External changes are not automatically detected, and a later Save may
overwrite changes made since the project was opened. Users should avoid editing
the same project simultaneously in multiple applications. This limitation is
accepted for the initial release; validation, atomic saving, unsaved-change
protection, and crash recovery remain in place.

---

## 21. Reimporting MusicXML (Deferred)

Reimport is not part of Phase 6 or the initial release. This section describes
the intended behavior of a future enhancement.

### 21.1 Reimport command

Users may explicitly replace the imported MusicXML source.

Reimport requires confirmation.

### 21.2 Validation

The revised MusicXML must pass import validation before replacing
the current musical data.

If validation fails, leave the project unchanged.

### 21.3 Preserved information

Reimport preserves:

- Current editor tempo.
- Projectile arrival ticks.
- Projectile properties.
- Level metadata.
- Track settings where compatible.
- Staff assignments where corresponding parts can be identified.

### 21.4 Musical changes

The editor updates:

- Normalized notes.
- Measure boundaries.
- Time signatures.
- Expanded repeat structure.
- Composition duration.

Projectiles do not automatically move when measures are inserted or deleted.

### 21.5 Validation after reimport

Recalculate:

- Projectile positions relative to the new duration.
- Conservative projectile occupancy.
- Scheduling conflicts.
- Staff assignment compatibility.

Invalid projectiles remain editable and are highlighted.

### 21.6 Undo

Reimport is one undoable operation.

Undo restores the previous imported score and related project state.

---

## 22. NES Music Export

### 22.1 Command

File > Export NES Music

### 22.2 Format

Export versioned, human-readable JSON according to LEVEL-FORMAT.md.

Suggested filename:

`composition-title.music.json`

### 22.3 Contents

Include:

- Tempo.
- Musical duration.
- Time signatures.
- Four NES channels.
- Normalized notes.
- Instrument settings.
- Percussion configuration.

Exclude:

- Projectiles.
- Editor settings.
- Mute/Solo.
- Undo history.
- Original MusicXML.

### 22.4 Validation

Music export validates musical data independently of projectiles.

Projectile errors must not block music export.

---

## 23. NES Rhythm Game Level Export

### 23.1 Command

File > Export Game Level

### 23.2 Format

Export versioned, human-readable JSON according to LEVEL-FORMAT.md.

Suggested filename:

`composition-title.level.json`

### 23.3 Contents

Include:

- Complete reusable NES music data.
- Projectile events.
- Level metadata.
- Game-specific format identification.

### 23.4 Validation

Game Level export validates:

- Music compatibility.
- Projectile arrival grid.
- Unique arrivals.
- Trajectory and speed.
- Maximum eight active projectiles.
- Spawn timing.
- Composition boundaries.
- Supported event density.

### 23.5 Blocking errors

Blocking errors prevent export.

Nonblocking warnings permit export.

Invalid exports must not overwrite existing valid files.

### 23.6 Empty projectile levels

A level containing zero projectiles is valid.

Music-only levels may be used for previews, introductions, or credits.

No presentation graphics are required initially.

---

## 24. Export File Naming

Suggested filenames derive from the composition title.

Examples:

- `meteor-storm.music.json`
- `meteor-storm.level.json`

Rules:

- Lowercase.
- Hyphen-separated.
- Remove invalid filename characters.
- Allow editing in the Save dialog.
- Remember the last export location per profile.
- Confirm before overwriting existing files.

Exporting does not modify the editable project.

---

## 25. Playable NES Preview

### 25.1 Purpose

Playable preview tests the actual NES game.

It is separate from immediate editor audio playback.

### 25.2 Repository configuration

The user selects a local NES Rhythm Game repository.

The path is stored in application preferences.

The editor validates the repository's expected build tools.

The repository is not required for ordinary editing or music export.

### 25.3 Preview workflow

1. Capture the current in-memory project state.
2. Validate the game-specific level data.
3. Generate temporary export JSON.
4. Invoke the configured game's compiler.
5. Build a temporary NES ROM.
6. Launch the ROM in an embedded JSNES preview window.

No manual project save is required.

### 25.4 Temporary builds

Preview builds must not overwrite:

- Saved project files.
- Normal NES game build artifacts.
- Checked-in test fixtures.
- Game source files.

Build failures must preserve the previous successful preview ROM.

### 25.5 Preview window

The preview window supports:

- NES screen display.
- NES controller input.
- Authentic emulated NES audio.
- Restart.
- Rebuild Preview.
- Close.

### 25.6 Restart

Restart reloads the current compiled ROM.

It does not rebuild.

### 25.7 Rebuild Preview

Rebuild Preview:

- Captures the latest editor state.
- Validates it.
- Recompiles the temporary ROM.
- Restarts the emulator after a successful build.

Editor changes never trigger automatic ROM rebuilding.

### 25.8 Incomplete levels

Playable previews may contain:

- Zero projectiles.
- Partially authored projectile arrangements.
- Unmapped audio channels.

Technically invalid data remains blocked.

Examples include:

- More than eight simultaneous projectiles.
- Duplicate arrival times.
- Invalid scheduling.
- Unsupported audio data.

### 25.9 Error reporting

Compilation errors appear within the editor.

Errors should identify the responsible compiler stage where possible.

A failed rebuild must not destroy the last successful preview.

---

## 26. Single-Project Session

The editor holds one active project at a time. Replacing it requires safely
handling unsaved changes; the new session starts with its own:

- Project data.
- Autosave.
- Undo/redo.
- Timeline zoom.
- Scroll position.
- Staff assignments.
- Projectile selection.
- Playback position.

System clipboard, recent-project history, preferences, and configured NES
repository locations remain available across sessions. Multi-window project
management is deferred; the separate playable NES preview window remains in
scope.

---

## 27. Keyboard Shortcut Summary

| Shortcut | Action |
|---|---|
| Space | Play/Stop |
| W | Rewind to beginning |
| Left Arrow | Nudge selected projectiles one eighth earlier |
| Right Arrow | Nudge selected projectiles one eighth later |
| Shift+Left | Navigate selected projectiles to previous applicable downbeat |
| Shift+Right | Navigate selected projectiles to next downbeat |
| Delete/Backspace | Delete selected projectiles |
| Escape | Cancel an active projectile drag or menu; otherwise clear projectile selection |
| Cmd/Ctrl+A | Select all projectiles when projectile lane is active |
| Cmd/Ctrl+C | Copy selected projectiles |
| Cmd/Ctrl+V | Paste projectiles |
| Cmd/Ctrl+Z | Undo |
| Cmd/Ctrl+Shift+Z | Redo |
| Cmd/Ctrl+N | New project |
| Cmd/Ctrl+O | Open project |
| Cmd/Ctrl+S | Save project |
| Cmd/Ctrl+Shift+S | Save project as |
| Cmd/Ctrl+Q | Quit |
| Ctrl/Cmd+Wheel | Horizontal zoom |
| Mouse wheel | Horizontal scroll |
| Shift+Wheel | Horizontal scroll |

Shortcuts must not interfere with text entry, dialogs, or native menus.

---

## 28. Application Preferences

Global preferences include:

- Master volume.
- Recent-project history.
- Last project directory.
- Last export directory per profile.
- Configured NES game repository.
- Preview emulator settings where necessary.

Project-specific settings remain in the project file.

Global preferences must not alter exported NES music or gameplay data.
Master volume is stored independently of projects; invalid or unavailable
preferences default to 100%, and storage failures do not interrupt playback.

---

## 29. Validation and Error Presentation

### 29.1 Import errors

Display consolidated errors before accepting MusicXML.

### 29.2 Editing errors

Show immediate inline projectile warnings.

### 29.3 Export errors

Display consolidated profile-specific validation reports.

### 29.4 Build errors

Display compiler output and identify the failed stage.

### 29.5 Data integrity

Failed operations must not partially modify valid project data.

Undoable operations must restore their previous state completely.

---

## 30. Accessibility and Usability

The editor should support:

- Keyboard-accessible menus and controls.
- Visible keyboard focus.
- Tooltips for compact controls.
- Readable contrast in light and dark themes.
- Clear selection states.
- Warning indicators that do not rely on color alone.
- Accessible labels for Mute, Solo, volume, and duty controls.
- Keyboard alternatives to projectile dragging.

Red and blue projectile markers should remain distinguishable through
their labels, selection state, and contextual information.

The editor should remain usable at common laptop display sizes.

---

## 31. Initial Implementation Scope

The initial editor includes:

- Welcome screen.
- MusicXML import.
- Four NES music tracks.
- Projectile track.
- Staff assignments.
- Track-wide audio settings.
- Mute and Solo.
- Authentic NES audio preview.
- Timeline scrolling and zoom.
- Projectile placement and editing.
- Multiple selection.
- Copy/paste.
- Undo/redo.
- Immediate projectile validation.
- Project saving and autosave.
- Project metadata.
- NES Music export.
- NES Rhythm Game Level export.
- Playable NES preview.

---

## 32. Deferred Features

The following are outside the initial editor scope:

- MusicXML reimport.
- External project-file change detection and conflict resolution.
- Multi-window project management and cross-window audio coordination.
- Editing imported musical notes.
- Musical FX.
- Arpeggios.
- Portamento.
- Vibrato.
- Per-note volume automation.
- DPCM sample editing.
- Sound-effect authoring.
- Presentation editor.
- Timed text pages.
- Custom graphics.
- Timeline overview strip.
- Track-height resizing.
- Timeline looping.
- Plugin architecture.
- Additional game-specific exporters.
- Cartridge mapper selection.
- Automatic orchestration.

These features must not be implemented merely because the architecture
could eventually support them.

---

## 33. Functional Acceptance Tests

### 33.1 Import

- Valid MusicXML imports successfully.
- Invalid MusicXML produces consolidated errors.
- Repeat expansion preserves musical timing.
- Ties become sustained notes.
- Changing meters produce correct measure boundaries.
- Unsupported pitches and polyphony are rejected.
- Imported notes cannot be edited.

### 33.2 Track assignment

- Automatic initial assignments work.
- Noise is assigned only when a compatible part exists.
- Each MusicXML part can be assigned to one channel.
- None leaves a channel silent.
- Manual reassignment updates the piano roll and playback.

### 33.3 Timeline

- All five tracks remain horizontally aligned.
- Changing meters display correctly.
- Eighth-note snapping is exact.
- Zoom preserves its anchor.
- Horizontal scrolling remains synchronized.
- Playback scrolling keeps the playhead visible.

### 33.4 Projectile editing

- Clicking creates projectiles.
- Clicking existing markers toggles color.
- Right-click opens trajectory and speed controls.
- Hover displays the correct trajectory arrow.
- Dragging and keyboard nudging preserve valid timing.
- Group movement preserves relative spacing.
- Paste overwrites conflicting positions.
- Undo restores overwritten projectiles.

### 33.5 Validation

- Capacity warnings appear immediately.
- Exactly eight simultaneous projectiles are allowed.
- Nine simultaneous projectiles are rejected for export.
- Tempo changes recalculate occupancy.
- Invalid arrangements remain editable.
- Music-only export remains available when projectiles are invalid.

### 33.6 Audio playback

- All four channels produce authentic NES audio.
- Track settings affect playback.
- Mute and Solo work.
- Seeking reconstructs sustained notes.
- Stop returns to the saved playback start.
- Playback ends cleanly.
- Replacing the active project stops its editor audio.

### 33.7 Persistence

- Projects reopen without the original MusicXML file.
- Autosave preserves edits.
- Save As creates an independent project.
- Undo/redo works across editing operations.
- Opening or creating another project handles unsaved changes before replacement.

### 33.8 Export

- NES Music export is self-contained.
- Game Level export is self-contained.
- Exports use the correct format versions.
- Exported data is deterministic.
- Invalid exports do not overwrite valid files.
- Empty projectile levels export successfully.

### 33.9 Playable preview

- Current editor state is compiled.
- Temporary builds do not modify the game repository.
- JSNES launches the generated ROM.
- Restart does not rebuild.
- Rebuild uses the latest editor state.
- Failed builds preserve the last successful ROM.
- Gameplay timing matches the exported level.

---

## 34. Specification Dependencies

This document should be implemented alongside:

- LEVEL-FORMAT.md
- ARCHITECTURE.md
- DEVELOPMENT-GUIDELINES.md
- IMPLEMENTATION-STATUS.md

The NES Rhythm Game's existing documentation remains the compatibility
reference for:

- Musical timing.
- Projectile movement.
- Audio channel behavior.
- Runtime event limits.
- Frame-budget requirements.

The editor must not silently change established NES gameplay rules.

---

## 35. Status

This specification records the confirmed functional design for the
initial release of Pickle Waterfall's NES Music Level Editor.

It defines the intended behavior of the application, not a claim that
these features have already been implemented.

Implementation should proceed incrementally, with tests for each
completed subsystem.

The core objective is to provide a reliable, musically intuitive
environment for importing NES-compatible music, placing rhythm-game
projectiles, auditioning the arrangement, and exporting deterministic
level data.
