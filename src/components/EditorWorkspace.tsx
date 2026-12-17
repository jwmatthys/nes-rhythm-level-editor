import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { tickToMeasureBeat } from '../domain/musicalTiming'
import type {
  ChannelId,
  ImportedPart,
  NormalizedScore,
  TimeSignature,
} from '../domain/types'
import {
  createInitialEditorSession,
  editorSessionReducer,
  isPartCompatibleWithChannel,
  partForChannel,
} from '../app/editorSession'
import {
  buildTimelineGrid,
  type GridLine,
} from '../timeline/grid'
import {
  noteToRect,
  pitchScale,
  visibleNotes,
} from '../timeline/pianoRoll'
import {
  resizeViewport,
  setScrollX,
  tickAtClientPoint,
  visibleTickRange,
  zoomAroundAnchor,
  type TimelineViewport,
} from '../timeline/viewport'

const PROJECTILE_HEIGHT = 54
const MUSIC_TRACK_HEIGHT = 140
const RULER_HEIGHT = 42
const TRACKS: readonly {
  id: ChannelId
  label: string
  color: string
  pitchDomain?: readonly [number, number]
}[] = [
  { id: 'pulse1', label: 'Pulse 1', color: '#4585d8' },
  { id: 'pulse2', label: 'Pulse 2', color: '#9b6bd3' },
  { id: 'triangle', label: 'Triangle', color: '#42a779' },
  { id: 'noise', label: 'Noise', color: '#d58a45', pitchDomain: [48, 63] },
]

interface EditorWorkspaceProps {
  score: NormalizedScore
  browserFixture?: boolean
  onLoadAnother?: () => void
}

function partName(part: ImportedPart): string {
  return part.displayName.trim() || part.id
}

function formatPosition(tick: number, signatures: readonly TimeSignature[]): string {
  const position = tickToMeasureBeat(tick, signatures)
  return `Measure ${position.measure} · Beat ${position.beat}`
}

function Ruler({
  viewport,
  signatures,
  onSetPlayhead,
  playheadTick,
  position,
}: {
  viewport: TimelineViewport
  signatures: readonly TimeSignature[]
  onSetPlayhead: (tick: number) => void
  playheadTick: number
  position: string
}) {
  const lines = useMemo(
    () => buildTimelineGrid(viewport, signatures),
    [viewport, signatures],
  )

  function setFromPointer(event: React.MouseEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    onSetPlayhead(tickAtClientPoint(
      { x: event.clientX, y: event.clientY },
      viewport,
      bounds.left,
    ))
  }

  return (
    <svg
      className="timeline-ruler"
      data-testid="timeline-ruler"
      role="img"
      aria-label={`Musical ruler. ${position}. Click to move the playhead.`}
      viewBox={`0 0 ${Math.max(viewport.viewportWidth, 1)} ${RULER_HEIGHT}`}
      preserveAspectRatio="none"
      onClick={setFromPointer}
    >
      <rect width="100%" height={RULER_HEIGHT} className="ruler-background" />
      {lines.map((line) => (
        <g key={line.tick}>
          <line
            x1={line.x}
            x2={line.x}
            y1={line.kind === 'measure' || line.kind === 'meter' ? 18 : 30}
            y2={RULER_HEIGHT}
            className={`grid-line grid-line-${line.kind}`}
          />
          {line.measureNumber !== undefined && (
            <text x={line.x + 5} y="14" className="measure-label">
              {line.measureNumber}
            </text>
          )}
          {line.kind === 'meter' && line.tick > 0 && (
            <text x={line.x + 5} y="36" className="meter-label">
              {signatures.find((signature) => signature.tick === line.tick)?.numerator}/4
            </text>
          )}
        </g>
      ))}
      <line
        x1={playheadTick * viewport.pixelsPerTick - viewport.scrollX}
        x2={playheadTick * viewport.pixelsPerTick - viewport.scrollX}
        y1="0"
        y2={RULER_HEIGHT}
        className="playhead-line"
      />
    </svg>
  )
}

function midiName(pitch: number): string {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
  return `${names[pitch % 12]}${Math.floor(pitch / 12) - 1}`
}

function TrackLane({
  channel,
  color,
  label,
  part,
  viewport,
  lines,
  playheadTick,
  pitchDomain,
  onSetPlayhead,
}: {
  channel?: ChannelId
  color?: string
  label: string
  part?: ImportedPart
  viewport: TimelineViewport
  lines: readonly GridLine[]
  playheadTick: number
  pitchDomain?: readonly [number, number]
  onSetPlayhead?: (tick: number) => void
}) {
  const height = channel ? MUSIC_TRACK_HEIGHT : PROJECTILE_HEIGHT
  const visible = visibleNotes(part, visibleTickRange(viewport))
  const scale = pitchScale(part?.notes ?? [], height, pitchDomain)

  return (
    <svg
      className={`track-lane ${channel ? `track-lane-${channel}` : 'track-lane-projectiles'}`}
      data-testid={`track-${channel ?? 'projectiles'}`}
      role="group"
      aria-label={`${label} track`}
      viewBox={`0 0 ${Math.max(viewport.viewportWidth, 1)} ${height}`}
      preserveAspectRatio="none"
      onClick={onSetPlayhead ? (event) => {
        const bounds = event.currentTarget.getBoundingClientRect()
        onSetPlayhead(tickAtClientPoint(
          { x: event.clientX, y: event.clientY },
          viewport,
          bounds.left,
        ))
      } : undefined}
    >
      <rect width="100%" height={height} className="lane-background" />
      {channel && part && (
        <>
          {Array.from(
            { length: scale.maxPitch - scale.minPitch + 1 },
            (_, index) => {
              const pitch = scale.minPitch + index
              const y = height - scale.top - (index + 1) * scale.rowHeight
              return (
                <g key={pitch}>
                  {pitch % 12 === 0 && (
                    <rect
                      x="0"
                      y={y}
                      width="100%"
                      height={scale.rowHeight}
                      className="octave-band"
                    />
                  )}
                  {scale.rowHeight >= 7 && pitch % 12 === 0 && (
                    <text x="5" y={y + Math.min(scale.rowHeight - 1, 10)} className="pitch-label">
                      {midiName(pitch)}
                    </text>
                  )}
                </g>
              )
            },
          )}
        </>
      )}
      {lines.map((line) => (
        <line
          key={line.tick}
          x1={line.x}
          x2={line.x}
          y1="0"
          y2={height}
          className={`grid-line grid-line-${line.kind}`}
        />
      ))}
      {channel && visible.map((note) => {
        const rect = noteToRect(
          note,
          scale,
          height,
          viewport.scrollX,
          viewport.pixelsPerTick,
          color ?? '#4585d8',
        )
        const tooltip = channel === 'noise'
          ? `${midiName(note.midiPitch)} · MIDI ${note.midiPitch} · NES noise period ${63 - note.midiPitch}`
          : `${midiName(note.midiPitch)} · MIDI ${note.midiPitch}`
        return (
          <g
            key={note.id}
            className="note-readonly"
            role="img"
            aria-label={`${tooltip}, onset ${note.onsetTick}, duration ${note.durationTicks} ticks`}
            tabIndex={0}
          >
            <title>{tooltip}</title>
            <rect
              x={rect.x}
              y={rect.y}
              width={rect.width}
              height={rect.height}
              rx="3"
              fill={rect.color}
            />
            {rect.width > 40 && scale.rowHeight > 10 && (
              <text x={rect.x + 6} y={rect.y + Math.min(rect.height - 2, 13)} className="note-label">
                {midiName(note.midiPitch)}
              </text>
            )}
          </g>
        )
      })}
      <line
        x1={playheadTick * viewport.pixelsPerTick - viewport.scrollX}
        x2={playheadTick * viewport.pixelsPerTick - viewport.scrollX}
        y1="0"
        y2={height}
        className="playhead-line"
      />
    </svg>
  )
}

function TrackControls({
  channel,
  label,
  color,
  session,
  dispatch,
  parts,
}: {
  channel?: ChannelId
  label: string
  color?: string
  session: ReturnType<typeof createInitialEditorSession>
  dispatch: React.Dispatch<Parameters<typeof editorSessionReducer>[1]>
  parts: readonly ImportedPart[]
}) {
  const height = channel ? MUSIC_TRACK_HEIGHT : PROJECTILE_HEIGHT
  if (!channel) {
    return (
      <div className="track-control projectile-control" style={{ height }}>
        <span className="track-swatch neutral-swatch" />
        <strong>{label}</strong>
        <span className="empty-lane-hint">No events</span>
      </div>
    )
  }
  const assignedId = session.channels[channel].assignedPartId
  const compatibleParts = parts.filter((part) =>
    isPartCompatibleWithChannel(part, channel),
  )
  const currentPart = partForChannel(parts, channel, session.channels)
  const otherAssignments = new Set(
    (['pulse1', 'pulse2', 'triangle', 'noise'] as const)
      .filter((other) => other !== channel)
      .map((other) => session.channels[other].assignedPartId)
      .filter((partId): partId is string => partId !== null),
  )

  return (
    <section
      className="track-control"
      style={{ height }}
      aria-label={`${label} controls`}
      data-testid={`controls-${channel}`}
    >
      <header className="track-control-heading">
        <span className="track-swatch" style={{ backgroundColor: color }} />
        <strong>{label}</strong>
        {currentPart && <small title={`Part ID: ${currentPart.id}`}>{partName(currentPart)}</small>}
      </header>
      <label className="control-field">
        <span>MusicXML part</span>
        <select
          aria-label={`${label} staff assignment`}
          value={assignedId ?? ''}
          onChange={(event) => dispatch({
            type: 'assign-part',
            channel,
            partId: event.target.value || null,
          })}
        >
          <option value="">None</option>
          {compatibleParts.map((part) => (
            <option
              key={part.id}
              value={part.id}
              disabled={otherAssignments.has(part.id)}
            >
              {partName(part)}{otherAssignments.has(part.id) ? ' (assigned)' : ''}
            </option>
          ))}
        </select>
      </label>
      {channel === 'pulse1' || channel === 'pulse2' ? (
        <>
          <label className="control-field compact-field">
            <span>Duty</span>
            <select
              aria-label={`${label} duty cycle`}
              value={session.channels[channel].duty}
              onChange={(event) => dispatch({
                type: 'set-pulse-duty',
                channel,
                duty: Number(event.target.value) as 12.5 | 25 | 50 | 75,
              })}
            >
              {[12.5, 25, 50, 75].map((duty) => (
                <option key={duty} value={duty}>{duty}%</option>
              ))}
            </select>
          </label>
          <label className="volume-control">
            <span>Volume <output>{session.channels[channel].volume}</output></span>
            <input
              aria-label={`${label} volume`}
              type="range"
              min="1"
              max="15"
              value={session.channels[channel].volume}
              onChange={(event) => dispatch({
                type: 'set-pulse-volume',
                channel,
                volume: Number(event.target.value),
              })}
            />
          </label>
        </>
      ) : channel === 'noise' ? (
        <div className="noise-settings">
          <label className="volume-control">
            <span>Volume <output>{session.channels.noise.volume}</output></span>
            <input
              aria-label="Noise volume"
              type="range"
              min="1"
              max="15"
              value={session.channels.noise.volume}
              onChange={(event) => dispatch({
                type: 'set-noise-volume',
                volume: Number(event.target.value),
              })}
            />
          </label>
          <label className="control-field compact-field">
            <span>Burst</span>
            <select
              aria-label="Noise burst duration"
              value={session.channels.noise.burstFrames}
              onChange={(event) => dispatch({
                type: 'set-noise-burst',
                burstFrames: Number(event.target.value) as 3 | 6 | 9 | 12 | 15,
              })}
            >
              {[3, 6, 9, 12, 15].map((frames) => (
                <option key={frames} value={frames}>{frames} frames</option>
              ))}
            </select>
          </label>
          <label className="control-field compact-field">
            <span>Envelope</span>
            <select
              aria-label="Noise envelope"
              value={session.channels.noise.envelope}
              onChange={(event) => dispatch({
                type: 'set-noise-envelope',
                envelope: event.target.value as 'constant' | 'hardwareDecay',
              })}
            >
              <option value="constant">Constant</option>
              <option value="hardwareDecay">Hardware Decay</option>
            </select>
          </label>
        </div>
      ) : null}
      <div className="preview-toggles" aria-label={`${label} preview controls`}>
        <button
          type="button"
          className={session.previewTracks[channel].muted ? 'toggle active' : 'toggle'}
          aria-pressed={session.previewTracks[channel].muted}
          aria-label={`Mute ${label}`}
          title="Preview mute (audio preview is not implemented)"
          onClick={() => dispatch({ type: 'toggle-mute', channel })}
        >
          Mute
        </button>
        <button
          type="button"
          className={session.previewTracks[channel].solo ? 'toggle active' : 'toggle'}
          aria-pressed={session.previewTracks[channel].solo}
          aria-label={`Solo ${label}`}
          title="Preview solo (audio preview is not implemented)"
          onClick={() => dispatch({ type: 'toggle-solo', channel })}
        >
          Solo
        </button>
      </div>
    </section>
  )
}

export function EditorWorkspace({
  score,
  browserFixture = false,
  onLoadAnother,
}: EditorWorkspaceProps) {
  const [session, dispatch] = useReducer(
    editorSessionReducer,
    score,
    createInitialEditorSession,
  )
  const [viewport, setViewport] = useState<TimelineViewport>({
    scrollX: 0,
    pixelsPerTick: 0.6,
    viewportWidth: 0,
    durationTicks: score.timing.durationTicks,
  })
  const timelineRef = useRef<HTMLDivElement>(null)
  const initialFitDone = useRef(false)
  const measureBoundaries = useMemo(
    () => buildTimelineGrid({
      scrollX: 0,
      pixelsPerTick: 1,
      viewportWidth: Math.max(1, score.timing.durationTicks),
      durationTicks: score.timing.durationTicks,
    }, score.timing.timeSignatures),
    [score.timing.durationTicks, score.timing.timeSignatures],
  ).filter((line) => line.measureNumber !== undefined)
  const firstFourMeasureTicks = measureBoundaries[
    Math.min(4, measureBoundaries.length - 1)
  ]?.tick ?? score.timing.durationTicks
  const defaultVisibleTicks = Math.max(48, Math.min(
    score.timing.durationTicks || 384,
    firstFourMeasureTicks || 384,
  ))

  useEffect(() => {
    const element = timelineRef.current
    if (!element) return
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? element.clientWidth
      setViewport((current) => resizeViewport(current, width))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (viewport.viewportWidth <= 0 || initialFitDone.current) return
    initialFitDone.current = true
    const scale = Math.max(10 / 48, viewport.viewportWidth / defaultVisibleTicks)
    setViewport((current) => ({
      ...current,
      pixelsPerTick: scale,
      scrollX: 0,
    }))
  }, [defaultVisibleTicks, viewport.viewportWidth])

  const gridLines = useMemo(
    () => buildTimelineGrid(viewport, score.timing.timeSignatures),
    [viewport, score.timing.timeSignatures],
  )
  const position = formatPosition(session.playheadTick, score.timing.timeSignatures)
  const maxScroll = Math.max(
    0,
    score.timing.durationTicks * viewport.pixelsPerTick - viewport.viewportWidth,
  )

  function setPlayhead(tick: number) {
    dispatch({ type: 'set-playhead', tick })
  }

  function zoomTo(requestedScale: number, anchorX: number) {
    setViewport((current) => zoomAroundAnchor(current, requestedScale, anchorX))
  }

  function zoomButton(factor: number) {
    const playheadX = session.playheadTick * viewport.pixelsPerTick - viewport.scrollX
    const anchorX = playheadX >= 0 && playheadX <= viewport.viewportWidth
      ? playheadX
      : viewport.viewportWidth / 2
    zoomTo(viewport.pixelsPerTick * factor, anchorX)
  }

  function handleWheel(event: React.WheelEvent<HTMLDivElement>) {
    event.preventDefault()
    if (event.ctrlKey || event.metaKey) {
      const bounds = event.currentTarget.getBoundingClientRect()
      zoomTo(
        viewport.pixelsPerTick * Math.exp(-event.deltaY * 0.002),
        event.clientX - bounds.left,
      )
      return
    }
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY)
      ? event.deltaX
      : event.deltaY
    setViewport((current) => setScrollX(current, current.scrollX + delta))
  }

  return (
    <main className="editor-shell">
      <header className="editor-toolbar">
        <div className="toolbar-brand">
          <button type="button" className="back-button" onClick={onLoadAnother}>
            ←
            <span className="sr-only">Return to welcome screen</span>
          </button>
          <div>
            <strong>NES Music Editor</strong>
            {browserFixture && <span className="fixture-badge">Browser fixture</span>}
          </div>
        </div>
        <div className="toolbar-position" aria-live="polite" data-testid="position-display">
          {position}
          <span>{session.playheadTick} ticks</span>
        </div>
        <label className="toolbar-tempo">
          <span>Tempo</span>
          <select
            aria-label="Tempo"
            value={session.tempo}
            onChange={(event) => dispatch({
              type: 'set-tempo',
              tempo: Number(event.target.value),
            })}
          >
            {[30, 60, 90, 120, 150, 180, 210, 240].map((bpm) => (
              <option key={bpm} value={bpm}>{bpm} BPM</option>
            ))}
          </select>
        </label>
        <div className="toolbar-playback" aria-label="Playback controls">
          <button type="button" disabled title="Audio playback is planned for a later phase">
            Play
          </button>
          <button type="button" disabled title="Audio playback is planned for a later phase">
            Stop
          </button>
        </div>
        {onLoadAnother && (
          <button type="button" className="secondary-button" onClick={onLoadAnother}>
            New Project
          </button>
        )}
      </header>

      <section className="workspace-body" aria-label="Music editor workspace">
        <aside className="track-controls-column" aria-label="Track controls">
          <div className="controls-ruler-spacer" style={{ height: RULER_HEIGHT }}>
            Track controls
          </div>
          <TrackControls label="Projectiles" session={session} dispatch={dispatch} parts={score.parts} />
          {TRACKS.map((track) => (
            <TrackControls
              key={track.id}
              channel={track.id}
              label={track.label}
              color={track.color}
              session={session}
              dispatch={dispatch}
              parts={score.parts}
            />
          ))}
        </aside>

        <section className="timeline-column" aria-label="Shared musical timeline">
          <div
            ref={timelineRef}
            className="timeline-viewport"
            data-testid="timeline-viewport"
            onWheel={handleWheel}
          >
            <Ruler
              viewport={viewport}
              signatures={score.timing.timeSignatures}
              onSetPlayhead={setPlayhead}
              playheadTick={session.playheadTick}
              position={position}
            />
            <TrackLane
              label="Projectiles"
              viewport={viewport}
              lines={gridLines}
              playheadTick={session.playheadTick}
            />
            {TRACKS.map((track) => (
              <TrackLane
                key={track.id}
                channel={track.id}
                color={track.color}
                label={track.label}
                part={partForChannel(score.parts, track.id, session.channels)}
                viewport={viewport}
                lines={gridLines}
                playheadTick={session.playheadTick}
                pitchDomain={track.pitchDomain}
              />
            ))}
          </div>
          <div className="timeline-footer">
            <label className="sr-only" htmlFor="timeline-scroll">Horizontal timeline scroll</label>
            <input
              id="timeline-scroll"
              data-testid="timeline-scroll"
              className="timeline-scroll"
              type="range"
              min="0"
              max={maxScroll}
              step="1"
              value={Math.min(maxScroll, viewport.scrollX)}
              onChange={(event) => setViewport((current) =>
                setScrollX(current, Number(event.target.value)))}
            />
            <div className="zoom-controls" aria-label="Timeline zoom">
              <button
                type="button"
                aria-label="Zoom out"
                title="Zoom out"
                onClick={() => zoomButton(1 / 1.2)}
              >
                −
              </button>
              <span>{Math.round(viewport.pixelsPerTick * 96)} px/quarter</span>
              <button
                type="button"
                aria-label="Zoom in"
                title="Zoom in"
                onClick={() => zoomButton(1.2)}
              >
                +
              </button>
            </div>
          </div>
        </section>
      </section>
      <footer className="editor-statusbar">
        <span>{score.parts.length} imported parts</span>
        <span>{score.timing.durationTicks} ticks · 96 PPQ</span>
        <span>Notes are read-only</span>
      </footer>
    </main>
  )
}
