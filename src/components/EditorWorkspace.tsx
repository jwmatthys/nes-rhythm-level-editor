import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { ProjectileLane } from './ProjectileLane'
import { MasterVolumeControl } from './MasterVolumeControl'
import { tickToMeasureBeat } from '../domain/musicalTiming'
import { PlaybackController } from '../audio/playbackController'
import { resolveChannelAudibility } from '../audio/resolveChannelAudibility'
import type {
  PlaybackControllerOptions,
  PlaybackNotice,
  PlaybackState,
} from '../audio/playbackController'
import type {
  ChannelId,
  ImportedPart,
  NormalizedScore,
  TimeSignature,
} from '../domain/types'
import {
  createInitialEditorSession,
  type EditorSessionAction,
  isPartCompatibleWithChannel,
  partForChannel,
} from '../app/editorSession'
import { ProjectSession } from '../app/projectSession'
import {
  buildTimelineGrid,
  type GridLine,
} from '../timeline/grid'
import {
  alignPitchScales,
  noteToRect,
  pitchScale,
  visibleNotes,
  type PitchScale,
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
  projectSession?: ProjectSession
  browserFixture?: boolean
  showProjectStatus?: boolean
  informationOpen?: boolean
  informationDisabled?: boolean
  canStartPlayback?: () => boolean
  onPlaybackStateChange?: (state: PlaybackState) => void
  onProjectInformation?: () => void
  onPlaybackNotice?: (notice: PlaybackNotice | null) => void
  masterVolume?: number
  onMasterVolumeChange?: (value: number) => void
  playbackOptions?: Pick<
    PlaybackControllerOptions,
    'audioContextFactory' | 'generatorFactory' | 'animationFrames' | 'schedulerOptions'
  >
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
      aria-label={`Musical ruler. ${position}. Click to move or seek the playhead.`}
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
  scale,
  onSetPlayhead,
}: {
  channel?: ChannelId
  color?: string
  label: string
  part?: ImportedPart
  viewport: TimelineViewport
  lines: readonly GridLine[]
  playheadTick: number
  scale?: PitchScale
  onSetPlayhead?: (tick: number) => void
}) {
  const height = channel ? MUSIC_TRACK_HEIGHT : PROJECTILE_HEIGHT
  const visible = visibleNotes(part, visibleTickRange(viewport))
  const trackScale = scale ?? pitchScale([], height)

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
            { length: trackScale.maxPitch - trackScale.minPitch + 1 },
            (_, index) => {
              const pitch = trackScale.minPitch + index
              const y = height - trackScale.top - (index + 1) * trackScale.rowHeight
              return (
                <g key={pitch}>
                  {pitch % 12 === 0 && (
                    <rect
                      x="0"
                      y={y}
                      width="100%"
                      height={trackScale.rowHeight}
                      className="octave-band"
                    />
                  )}
                  {trackScale.rowHeight >= 7 && pitch % 12 === 0 && (
                    <text x="5" y={y + Math.min(trackScale.rowHeight - 1, 10)} className="pitch-label">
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
          trackScale,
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
            {rect.width > 40 && trackScale.rowHeight > 10 && (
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

type PreviewToggleAction = Extract<EditorSessionAction, { type: 'toggle-mute' | 'toggle-solo' }>

function TrackControls({
  channel,
  label,
  color,
  session,
  dispatch,
  onPreviewToggle,
  parts,
  editingLocked,
}: {
  channel?: ChannelId
  label: string
  color?: string
  session: ReturnType<typeof createInitialEditorSession>
  dispatch: React.Dispatch<EditorSessionAction>
  onPreviewToggle: (action: PreviewToggleAction) => void
  parts: readonly ImportedPart[]
  editingLocked: boolean
}) {
  if (!channel) {
    return (
      <div className="track-control projectile-control" style={{ height: PROJECTILE_HEIGHT }}>
        <span className="track-swatch neutral-swatch" />
        <strong>{label}</strong>
        <span className="empty-lane-hint">{session.projectiles.length} events</span>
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
      aria-label={`${label} controls`}
      data-testid={`controls-${channel}`}
    >
      <header className="track-control-heading">
        <span className="track-swatch" style={{ backgroundColor: color }} />
        <strong>{label}</strong>
        {currentPart && <small title={`Part ID: ${currentPart.id}`}>{partName(currentPart)}</small>}
        <div className="preview-toggles" aria-label={`${label} preview controls`}>
          <button
            type="button"
            className={session.previewTracks[channel].muted ? 'toggle active' : 'toggle'}
            aria-pressed={session.previewTracks[channel].muted}
            aria-label={`Mute ${label}`}
            title="Mute this channel in audio preview"
            onClick={() => onPreviewToggle({ type: 'toggle-mute', channel })}
          >
            M
          </button>
          <button
            type="button"
            className={session.previewTracks[channel].solo ? 'toggle solo-toggle active' : 'toggle solo-toggle'}
            aria-pressed={session.previewTracks[channel].solo}
            aria-label={`Solo ${label}`}
            title="Solo this channel in audio preview"
            onClick={() => onPreviewToggle({ type: 'toggle-solo', channel })}
          >
            S
          </button>
        </div>
      </header>
      <label className="control-field">
        <span>MusicXML part</span>
        <select
          aria-label={`${label} staff assignment`}
          disabled={editingLocked}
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
              disabled={editingLocked}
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
              disabled={editingLocked}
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
              disabled={editingLocked}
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
              disabled={editingLocked}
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
              disabled={editingLocked}
              value={session.channels.noise.envelope}
              onChange={(event) => dispatch({
                type: 'set-noise-envelope',
                envelope: event.target.value as 'constant' | 'hardwareDecay',
              })}
            >
              <option value="constant">Sustain</option>
              <option value="hardwareDecay">Decay</option>
            </select>
          </label>
        </div>
      ) : null}
    </section>
  )
}

export function EditorWorkspace({
  score: initialScore,
  projectSession,
  browserFixture = false,
  showProjectStatus = false,
  informationOpen = false,
  informationDisabled = false,
  canStartPlayback,
  onPlaybackStateChange,
  onProjectInformation,
  onPlaybackNotice,
  masterVolume = 100,
  onMasterVolumeChange,
  playbackOptions,
}: EditorWorkspaceProps) {
  const [controller] = useState(() => projectSession ?? new ProjectSession(createInitialEditorSession(initialScore)))
  const { session, generation, path, saving } = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const dirty = controller.isDirty()
  const score = session.score
  const dispatch = controller.dispatch
  const [playbackState, setPlaybackState] = useState<PlaybackState>('stopped')
  const [localPlaybackNotice, setLocalPlaybackNotice] = useState<PlaybackNotice | null>(null)
  const playbackController = useRef<PlaybackController | null>(null)
  const playbackNoticeHandler = useRef(onPlaybackNotice)
  const playbackOptionsValue = useRef(playbackOptions)
  const playbackStateHandler = useRef(onPlaybackStateChange)
  playbackStateHandler.current = onPlaybackStateChange
  const masterVolumeValue = useRef(masterVolume)
  masterVolumeValue.current = masterVolume
  playbackNoticeHandler.current = onPlaybackNotice
  const projectGeneration = useRef(generation)
  const [viewportWidth, setViewportWidth] = useState(0)
  const [previewView, setPreviewView] = useState<{ generation: number; view: typeof session.view } | null>(null)
  const previewViewRef = useRef<typeof previewView>(null)
  const displayedView = previewView?.generation === generation ? previewView.view : session.view
  const viewport: TimelineViewport = useMemo(() => {
    const saved = {
      scrollX: displayedView.horizontalScroll,
      pixelsPerTick: displayedView.zoom,
      viewportWidth,
      durationTicks: score.timing.durationTicks,
    }
    return viewportWidth > 0 ? resizeViewport(saved, viewportWidth) : saved
  }, [displayedView, viewportWidth, score.timing.durationTicks])
  const timelineRef = useRef<HTMLDivElement>(null)
  const scrollbarRef = useRef<HTMLDivElement>(null)
  const workspaceRef = useRef<HTMLElement>(null)
  const initialFitDone = useRef(session.restoredView)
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

  useLayoutEffect(() => {
    workspaceRef.current?.focus()
  }, [])

  useEffect(() => {
    const transport = new PlaybackController({
      ...playbackOptionsValue.current,
      onPosition: (tick) => controller.dispatch({ type: 'set-playhead', tick }),
      onStateChange: (state) => {
        if (state === 'starting') controller.playbackStarting()
        setPlaybackState(state)
        playbackStateHandler.current?.(state)
      },
      onNotice: (notice) => {
        if (playbackNoticeHandler.current) playbackNoticeHandler.current(notice)
        else setLocalPlaybackNotice(notice)
      },
    })
    transport.setMasterVolume(masterVolumeValue.current)
    playbackController.current = transport
    controller.bindPlayback(transport)
    const teardown = () => transport.dispose()
    window.addEventListener('pagehide', teardown)
    window.addEventListener('beforeunload', teardown)
    return () => {
      window.removeEventListener('pagehide', teardown)
      window.removeEventListener('beforeunload', teardown)
      transport.dispose()
      controller.bindPlayback(null)
      if (playbackController.current === transport) playbackController.current = null
    }
  }, [controller])

  useEffect(() => {
    playbackController.current?.setMasterVolume(masterVolume)
  }, [masterVolume])

  useEffect(() => {
    if (projectGeneration.current === generation) return
    projectGeneration.current = generation
    playbackController.current?.stop({ restorePosition: false })
    playbackNoticeHandler.current?.(null)
    setLocalPlaybackNotice(null)
  }, [generation])

  useEffect(() => {
    const title = `${session.metadata.title}${dirty ? ' *' : ''} | NES Music Level Editor`
    document.title = title
    if (isTauri()) {
      void getCurrentWindow().setTitle(title).catch((error: unknown) => {
        console.error('Could not update the window title:', error)
      })
    }
  }, [session.metadata.title, dirty])

  useEffect(() => {
    const element = timelineRef.current
    if (!element) return
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? element.clientWidth
      const current = controller.getSnapshot().session
      if (width > 0 && !initialFitDone.current) {
        initialFitDone.current = true
        const scale = Math.max(10 / 48, width / defaultVisibleTicks)
        const next = zoomAroundAnchor({
          scrollX: 0,
          pixelsPerTick: current.view.zoom,
          viewportWidth: width,
          durationTicks: current.score.timing.durationTicks,
        }, scale, 0)
        dispatch({ type: 'set-view', zoom: next.pixelsPerTick, horizontalScroll: next.scrollX })
      }
      setViewportWidth(width)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [controller, defaultVisibleTicks, dispatch, generation])

  const gridLines = useMemo(
    () => buildTimelineGrid(viewport, score.timing.timeSignatures),
    [viewport, score.timing.timeSignatures],
  )
  const trackScales = useMemo(() => alignPitchScales(
    TRACKS.map((track) => pitchScale(
      partForChannel(score.parts, track.id, session.channels)?.notes ?? [],
      MUSIC_TRACK_HEIGHT,
      track.pitchDomain,
    )),
    MUSIC_TRACK_HEIGHT,
  ), [score.parts, session.channels])
  const position = formatPosition(session.playheadTick, score.timing.timeSignatures)
  const maxScroll = Math.max(
    0,
    score.timing.durationTicks * viewport.pixelsPerTick - viewport.viewportWidth,
  )
  const scrollbarContentWidth = viewport.viewportWidth > 0
    ? Math.max(100, score.timing.durationTicks * viewport.pixelsPerTick / viewport.viewportWidth * 100)
    : 100

  useLayoutEffect(() => {
    const scrollbar = scrollbarRef.current
    if (!scrollbar) return
    const scrollableWidth = scrollbar.scrollWidth - scrollbar.clientWidth
    const position = maxScroll > 0 ? viewport.scrollX / maxScroll * scrollableWidth : 0
    if (Math.abs(scrollbar.scrollLeft - position) > 0.5) scrollbar.scrollLeft = position
  }, [maxScroll, viewport.scrollX, scrollbarContentWidth])

  const setPlayhead = useCallback((tick: number) => {
    const transport = playbackController.current
    if (transport?.state === 'playing' || transport?.state === 'starting') {
      transport.seek(tick)
    } else if (transport?.state === 'stopped') {
      dispatch({ type: 'set-playhead', tick })
    }
  }, [dispatch])

  function togglePreview(action: PreviewToggleAction) {
    dispatch(action)
    playbackController.current?.setChannelAudibility(
      resolveChannelAudibility(controller.getSnapshot().session.previewTracks),
    )
  }

  const play = useCallback(() => {
    if (controller.getSnapshot().saving || (canStartPlayback && !canStartPlayback())) return
    const current = controller.getSnapshot().session
    if (!playbackController.current) return
    if (playbackNoticeHandler.current) playbackNoticeHandler.current(null)
    else setLocalPlaybackNotice(null)
    void playbackController.current.play({
      score: current.score,
      tempo: current.tempo,
      channels: current.channels,
      audibility: resolveChannelAudibility(current.previewTracks),
    }, current.playheadTick)
  }, [controller, canStartPlayback])

  useEffect(() => {
    function handlePlaybackShortcut(event: KeyboardEvent) {
      const rewind = event.key.toLowerCase() === 'w'
      if (event.defaultPrevented || (event.key !== ' ' && !rewind) || event.altKey || event.ctrlKey ||
        event.metaKey || event.shiftKey || informationOpen ||
        document.querySelector('[role="dialog"], dialog[open]')) return
      const target = event.target
      if (target instanceof Element && target.closest(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"]), ' +
        '[role="textbox"], [role="combobox"], [role="spinbutton"]',
      )) return
      if (!rewind && target instanceof Element && target.closest(
        'button, a[href], ' +
        '[role="button"], [role="slider"], [role="menuitem"]',
      )) return
      const transport = playbackController.current
      if (!transport) return
      event.preventDefault()
      if (event.repeat) return
      if (rewind) setPlayhead(0)
      else if (transport.state === 'stopped') play()
      else if (transport.state === 'starting' || transport.state === 'playing') transport.stop()
    }

    window.addEventListener('keydown', handlePlaybackShortcut)
    return () => window.removeEventListener('keydown', handlePlaybackShortcut)
  }, [informationOpen, play, setPlayhead])

  function zoomTo(requestedScale: number, anchorX: number) {
    updateViewport((current) => zoomAroundAnchor(current, requestedScale, anchorX))
  }

  function updateViewport(update: (current: TimelineViewport) => TimelineViewport) {
    const current = controller.getSnapshot().session
    const preview = previewViewRef.current
    const view = preview?.generation === controller.getSnapshot().generation ? preview.view : current.view
    const next = update(resizeViewport({
      scrollX: view.horizontalScroll,
      pixelsPerTick: view.zoom,
      viewportWidth,
      durationTicks: current.score.timing.durationTicks,
    }, viewportWidth))
    const nextView = { zoom: next.pixelsPerTick, horizontalScroll: next.scrollX }
    if (controller.isEditingLocked()) {
      const preview = { generation: controller.getSnapshot().generation, view: nextView }
      previewViewRef.current = preview
      setPreviewView(preview)
    } else {
      previewViewRef.current = null
      setPreviewView(null)
      dispatch({ type: 'set-view', ...nextView })
    }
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
    updateViewport((current) => setScrollX(current, current.scrollX + delta))
  }

  return (
    <main ref={workspaceRef} tabIndex={-1} className="editor-shell" inert={informationOpen} onKeyDown={(event) => {
      const target = event.target
      if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        dispatch({ type: event.shiftKey ? 'redo' : 'undo' })
      }
    }}>
      <header className="editor-toolbar">
        <div className="toolbar-brand">
          <div>
            <button type="button" className="project-title-button" data-project-title title="Edit project information" disabled={informationDisabled || playbackState !== 'stopped'} onClick={onProjectInformation}>
              <strong>{session.metadata.title}{dirty ? ' *' : ''}</strong>
            </button>
            {showProjectStatus && (
              <span className="project-file-status" aria-live="polite">
                {saving ? 'Saving…' : `${path ? path.split(/[\\/]/).pop() : 'Unsaved project'}${dirty && path ? ' · Modified' : ''}`}
              </span>
            )}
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
            disabled={playbackState !== 'stopped'}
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
          <button
            type="button"
            className="playback-rewind"
            aria-label="Rewind to beginning"
            title="Rewind to beginning (W)"
            onClick={() => setPlayhead(0)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M 4 4 H 6 V 20 H 4 Z M 20 4 L 8 12 L 20 20 Z" /></svg>
          </button>
          <button
            type="button"
            className="playback-play"
            aria-label="Play"
            aria-busy={playbackState === 'starting'}
            disabled={playbackState !== 'stopped' || informationDisabled || saving}
            title={playbackState === 'starting' ? 'Starting audio playback' : 'Play from the current playhead'}
            onClick={play}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M 5 3 L 20 12 L 5 21 Z" /></svg>
          </button>
          <button
            type="button"
            className="playback-stop"
            aria-label="Stop"
            disabled={playbackState === 'stopped'}
            title="Stop and restore the playback starting position"
            onClick={() => playbackController.current?.stop()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="14" height="14" /></svg>
          </button>
          <MasterVolumeControl value={masterVolume} onChange={(value) => {
            playbackController.current?.setMasterVolume(value)
            onMasterVolumeChange?.(value)
          }} />
        </div>
      </header>
      {localPlaybackNotice && (
        <aside
          className="recovery-warning playback-notice"
          role={localPlaybackNotice.severity === 'error' ? 'alert' : 'status'}
        >
          <span>{localPlaybackNotice.message}</span>
          <button type="button" onClick={() => setLocalPlaybackNotice(null)}>Dismiss</button>
        </aside>
      )}

      <section className="workspace-body" aria-label="Music editor workspace">
        <aside className="track-controls-column" aria-label="Track controls">
          <div className="controls-ruler-spacer" style={{ height: RULER_HEIGHT }}>
            Track controls
          </div>
          <TrackControls
            label="Projectiles"
            session={session}
            dispatch={dispatch}
            onPreviewToggle={togglePreview}
            parts={score.parts}
            editingLocked={playbackState !== 'stopped'}
          />
          {TRACKS.map((track) => (
            <TrackControls
              key={track.id}
              channel={track.id}
              label={track.label}
              color={track.color}
              session={session}
              dispatch={dispatch}
              onPreviewToggle={togglePreview}
              parts={score.parts}
              editingLocked={playbackState !== 'stopped'}
            />
          ))}
        </aside>

        <section className="timeline-column" aria-label="Shared musical timeline">
          <div
            ref={timelineRef}
            id="timeline-viewport"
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
            <ProjectileLane
              key={generation}
              session={session}
              dispatch={dispatch}
              viewport={viewport}
              lines={gridLines}
              project={controller}
              editingLocked={playbackState !== 'stopped'}
            />
            {TRACKS.map((track, index) => (
              <TrackLane
                key={track.id}
                channel={track.id}
                color={track.color}
                label={track.label}
                part={partForChannel(score.parts, track.id, session.channels)}
                viewport={viewport}
                lines={gridLines}
                playheadTick={session.playheadTick}
                scale={trackScales[index]}
              />
            ))}
          </div>
          <div className="timeline-footer">
            <div
              ref={scrollbarRef}
              data-testid="timeline-scroll"
              className={`timeline-scroll${maxScroll === 0 ? ' timeline-scroll-fit' : ''}`}
              role="scrollbar"
              aria-label="Horizontal timeline scroll"
              aria-controls="timeline-viewport"
              aria-orientation="horizontal"
              aria-valuemin={0}
              aria-valuemax={maxScroll}
              aria-valuenow={viewport.scrollX}
              tabIndex={0}
              onScroll={(event) => {
                const scrollbar = event.currentTarget
                const scrollableWidth = scrollbar.scrollWidth - scrollbar.clientWidth
                if (scrollableWidth <= 0) return
                const fraction = scrollbar.scrollLeft / scrollableWidth
                updateViewport((current) => setScrollX(current, fraction * Math.max(
                  0, current.durationTicks * current.pixelsPerTick - current.viewportWidth,
                )))
              }}
              onKeyDown={(event) => {
                let position: number
                switch (event.key) {
                  case 'ArrowLeft': position = viewport.scrollX - 40; break
                  case 'ArrowRight': position = viewport.scrollX + 40; break
                  case 'PageUp': position = viewport.scrollX - viewport.viewportWidth; break
                  case 'PageDown': position = viewport.scrollX + viewport.viewportWidth; break
                  case 'Home': position = 0; break
                  case 'End': position = maxScroll; break
                  default: return
                }
                event.preventDefault()
                updateViewport((current) => setScrollX(current, position))
              }}
            >
              <div aria-hidden="true" style={{ width: `${scrollbarContentWidth}%`, height: 1 }} />
            </div>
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
