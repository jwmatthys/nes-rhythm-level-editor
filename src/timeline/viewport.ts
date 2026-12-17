import { isValidTick } from '../domain/musicalTiming'

export interface TimelineViewport {
  scrollX: number
  pixelsPerTick: number
  viewportWidth: number
  durationTicks: number
}

export interface TickRange {
  start: number
  end: number
}

export interface Point {
  x: number
  y: number
}

export const MIN_PIXELS_PER_TICK = 0.12
export const MAX_PIXELS_PER_TICK = 8

export function tickToX(
  tick: number,
  scrollX: number,
  pixelsPerTick: number,
): number {
  return tick * pixelsPerTick - scrollX
}

export function xToTick(
  x: number,
  scrollX: number,
  pixelsPerTick: number,
): number {
  return Math.max(0, (x + scrollX) / pixelsPerTick)
}

export function visibleTickRange(viewport: TimelineViewport): TickRange {
  if (viewport.pixelsPerTick <= 0 || viewport.viewportWidth <= 0) {
    return { start: 0, end: 0 }
  }
  return {
    start: Math.max(0, Math.floor(viewport.scrollX / viewport.pixelsPerTick)),
    end: Math.min(
      viewport.durationTicks,
      Math.ceil((viewport.scrollX + viewport.viewportWidth) / viewport.pixelsPerTick),
    ),
  }
}

export function clampScroll(
  scrollX: number,
  viewportWidth: number,
  durationTicks: number,
  pixelsPerTick: number,
): number {
  const maxScroll = Math.max(0, durationTicks * pixelsPerTick - viewportWidth)
  return Math.max(0, Math.min(Number.isFinite(scrollX) ? scrollX : 0, maxScroll))
}

export function clampPixelsPerTick(pixelsPerTick: number, viewport: TimelineViewport): number {
  const minimum = viewport.viewportWidth > 0 && viewport.durationTicks > 0
    ? viewport.viewportWidth / viewport.durationTicks
    : MIN_PIXELS_PER_TICK
  const maximum = MAX_PIXELS_PER_TICK * Math.max(1, minimum)
  return Math.max(
    minimum,
    Math.min(maximum, Number.isFinite(pixelsPerTick) ? pixelsPerTick : 1),
  )
}

export function zoomAroundAnchor(
  viewport: TimelineViewport,
  requestedPixelsPerTick: number,
  anchorX: number,
): TimelineViewport {
  const pixelsPerTick = clampPixelsPerTick(requestedPixelsPerTick, viewport)
  const anchorTick = xToTick(anchorX, viewport.scrollX, viewport.pixelsPerTick)
  const scrollX = clampScroll(
    anchorTick * pixelsPerTick - anchorX,
    viewport.viewportWidth,
    viewport.durationTicks,
    pixelsPerTick,
  )
  return { ...viewport, pixelsPerTick, scrollX }
}

export function resizeViewport(
  viewport: TimelineViewport,
  viewportWidth: number,
): TimelineViewport {
  const width = Math.max(0, viewportWidth)
  const pixelsPerTick = width > 0
    ? clampPixelsPerTick(viewport.pixelsPerTick, { ...viewport, viewportWidth: width })
    : viewport.pixelsPerTick
  return {
    ...viewport,
    viewportWidth: width,
    pixelsPerTick,
    scrollX: clampScroll(
      viewport.scrollX,
      width,
      viewport.durationTicks,
      pixelsPerTick,
    ),
  }
}

export function setScrollX(
  viewport: TimelineViewport,
  scrollX: number,
): TimelineViewport {
  return {
    ...viewport,
    scrollX: clampScroll(
      scrollX,
      viewport.viewportWidth,
      viewport.durationTicks,
      viewport.pixelsPerTick,
    ),
  }
}

export function tickAtClientPoint(
  point: Point,
  viewport: TimelineViewport,
  containerLeft: number,
): number {
  const tick = xToTick(point.x - containerLeft, viewport.scrollX, viewport.pixelsPerTick)
  return Math.min(viewport.durationTicks, Math.max(0, Math.round(tick)))
}

export function isTickInRange(tick: number, range: TickRange): boolean {
  return isValidTick(tick) && tick >= range.start && tick <= range.end
}
