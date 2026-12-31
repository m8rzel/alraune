// Zoom for content the app draws itself in a scrolling area (Markdown, PDF, slides, images): the content is laid out larger,
// not stretched, and the spot under the pointer stays where it is.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useZoomKeys, useZoomLevel } from '../lib/useZoom'
import { clampZoom, stepZoom, wheelFactor, type Zoom } from '../lib/zoom'
import { useSize } from '../lib/useSize'
import { ZoomBar } from './ZoomBar'

type Spot = { el: Element; fx: number; fy: number; x: number; y: number }

export function useScrollZoom(
  id: string,
  root: RefObject<HTMLElement | null>,
  scroller: RefObject<HTMLElement | null>,
  { fit = 1, initial = 1, enabled = true }: { /** Zoom at which everything fits */ fit?: number; initial?: Zoom; enabled?: boolean } = {}
): { z: number; bar: ReactNode } {
  const [zoom, setZoom] = useZoomLevel(id, initial)
  const z = zoom === 'fit' ? fit : zoom
  const now = useRef(z)
  now.current = z
  const spot = useRef<Spot | null>(null)
  const change = (next: Zoom, x?: number, y?: number) => {
    const box = scroller.current
    const target = next === 'fit' ? fit : clampZoom(next)
    spot.current = null
    // Already there: nothing to hold in place, the spot would only come into play at the next resize
    if (box && target !== z) {
      const b = box.getBoundingClientRect()
      const px = x ?? b.left + b.width / 2
      const py = y ?? b.top + b.height / 2
      const hit = document.elementFromPoint(px, py)
      const el = hit && hit !== box && box.contains(hit) ? hit : box.firstElementChild
      const r = el?.getBoundingClientRect()
      if (el && r) spot.current = { el, fx: r.width ? (px - r.left) / r.width : 0, fy: r.height ? (py - r.top) / r.height : 0, x: px, y: py }
    }
    now.current = target
    setZoom(next === 'fit' ? next : target)
  }
  useLayoutEffect(() => {
    const s = spot.current
    const box = scroller.current
    spot.current = null
    if (!s || !box || !s.el.isConnected) return
    const r = s.el.getBoundingClientRect()
    box.scrollLeft += r.left + s.fx * r.width - s.x
    box.scrollTop += r.top + s.fy * r.height - s.y
  }, [z, scroller])
  const step = (d: 1 | -1) => change(stepZoom(now.current, d))
  useZoomKeys(root, (k) => (k === 'reset' ? change(1) : step(k === 'in' ? 1 : -1)), enabled)
  useEffect(() => {
    const box = scroller.current
    if (!box || !enabled) return
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      change(now.current * wheelFactor(e.deltaY), e.clientX, e.clientY)
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => box.removeEventListener('wheel', onWheel)
  })
  return { z, bar: enabled ? <ZoomBar z={z} fit={zoom === 'fit'} onIn={() => step(1)} onOut={() => step(-1)} onReset={() => change(1)} onFit={() => change('fit')} /> : null }
}

/** Image fitted into the area, zoomable */
export function ZoomImage({ id, src, alt }: { id: string; src: string; alt: string }) {
  const root = useRef<HTMLDivElement>(null)
  const [box, size] = useSize<HTMLDivElement>()
  const [own, setOwn] = useState({ w: 0, h: 0 })
  const fit = own.w && own.h && size.w ? Math.max(0.02, Math.min(1, (size.w - 48) / own.w, (size.h - 48) / own.h)) : 1
  const { z, bar } = useScrollZoom(id, root, box, { fit, initial: 'fit' })
  return (
    <div ref={root} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div ref={box} className="flex min-h-0 flex-1 overflow-auto">
        <img
          src={src}
          alt={alt}
          onLoad={(e) => setOwn({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          className={`m-auto block max-w-none flex-none ${own.w ? '' : 'invisible'}`}
          style={own.w ? { width: own.w * z, height: own.h * z } : undefined}
        />
      </div>
      {bar}
    </div>
  )
}
