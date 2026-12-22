// Geometry of the simulator view: zoom, rotation and the way back from the pointer to device points. Pure functions.
import type { SimOrientation } from '@shared/api/simulator'

/** Picture and coordinates of the device stay in portrait axes; the view turns the whole device instead. */
export const ANGLE: Record<SimOrientation, number> = { portrait: 0, 'landscape-left': 90, 'portrait-upside-down': 180, 'landscape-right': -90 }
const TURN: SimOrientation[] = ['portrait', 'landscape-left', 'portrait-upside-down', 'landscape-right']

/** Next orientation when the device is turned by a quarter, clockwise or not. */
export function turned(o: SimOrientation, clockwise: boolean): SimOrientation {
  return TURN[(TURN.indexOf(o) + (clockwise ? 1 : 3)) % 4]
}

export const isLandscape = (o: SimOrientation): boolean => o === 'landscape-left' || o === 'landscape-right'

export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2]
export function zoomStep(cur: number, dir: 1 | -1): number {
  const next = dir > 0 ? ZOOM_STEPS.find((z) => z > cur + 0.01) : [...ZOOM_STEPS].reverse().find((z) => z < cur - 0.01)
  return next ?? cur
}

/** Largest scale at which the (possibly turned) device fits into the area. */
export function fitScale(area: { width: number; height: number }, device: { width: number; height: number }, landscape: boolean): number {
  const w = landscape ? device.height : device.width
  const h = landscape ? device.width : device.height
  return Math.max(0.1, Math.min(area.width / w, area.height / h, 1.5))
}

/** Pointer (window coordinates) → device points. rect = bounding box of the turned screen on the page. */
export function toDevicePoint(p: { x: number; y: number }, rect: { left: number; top: number; width: number; height: number }, screen: { width: number; height: number }, o: SimOrientation): { x: number; y: number } {
  const a = (-ANGLE[o] * Math.PI) / 180
  const dx = p.x - (rect.left + rect.width / 2)
  const dy = p.y - (rect.top + rect.height / 2)
  const scale = (isLandscape(o) ? rect.height : rect.width) / screen.width
  const x = (dx * Math.cos(a) - dy * Math.sin(a)) / scale + screen.width / 2
  const y = (dx * Math.sin(a) + dy * Math.cos(a)) / scale + screen.height / 2
  const clamp = (v: number, max: number) => Math.round(Math.min(max - 0.5, Math.max(0.5, v)) * 10) / 10
  return { x: clamp(x, screen.width), y: clamp(y, screen.height) }
}

/** A movement on the page (wheel) → movement on the device. */
export function toDeviceDelta(d: { x: number; y: number }, scale: number, o: SimOrientation): { x: number; y: number } {
  const a = (-ANGLE[o] * Math.PI) / 180
  return { x: (d.x * Math.cos(a) - d.y * Math.sin(a)) / scale, y: (d.x * Math.sin(a) + d.y * Math.cos(a)) / scale }
}

export type Edge = 'left' | 'top' | 'right' | 'bottom'
/** A finger that starts right at the edge is a system gesture (home, back, notifications). */
export function edgeAt(p: { x: number; y: number }, screen: { width: number; height: number }): Edge | undefined {
  if (p.y > screen.height - 10) return 'bottom'
  if (p.y < 6) return 'top'
  if (p.x < 6) return 'left'
  if (p.x > screen.width - 6) return 'right'
  return undefined
}
