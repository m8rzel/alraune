// Zoom of open content (artifacts, attachments), separate from the zoom of the whole app: limits, keys, geometry and the
// level per artifact, kept while it is open. Used by the design canvas, pages in a frame and scrolled content alike.
// Without DOM and React; the hooks are in useZoom.ts.

/** 'fit' follows the size of the area */
export type Zoom = number | 'fit'
export const MIN_ZOOM = 0.1
export const MAX_ZOOM = 4
export const ZOOM_STEP = 1.25
export const clampZoom = (z: number): number => (Number.isFinite(z) ? Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z)) : 1)
/** One wheel or pinch event; a mouse wheel reports large steps, a trackpad tiny ones */
export const wheelFactor = (deltaY: number): number => Math.exp(-Math.min(50, Math.max(-50, Number.isFinite(deltaY) ? deltaY : 0)) * 0.01)
/** Buttons and keys: steps of 25 %, always through 100 % */
export function stepZoom(z: number, dir: 1 | -1): number {
  const next = clampZoom(dir > 0 ? z * ZOOM_STEP : z / ZOOM_STEP)
  return (z < 0.999 && next > 1) || (z > 1.001 && next < 1) || Math.abs(next - 1) < 0.01 ? 1 : next
}

// ---------- Level per artifact ----------

const levels = new Map<string, Zoom>()
export type Cam = { x: number; y: number; z: number }
const cams = new Map<string, Cam>()

export const zoomOf = (id: string): Zoom | undefined => levels.get(id)
export const keepZoom = (id: string, z: Zoom): void => void levels.set(id, z)
/** Position on a design canvas; key = artifact and canvas */
export const camOf = (id: string, canvas: string): Cam | undefined => cams.get(`${id}\n${canvas}`)
export const keepCam = (id: string, canvas: string, cam: Cam): void => void cams.set(`${id}\n${canvas}`, cam)
/** Closed: next time it opens as usual */
export function forgetZoom(id: string): void {
  levels.delete(id)
  for (const k of [...cams.keys()]) if (k.startsWith(`${id}\n`)) cams.delete(k)
}

// ---------- Keys ----------

export type ZoomKey = 'in' | 'out' | 'reset'
export function zoomKeyOf(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }): ZoomKey | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return null
  return e.key === '+' || e.key === '=' ? 'in' : e.key === '-' ? 'out' : e.key === '0' ? 'reset' : null
}

// ---------- Geometry of a page in a frame ----------

export interface FrameLayout {
  /** Size of the page in its own pixels */
  width: number
  height: number
  /** Distance to the left edge when the page is narrower than the area */
  left: number
  /** Wider than the area: can be panned sideways */
  wide: boolean
}

/**
 * The page keeps its width, so nothing wraps differently and comment pins stay on their spot; only pages wider than the area
 * get the room they need when zooming out. reflow (text): lines always fill the area, as in the browser.
 */
export function frameLayout(o: { w: number; h: number; z: number; natural: number; reflow?: boolean }): FrameLayout {
  const { w, h, z } = o
  const width = o.reflow ? w / z : z < 1 ? Math.min(w / z, Math.max(w, o.natural)) : w
  const shown = width * z
  return { width, height: h / z, left: Math.max(0, (w - shown) / 2), wide: shown > w + 1 }
}
/** Zoom at which the whole width of the page is visible, never above 100 % */
export const fitFrame = (w: number, natural: number): number => (w > 0 && natural > w ? clampZoom(w / natural) : 1)
