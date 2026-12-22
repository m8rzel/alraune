// Draggable column divider: thin blue line on hover/focus/drag, col-resize cursor,
// double-click resets, arrow keys change the width (Shift = large steps).
import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { cx } from '../lib/format'

interface ResizeHandleProps {
  /** Where the column whose width the divider changes lies: left (sidebar) or right (side panel). */
  panel: 'left' | 'right'
  /** Current width in px. */
  width: number
  min: number
  max: number
  /** Width after double-click or Enter. */
  defaultWidth: number
  /** Live while dragging and on keys. */
  onWidth: (w: number) => void
  /** Below this width (on release) the column collapses. */
  collapseBelow?: number
  onCollapse?: () => void
  /** Returns the real width at the start (e.g. if the column is currently sized by percent). */
  measure?: () => number
  label: string
  className?: string
}

const STEP = 16
const BIG_STEP = 64

export function ResizeHandle(p: ResizeHandleProps) {
  const [dragging, setDragging] = useState(false)
  const [ghostCollapse, setGhostCollapse] = useState(false)
  const start = useRef<{ x: number; w: number } | null>(null)
  // If the handle is unmounted mid-drag (sidebar collapsed via shortcut), release cursor/selection
  useEffect(() => () => document.body.classList.remove('col-resizing'), [])
  const clamp = (w: number) => Math.round(Math.min(p.max, Math.max(p.min, w)))

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    start.current = { x: e.clientX, w: p.measure?.() ?? p.width }
    setDragging(true)
    document.body.classList.add('col-resizing')
  }
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!start.current) return
    const dx = e.clientX - start.current.x
    const raw = start.current.w + (p.panel === 'left' ? dx : -dx)
    setGhostCollapse(!!p.collapseBelow && raw < p.collapseBelow)
    p.onWidth(clamp(raw))
  }
  const end = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!start.current) return
    const dx = e.clientX - start.current.x
    const raw = start.current.w + (p.panel === 'left' ? dx : -dx)
    start.current = null
    setDragging(false)
    setGhostCollapse(false)
    document.body.classList.remove('col-resizing')
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    if (p.collapseBelow && p.onCollapse && raw < p.collapseBelow) {
      // Collapsing doesn't remember the last sensible width as the minimum
      p.onWidth(clamp(Math.max(p.min, p.defaultWidth)))
      p.onCollapse()
    }
  }
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? BIG_STEP : STEP
    const grow = p.panel === 'left' ? 'ArrowRight' : 'ArrowLeft'
    const shrink = p.panel === 'left' ? 'ArrowLeft' : 'ArrowRight'
    const base = p.measure?.() ?? p.width
    let next: number | null = null
    if (e.key === grow) next = base + step
    else if (e.key === shrink) next = base - step
    else if (e.key === 'Home') next = p.min
    else if (e.key === 'End') next = p.max
    else if (e.key === 'Enter') next = p.defaultWidth
    if (next === null) return
    e.preventDefault()
    p.onWidth(clamp(next))
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={p.label}
      aria-valuenow={Math.round(p.width)}
      aria-valuemin={p.min}
      aria-valuemax={p.max}
      tabIndex={0}
      aria-description={t('Drag or use the arrow keys to change the width; double-click or Enter resets it')}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => p.onWidth(clamp(p.defaultWidth))}
      onKeyDown={onKeyDown}
      className={cx(
        // no-drag: lies on top of the window drag regions of the headers
        'no-drag group absolute inset-y-0 z-30 w-[9px] cursor-col-resize touch-none outline-none',
        p.panel === 'left' ? '-right-[5px]' : '-left-[5px]',
        p.className
      )}
    >
      <span
        aria-hidden
        className={cx(
          'pointer-events-none absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 bg-[#4C8DF6] opacity-0 transition-opacity duration-150',
          'group-hover:opacity-100 group-hover:delay-150 group-focus-visible:opacity-100',
          dragging && 'opacity-100',
          ghostCollapse && 'opacity-40'
        )}
      />
    </div>
  )
}
