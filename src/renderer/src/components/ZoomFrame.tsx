// A page in its sandboxed frame, with zoom: the frame is laid out in the page's own pixels and scaled, so text is drawn
// sharp at every level. Up and down the page scrolls itself; sideways the area moves (strip at the bottom, trackpad, ⇧ + wheel).
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useZoomKeys, useZoomLevel } from '../lib/useZoom'
import { clampZoom, fitFrame, frameLayout, stepZoom, wheelFactor, zoomKeyOf, type Zoom, type ZoomKey } from '../lib/zoom'
import { useSize } from '../lib/useSize'
import { ZoomBar } from './ZoomBar'

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const withZoom = (src: string): string => {
  const [url, hash] = src.split('#')
  return `${url}${url.includes('?') ? '&' : '?'}ls-zoom=1${hash === undefined ? '' : `#${hash}`}`
}

export function ZoomFrame({
  id,
  title,
  src,
  srcDoc,
  sandbox = 'allow-scripts',
  reflow = false,
  frameRef,
  zoomRef
}: {
  /** Zoom level is kept under this ID */
  id: string
  title: string
  src?: string
  /** Older versions without scripts: buttons and keys only */
  srcDoc?: string
  sandbox?: string
  /** Text pages: lines wrap to the area */
  reflow?: boolean
  frameRef?: RefObject<HTMLIFrameElement | null>
  /** Current scale, to turn positions in the page into positions on screen */
  zoomRef?: RefObject<number>
}) {
  const root = useRef<HTMLDivElement>(null)
  const own = useRef<HTMLIFrameElement>(null)
  const frame = frameRef ?? own
  const strip = useRef<HTMLDivElement>(null)
  const [area, size] = useSize<HTMLDivElement>()
  const [zoom, setZoom] = useZoomLevel(id, 1)
  const [natural, setNatural] = useState(0)
  const z = zoom === 'fit' ? fitFrame(size.w, natural) : zoom
  const at = frameLayout({ w: size.w, h: size.h, z, natural, reflow })
  /** Ahead of rendering: several wheel events can arrive before the next one */
  const now = useRef(z)
  now.current = z
  if (zoomRef) zoomRef.current = z
  const ready = useRef(false)
  const pending = useRef<{ run: () => void; timer: number } | null>(null)
  /** Spot held in place sideways: x in the page, sx on screen */
  const spot = useRef<{ gesture: number; x: number; sx: number } | null>(null)

  const send = (m: Record<string, unknown>) => frame.current?.contentWindow?.postMessage({ ...m, __ls: 1 }, '*')
  const set = (next: Zoom) => {
    if (next !== 'fit') now.current = clampZoom(next)
    setZoom(next === 'fit' ? next : now.current)
  }
  const hold = (gesture: number, x: number) => {
    if (spot.current?.gesture !== gesture) spot.current = { gesture, x, sx: x * z + at.left - (area.current?.scrollLeft ?? 0) }
  }
  const runPending = () => {
    const p = pending.current
    pending.current = null
    window.clearTimeout(p?.timer)
    p?.run()
  }
  useEffect(() => () => window.clearTimeout(pending.current?.timer), [])
  /** Buttons and keys zoom around the middle: the page first remembers what is there */
  const around = (fn: () => void) => {
    if (!ready.current) return fn()
    const before = pending.current
    window.clearTimeout(before?.timer)
    pending.current = {
      run: () => {
        before?.run()
        fn()
      },
      // The page may have moved on to one without the script (link in it): zoom anyway
      timer: window.setTimeout(runPending, 200)
    }
    send({ cmd: 'zoomHold' })
  }
  const onKey = (k: ZoomKey) => around(() => set(k === 'reset' ? 1 : stepZoom(now.current, k === 'in' ? 1 : -1)))
  useZoomKeys(root, onKey)

  useLayoutEffect(() => {
    const s = spot.current
    const x = s ? s.x * z + at.left - s.sx : (area.current?.scrollLeft ?? 0)
    if (area.current) area.current.scrollLeft = x
    if (strip.current) strip.current.scrollLeft = x
    send({ cmd: 'zoomed', z, wide: at.wide })
  }, [z, at.width, at.left, at.wide]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Frame wider than the area: only then the page doesn't measure itself in the normal width */
  const roomy = useRef(false)
  roomy.current = at.width > size.w + 1
  // Narrower area: a page that adapts to it may need less room now, so measure it again in the normal width
  useEffect(() => {
    if (!size.w || natural <= size.w) return
    const timer = window.setTimeout(() => roomy.current && setNatural(0), 200)
    return () => window.clearTimeout(timer)
  }, [size.w]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return
      const m = e.data as Record<string, unknown> | null
      if (!m || typeof m !== 'object' || m.__ls !== 1) return
      if (m.type === 'zoomReady') {
        ready.current = true
        send({ cmd: 'zoomed', z, wide: at.wide })
      } else if (m.type === 'zoomSize') {
        // Only what the page needs in the normal width counts, not the room it already got
        if (num(m.view) <= size.w + 1) setNatural(Math.min(20_000, Math.max(0, num(m.width))))
      } else if (m.type === 'zoomWheel') {
        hold(num(m.gesture), num(m.x))
        set(now.current * wheelFactor(num(m.delta)))
      } else if (m.type === 'zoomHeld') {
        hold(num(m.gesture), num(m.x))
        runPending()
      } else if (m.type === 'zoomPan') {
        spot.current = null
        if (strip.current) strip.current.scrollLeft += num(m.dx)
      } else if (m.type === 'zoomKey') {
        const k = zoomKeyOf({ key: String(m.key), metaKey: true, ctrlKey: false, altKey: false })
        if (k) onKey(k)
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  })

  // 100 % exactly as without zoom
  const plain = z === 1 || !size.w
  return (
    <div ref={root} className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-white">
      <div ref={area} className="min-h-0 w-full flex-1 overflow-hidden">
        <div className="h-full overflow-hidden" style={plain ? undefined : { width: at.width * z, marginLeft: at.left }}>
          <iframe
            ref={frame}
            title={title}
            src={src === undefined ? undefined : withZoom(src)}
            srcDoc={srcDoc}
            onLoad={() => {
              ready.current = false
              send({ cmd: 'zoomPing' })
            }}
            sandbox={sandbox}
            className="block h-full w-full origin-top-left border-0 bg-white"
            style={plain ? undefined : { width: at.width, height: at.height, transform: `scale(${z})` }}
          />
        </div>
      </div>
      <div
        ref={strip}
        data-zoom-strip
        className={`flex-none overflow-x-auto overflow-y-hidden ${at.wide ? '' : 'hidden'}`}
        onPointerDown={() => (spot.current = null)}
        onScroll={(e) => area.current && (area.current.scrollLeft = e.currentTarget.scrollLeft)}
      >
        <div style={{ width: at.width * z, height: 1 }} />
      </div>
      <ZoomBar z={z} fit={zoom === 'fit'} onIn={() => onKey('in')} onOut={() => onKey('out')} onReset={() => onKey('reset')} onFit={() => around(() => set('fit'))} />
    </div>
  )
}
