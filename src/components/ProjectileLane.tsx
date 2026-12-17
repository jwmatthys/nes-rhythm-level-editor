import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, PointerEvent as ReactPointerEvent } from 'react'
import type { EditorSession, EditorSessionAction } from '../app/editorSession'
import type { ProjectSession } from '../app/projectSession'
import { decodeProjectileClipboard, encodeProjectileClipboard, readProjectileClipboard, writeProjectileClipboard } from '../app/projectileClipboard'
import { createProjectile, deleteProjectiles, moveProjectiles, navigateDownbeat, pasteProjectiles, selectProjectilesInRange, snapProjectileTick, updateProjectile } from '../domain/projectileEditing'
import { validateProjectileEvents } from '../domain/validation'
import type { ProjectileSpeed, ProjectileTrajectory, ValidationDiagnostic } from '../domain/types'
import type { GridLine } from '../timeline/grid'
import { tickToX, type TimelineViewport } from '../timeline/viewport'

interface Gesture {
  editToken: number | null
  pointerId: number
  startX: number
  startY: number
  currentX: number
  currentY: number
  id: string | null
  ids: readonly string[]
  shift: boolean
  moved: boolean
}

interface MenuPosition {
  id: string
  x: number
  y: number
  editToken: number | null
}

const HEIGHT = 54
const THRESHOLD = 4
const DIRECTIONS: readonly ProjectileTrajectory[] = [1, 2, 3, 4, 5, 6, 7, 8]
const SPEEDS: readonly ProjectileSpeed[] = [1, 2, 3, 4]

function CapacityWarning({ diagnostic, anchorX, dispatch }: {
  diagnostic: ValidationDiagnostic
  anchorX: number
  dispatch: Dispatch<EditorSessionAction>
}) {
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) return null
  return <div className="projectile-diagnostics projectile-capacity-warning" role="status"
    style={{ marginLeft: `clamp(0px, ${anchorX}px, max(0px, calc(100% - 260px)))` }}>
    <button type="button" onClick={() => dispatch({ type: 'select-projectiles', ids: diagnostic.entityIds })}>⚠ Too many simultaneous projectiles.</button>
    <button type="button" className="projectile-warning-close" aria-label="Close projectile capacity warning" onClick={() => setDismissed(true)}>×</button>
  </div>
}

export function ProjectileLane({ session, dispatch, viewport, lines, project, editingLocked = false }: {
  session: EditorSession
  dispatch: Dispatch<EditorSessionAction>
  viewport: TimelineViewport
  lines: readonly GridLine[]
  project?: ProjectSession
  editingLocked?: boolean
}) {
  const [gesture, setGesture] = useState<Gesture | null>(null)
  const [menu, setMenu] = useState<MenuPosition | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const [error, setError] = useState('')
  const svgRef = useRef<SVGSVGElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const editingToken = useCallback(() => project ? project.editingToken() : editingLocked ? null : 0, [project, editingLocked])
  const canEdit = useCallback((token: number | null) =>
    project ? project.canCommitEditing(token) : token !== null && !editingLocked, [project, editingLocked])
  const activeGesture = gesture && canEdit(gesture.editToken) ? gesture : null
  const activeMenu = menu && canEdit(menu.editToken) ? menu : null
  const sessionRef = useRef(session)
  useEffect(() => { sessionRef.current = session }, [session])
  const diagnostics = useMemo(
    () => validateProjectileEvents(session.projectiles, session.score.timing.durationTicks, session.tempo).diagnostics,
    [session.projectiles, session.score.timing.durationTicks, session.tempo],
  )
  const invalidIds = new Set(diagnostics.flatMap((item) => item.entityIds))
  const selected = new Set(session.selectedProjectileIds)
  const delta = activeGesture?.moved && activeGesture.id
    ? snapProjectileTick((activeGesture.currentX - activeGesture.startX) / viewport.pixelsPerTick)
    : 0
  const preview = activeGesture?.id && activeGesture.moved
    ? moveProjectiles(session.projectiles, activeGesture.ids, delta, viewport.durationTicks)
    : null
  const shown = preview?.ok ? preview.projectiles : session.projectiles
  const menuEvent = session.projectiles.find((event) => event.id === activeMenu?.id)
  const capacityDiagnostic = diagnostics.find((item) => item.code === 'PROJECTILE_CAPACITY')
  const otherDiagnostics = diagnostics.filter((item) => item.code !== 'PROJECTILE_CAPACITY')
  const firstCapacityEvent = capacityDiagnostic && session.projectiles
    .filter((item) => capacityDiagnostic.entityIds.includes(item.id))
    .reduce<(typeof session.projectiles)[number] | undefined>(
      (first, item) => !first || item.arrivalTick < first.arrivalTick ? item : first, undefined,
    )

  useEffect(() => {
    function cancel() { setGesture(null) }
    window.addEventListener('blur', cancel)
    return () => window.removeEventListener('blur', cancel)
  }, [])

  useEffect(() => {
    if (!menu) return
    menuRef.current?.querySelector<SVGElement>('[role="button"][aria-pressed="true"]')?.focus()
  }, [menu])

  useLayoutEffect(() => {
    const element = menuRef.current
    if (!menu || !element) return
    function constrainMenu() {
      if (!element || !menu) return
      const bounds = element.getBoundingClientRect()
      element.style.left = `${Math.max(0, Math.min(menu.x, window.innerWidth - bounds.width))}px`
      element.style.top = `${Math.max(0, Math.min(menu.y, window.innerHeight - bounds.height))}px`
    }
    constrainMenu()
    window.addEventListener('resize', constrainMenu)
    return () => window.removeEventListener('resize', constrainMenu)
  }, [menu])

  function closeMenu() {
    const marker = Array.from(svgRef.current?.querySelectorAll<SVGGElement>('[data-projectile-id]') ?? [])
      .find((element) => element.dataset.projectileId === menu?.id)
    setMenu(null)
    if (marker) marker.focus()
    else svgRef.current?.focus()
  }

  function openMenu(id: string, x: number, y: number) {
    const token = editingToken()
    if (token === null) return
    setMenu({ id, x, y, editToken: token })
  }

  function position(event: ReactPointerEvent<SVGElement>) {
    const bounds = svgRef.current!.getBoundingClientRect()
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
  }

  function pointerDown(event: ReactPointerEvent<SVGElement>, id: string | null) {
    if (event.button !== 0) return
    const token = editingToken()
    if (token === null) {
      if (id) dispatch({ type: 'select-projectiles', ids: [id] })
      return
    }
    event.preventDefault()
    svgRef.current?.focus()
    const point = position(event)
    const ids = id ? (selected.has(id) ? session.selectedProjectileIds : [id]) : []
    svgRef.current?.setPointerCapture(event.pointerId)
    setGesture({
      editToken: token,
      pointerId: event.pointerId, startX: point.x, startY: point.y,
      currentX: point.x, currentY: point.y, id, ids, shift: event.shiftKey, moved: false,
    })
  }

  function pointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    if (!gesture || !canEdit(gesture.editToken) || event.pointerId !== gesture.pointerId) return
    const point = position(event)
    setGesture({
      ...gesture, currentX: point.x, currentY: point.y,
      moved: gesture.moved || Math.hypot(point.x - gesture.startX, point.y - gesture.startY) >= THRESHOLD,
    })
  }

  function pointerUp(event: ReactPointerEvent<SVGSVGElement>) {
    if (!gesture || gesture.pointerId !== event.pointerId) return
    const point = position(event)
    const moved = gesture.moved || Math.hypot(point.x - gesture.startX, point.y - gesture.startY) >= THRESHOLD
    setGesture(null)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (!canEdit(gesture.editToken)) return
    if (gesture.id) {
      if (moved) {
        const bounds = event.currentTarget.getBoundingClientRect()
        if (event.clientY < bounds.top || event.clientY >= bounds.bottom) {
          dispatch({ type: 'set-projectiles', projectiles: deleteProjectiles(session.projectiles, gesture.ids), selection: [] })
          setError('')
        } else {
          const distance = snapProjectileTick((point.x - gesture.startX) / viewport.pixelsPerTick)
          const result = moveProjectiles(session.projectiles, gesture.ids, distance, viewport.durationTicks)
          if (result.ok && distance !== 0) dispatch({ type: 'set-projectiles', projectiles: result.projectiles, selection: gesture.ids })
          else if (!result.ok) setError(result.message)
        }
      } else if (gesture.shift) {
        dispatch({ type: 'select-projectiles', ids: selected.has(gesture.id)
          ? session.selectedProjectileIds.filter((id) => id !== gesture.id)
          : [...session.selectedProjectileIds, gesture.id] })
      } else {
        const item = session.projectiles.find((projectile) => projectile.id === gesture.id)
        if (!item) return
        const result = updateProjectile(session.projectiles, item.id, { color: item.color === 'red' ? 'blue' : 'red' })
        if (result.ok) dispatch({ type: 'set-projectiles', projectiles: result.projectiles, selection: [item.id] })
      }
      return
    }
    const startTick = (gesture.startX + viewport.scrollX) / viewport.pixelsPerTick
    const endTick = (point.x + viewport.scrollX) / viewport.pixelsPerTick
    if (moved) {
      if (Math.max(gesture.startY, point.y) >= 39 && Math.min(gesture.startY, point.y) <= 39) {
        dispatch({ type: 'select-projectiles', ids: selectProjectilesInRange(session.projectiles, startTick, endTick) })
      }
    } else {
      const tick = snapProjectileTick(startTick)
      const result = createProjectile(session.projectiles, crypto.randomUUID(), tick, session.lastTrajectory, viewport.durationTicks)
      if (result.ok) {
        const id = result.projectiles[result.projectiles.length - 1].id
        dispatch({ type: 'set-projectiles', projectiles: result.projectiles, selection: [id], trajectory: session.lastTrajectory })
        dispatch({ type: 'set-playhead', tick })
        setError('')
      } else setError(result.message)
    }
  }

  function applyProperty(property: { trajectory?: ProjectileTrajectory; speed?: ProjectileSpeed }) {
    if (!menuEvent || !activeMenu || !canEdit(activeMenu.editToken)) return
    const result = updateProjectile(session.projectiles, menuEvent.id, property)
    if (result.ok) dispatch({ type: 'set-projectiles', projectiles: result.projectiles, trajectory: property.trajectory })
  }

  const copy = useCallback(async () => {
    const text = encodeProjectileClipboard(sessionRef.current.projectiles.filter((event) =>
      sessionRef.current.selectedProjectileIds.includes(event.id)))
    if (!text) return
    try { await writeProjectileClipboard(text); setError('') }
    catch (cause) { setError(`Clipboard copy failed: ${String(cause)}`) }
  }, [])

  const paste = useCallback(async () => {
    const token = editingToken()
    if (token === null) return
    try {
      const items = decodeProjectileClipboard(await readProjectileClipboard())
      if (!canEdit(token)) return
      const current = sessionRef.current
      const ids = items.map(() => crypto.randomUUID())
      const result = pasteProjectiles(current.projectiles, items, ids, current.playheadTick, current.score.timing.durationTicks)
      if (!result.ok) { setError(result.message); return }
      dispatch({ type: 'set-projectiles', projectiles: result.projectiles, selection: ids })
      setError('')
    } catch (cause) { setError(cause instanceof Error ? cause.message : `Clipboard paste failed: ${String(cause)}`) }
  }, [dispatch, editingToken, canEdit])

  useEffect(() => {
    function handleClipboard(event: KeyboardEvent) {
      if (event.defaultPrevented || activeMenu || !(event.metaKey || event.ctrlKey)) return
      const target = event.target
      if (target instanceof Element && (
        target.closest('.projectile-lane-wrapper') ||
        target.closest('input, textarea, select, [contenteditable="true"]')
      )) return
      if (event.key.toLowerCase() === 'c' && sessionRef.current.selectedProjectileIds.length) {
        event.preventDefault()
        void copy()
      } else if (event.key.toLowerCase() === 'v') {
        event.preventDefault()
        void paste()
      }
    }
    window.addEventListener('keydown', handleClipboard)
    return () => window.removeEventListener('keydown', handleClipboard)
  }, [copy, paste, activeMenu])

  function keyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      if (activeGesture) { setGesture(null); event.preventDefault() }
      if (activeMenu) { closeMenu(); event.preventDefault() }
      if (!activeGesture && !activeMenu && selected.size) {
        dispatch({ type: 'select-projectiles', ids: [] })
        event.preventDefault()
      }
      return
    }
    if (activeMenu) { event.stopPropagation(); return }
    const command = event.metaKey || event.ctrlKey
    if (editingToken() === null && (
      (command && ['v', 'x', 'z'].includes(event.key.toLowerCase())) ||
      ['Delete', 'Backspace', 'ArrowLeft', 'ArrowRight'].includes(event.key)
    )) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (command && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      dispatch({ type: 'select-projectiles', ids: session.projectiles.map((item) => item.id) })
    } else if (command && event.key.toLowerCase() === 'c') {
      event.preventDefault(); void copy()
    } else if (command && event.key.toLowerCase() === 'v') {
      event.preventDefault(); void paste()
    } else if (command && event.key.toLowerCase() === 'z') {
      event.preventDefault(); event.stopPropagation(); dispatch({ type: event.shiftKey ? 'redo' : 'undo' })
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      if (!selected.size) return
      event.preventDefault()
      dispatch({ type: 'set-projectiles', projectiles: deleteProjectiles(session.projectiles, session.selectedProjectileIds), selection: [] })
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && selected.size) {
      event.preventDefault()
      const direction = event.key === 'ArrowLeft' ? -1 : 1
      const result = event.shiftKey
        ? navigateDownbeat(session.projectiles, session.selectedProjectileIds, direction, viewport.durationTicks, session.score.timing.timeSignatures)
        : moveProjectiles(session.projectiles, session.selectedProjectileIds, direction * 48, viewport.durationTicks)
      if (result.ok) { dispatch({ type: 'set-projectiles', projectiles: result.projectiles }); setError('') }
      else setError(result.message)
    }
  }

  return (
    <div className="projectile-lane-wrapper" onKeyDown={keyDown}>
      <svg
        ref={svgRef} className={`track-lane track-lane-projectiles projectile-editor${editingLocked ? ' editing-locked' : ''}`}
        data-testid="track-projectiles" role="group" aria-label="Projectiles track"
        tabIndex={0} viewBox={`0 0 ${Math.max(viewport.viewportWidth, 1)} ${HEIGHT}`}
        preserveAspectRatio="none"
        onPointerDown={(event) => pointerDown(event, null)}
        onPointerMove={pointerMove} onPointerUp={pointerUp}
        onPointerCancel={() => setGesture(null)}
        onLostPointerCapture={() => setGesture(null)}
        onWheel={() => setGesture(null)}
      >
        <rect width="100%" height={HEIGHT} className="lane-background" />
        {diagnostics.map((item, index) => {
          const events = session.projectiles.filter((projectile) => item.entityIds.includes(projectile.id))
          if (!events.length) return null
          const left = tickToX(Math.min(...events.map((p) => p.arrivalTick)), viewport.scrollX, viewport.pixelsPerTick)
          const right = tickToX(Math.max(...events.map((p) => p.arrivalTick)), viewport.scrollX, viewport.pixelsPerTick)
          return <rect key={`${item.code}-${index}`} x={left - 10} y={0} width={Math.max(20, right - left + 20)} height={HEIGHT} className="projectile-warning-interval" />
        })}
        {lines.map((line) => <line key={line.tick} x1={line.x} x2={line.x} y1="0" y2={HEIGHT} className={`grid-line grid-line-${line.kind}`} />)}
        {shown.map((item) => {
          const x = tickToX(item.arrivalTick, viewport.scrollX, viewport.pixelsPerTick)
          if (x < -32 || x > viewport.viewportWidth + 32) return null
          const angle = 22.5 + (item.trajectory - 1) * 45
          return (
            <g key={item.id} data-projectile-id={item.id} transform={`translate(${x} 19)`} role="button" tabIndex={0}
              aria-label={`${item.color} projectile at tick ${item.arrivalTick}, trajectory ${item.trajectory}, speed ${item.speed}${invalidIds.has(item.id) ? ', warning' : ''}`}
              aria-pressed={selected.has(item.id)}
              className={`projectile-marker ${selected.has(item.id) ? 'selected' : ''} ${invalidIds.has(item.id) ? 'invalid' : ''}`}
              onPointerEnter={() => setHovered(item.id)} onPointerLeave={() => setHovered(null)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  event.stopPropagation()
                  dispatch({ type: 'select-projectiles', ids: event.shiftKey
                    ? selected.has(item.id)
                      ? session.selectedProjectileIds.filter((id) => id !== item.id)
                      : [...session.selectedProjectileIds, item.id]
                    : [item.id] })
                } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                  event.preventDefault()
                  const bounds = event.currentTarget.getBoundingClientRect()
                  openMenu(item.id, bounds.left, bounds.bottom)
                }
              }}
              onPointerDown={(event) => {
                event.stopPropagation()
                if (event.button === 0 && event.metaKey && navigator.platform.startsWith('Mac')) {
                  event.preventDefault()
                  setGesture(null)
                  openMenu(item.id, event.clientX, event.clientY)
                } else {
                  pointerDown(event, item.id)
                }
              }}
              onContextMenu={(event) => {
                event.preventDefault()
                openMenu(item.id, event.clientX, event.clientY)
              }}>
              <polygon points="-8,0 8,0 8,12 0,20 -8,12" fill={item.color === 'red' ? '#e34848' : '#287de0'} vectorEffect="non-scaling-stroke" />
              <text x="0" y="13" textAnchor="middle">{item.speed}</text>
              {invalidIds.has(item.id) && <text className="projectile-warning-badge" x="0" y="-6" textAnchor="middle">!</text>}
              {hovered === item.id && <path className="trajectory-arrow" d="M 0 -9 L 0 9 M -4 4 L 0 9 L 4 4" transform={`translate(0 ${invalidIds.has(item.id) ? -38 : -14}) rotate(${angle})`} />}
            </g>
          )
        })}
        {activeGesture && !activeGesture.id && activeGesture.moved && <rect className="projectile-selection-rect" x={Math.min(activeGesture.startX, activeGesture.currentX)} y={Math.min(activeGesture.startY, activeGesture.currentY)} width={Math.abs(activeGesture.currentX - activeGesture.startX)} height={Math.abs(activeGesture.currentY - activeGesture.startY)} />}
        <line x1={tickToX(session.playheadTick, viewport.scrollX, viewport.pixelsPerTick)} x2={tickToX(session.playheadTick, viewport.scrollX, viewport.pixelsPerTick)} y1="0" y2={HEIGHT} className="playhead-line" />
      </svg>
      {activeMenu && menuEvent && <>
        <div className="projectile-menu-dismiss-layer" data-testid="projectile-menu-dismiss-layer" aria-hidden="true"
          onClick={(event) => { event.stopPropagation(); setMenu(null) }}
          onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); setMenu(null) }}
          onWheel={(event) => event.stopPropagation()} />
        <div ref={menuRef} className="projectile-context-menu" role="dialog" aria-label="Projectile settings" style={{ left: activeMenu.x, top: activeMenu.y }}>
          <strong>Trajectory</strong>
          <svg className="trajectory-radial" viewBox="0 0 160 160" role="group" aria-label="Trajectory">
            {DIRECTIONS.map((direction) => {
              const start = (direction - 1) * Math.PI / 4
              const end = direction * Math.PI / 4
              const angle = 22.5 + (direction - 1) * 45
              const sector = `M 80 80 L ${80 + 72 * Math.sin(start)} ${80 - 72 * Math.cos(start)} A 72 72 0 0 1 ${80 + 72 * Math.sin(end)} ${80 - 72 * Math.cos(end)} Z`
              return <g key={direction} className="trajectory-segment" role="button" tabIndex={0}
                aria-label={`Trajectory ${direction}, ${angle} degrees`} aria-pressed={menuEvent.trajectory === direction}
                onClick={() => applyProperty({ trajectory: direction })}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    event.stopPropagation()
                    applyProperty({ trajectory: direction })
                  }
                }}>
                <path className="trajectory-sector" d={sector} />
                <path className="trajectory-direction" d="M 0 -57 L 0 -23 M -5 -30 L 0 -23 L 5 -30" transform={`translate(80 80) rotate(${angle})`} />
              </g>
            })}
          </svg>
          <strong>Speed</strong>
          <div className="projectile-speed" role="group" aria-label="Speed">
            {SPEEDS.map((speed) => <button key={speed} type="button" aria-label={`Speed ${speed}`} aria-pressed={menuEvent.speed === speed} onClick={() => applyProperty({ speed })}>{speed}</button>)}
          </div>
        </div>
      </>}
      {(capacityDiagnostic || otherDiagnostics.length > 0 || error) && <div className="projectile-diagnostics-stack">
        {capacityDiagnostic && firstCapacityEvent && <CapacityWarning diagnostic={capacityDiagnostic}
          anchorX={tickToX(firstCapacityEvent.arrivalTick, viewport.scrollX, viewport.pixelsPerTick)} dispatch={dispatch} />}
        {(otherDiagnostics.length > 0 || error) && <div className="projectile-diagnostics" role="status">
          {error && <span>{error}</span>}
          {otherDiagnostics.map((item, index) => <button key={`${item.code}-${index}`} type="button" onClick={() => dispatch({ type: 'select-projectiles', ids: item.entityIds })}>⚠ {item.message}</button>)}
        </div>}
      </div>}
    </div>
  )
}
