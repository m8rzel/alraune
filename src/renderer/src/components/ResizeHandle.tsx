// Ziehbarer Spaltentrenner: dünne blaue Linie bei Hover/Fokus/Ziehen, col-resize-Cursor,
// Doppelklick setzt zurück, Pfeiltasten ändern die Breite (Umschalt = große Schritte).
import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { cx } from '../lib/format'

interface ResizeHandleProps {
  /** Wo die Spalte liegt, deren Breite der Trenner ändert: links (Seitenleiste) oder rechts (Seitenpanel). */
  panel: 'left' | 'right'
  /** Aktuelle Breite in px. */
  width: number
  min: number
  max: number
  /** Breite nach Doppelklick bzw. Enter. */
  defaultWidth: number
  /** Live beim Ziehen und bei Tasten. */
  onWidth: (w: number) => void
  /** Unterhalb dieser Breite (beim Loslassen) wird die Spalte eingeklappt. */
  collapseBelow?: number
  onCollapse?: () => void
  /** Liefert die echte Breite beim Start (z. B. wenn die Spalte gerade per Prozent breit ist). */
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
  // Wird der Griff mitten im Ziehen ausgehängt (Seitenleiste per Kürzel eingeklappt), Cursor/Markierung freigeben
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
      // Einklappen merkt sich die letzte sinnvolle Breite nicht als Minimum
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
        // no-drag: liegt oben über den Fenster-Zieh-Regionen der Kopfzeilen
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
