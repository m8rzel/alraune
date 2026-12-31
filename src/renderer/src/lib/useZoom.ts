// Zoom of open content in components: level per artifact and the keys (limits and geometry: zoom.ts)
import { useEffect, useRef, useState, type RefObject } from 'react'
import { overlayOpen } from './keys'
import { keepZoom, zoomKeyOf, zoomOf, type Zoom, type ZoomKey } from './zoom'

export function useZoomLevel(id: string, initial: Zoom): [Zoom, (z: Zoom) => void] {
  const [state, setState] = useState<{ id: string; zoom: Zoom }>(() => ({ id, zoom: zoomOf(id) ?? initial }))
  const zoom = state.id === id ? state.zoom : (zoomOf(id) ?? initial)
  return [
    zoom,
    (z) => {
      keepZoom(id, z)
      setState({ id, zoom: z })
    }
  ]
}

/**
 * ⌘+ ⌘− ⌘0 for the content: with the focus in it, or with the pointer over it as long as nobody is typing elsewhere.
 * Otherwise the keys belong to the zoom of the app (menu).
 */
export function useZoomKeys(root: RefObject<HTMLElement | null>, onZoom: (k: ZoomKey) => void, enabled = true): void {
  const fn = useRef(onZoom)
  fn.current = onZoom
  useEffect(() => {
    if (!enabled) return
    const onKey = (e: KeyboardEvent) => {
      const k = zoomKeyOf(e)
      const el = root.current
      if (!k || !el || e.defaultPrevented) return
      const at = document.activeElement as HTMLElement | null
      if (!el.contains(at)) {
        const typing = !!at && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName) || !!at.closest('.xterm'))
        if (typing || !el.matches(':hover') || (overlayOpen() && !el.closest('[role="dialog"]'))) return
      }
      e.preventDefault()
      fn.current(k)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [enabled, root])
}
