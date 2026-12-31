import { keyBelongsElsewhere } from '../../lib/keys'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Maximize2, Play } from 'lucide-react'
import type { DesignBoard } from '@shared/api/hub'
import { Button } from '../ui'
import { DesignPlayer } from './DesignPlayer'
import { useSize } from '../../lib/useSize'
import { useScrollZoom } from '../ScrollZoom'
import { t } from '@shared/i18n'

const fitSlide = (board: DesignBoard, w: number, h: number, pad = 0) => Math.max(0.02, Math.min((w - pad * 2) / board.width, (h - pad * 2) / board.height))

function Slide({ board, src, scale, onOpenAt }: { board: DesignBoard; src: string; scale: number; onOpenAt?: (at: { x: number; y: number }) => void }) {
  return (
    <div
      className="m-auto flex-none overflow-hidden bg-white shadow-[0_1px_6px_rgba(0,0,0,0.14)]"
      style={{ width: board.width * scale, height: board.height * scale }}
      onDoubleClick={
        onOpenAt &&
        ((e) => {
          e.stopPropagation()
          const r = e.currentTarget.getBoundingClientRect()
          onOpenAt({ x: Math.round((e.clientX - r.left) / scale), y: Math.round((e.clientY - r.top) / scale) })
        })
      }
    >
      <iframe key={src} title={board.name} src={src} sandbox="allow-scripts" tabIndex={-1} className="pointer-events-none origin-top-left border-0 bg-white" style={{ width: board.width, height: board.height, transform: `scale(${scale})` }} />
    </div>
  )
}

/**
 * Slides: one after another, thumbnail strip at the bottom, presenting in full screen (arrow keys, space bar, Esc).
 * Order = order of the page list.
 */
export function DesignSlides({
  artifactId,
  viewOnly = false,
  boards,
  srcOf,
  current,
  onCurrent,
  onOpen,
  leading,
  trailing
}: {
  artifactId: string
  /** Design on another computer: opens large instead of the editor */
  viewOnly?: boolean
  boards: DesignBoard[]
  srcOf: (b: DesignBoard) => string
  current: string | null
  onCurrent: (id: string) => void
  /** at: position of the double click on the slide */
  onOpen: (id: string, at?: { x: number; y: number }) => void
  leading: ReactNode
  trailing: ReactNode
}) {
  const idx = Math.max(0, boards.findIndex((b) => b.id === current))
  const board = boards[idx]
  const [presenting, setPresenting] = useState(false)
  const [stage, size] = useSize<HTMLDivElement>()
  const root = useRef<HTMLDivElement>(null)
  const { z, bar } = useScrollZoom(artifactId, root, stage, { fit: board && size.w ? fitSlide(board, size.w, size.h, 28) : 1, initial: 'fit', enabled: !presenting })
  const strip = useRef<HTMLDivElement>(null)
  const go = (d: number) => {
    const n = boards[Math.min(boards.length - 1, Math.max(0, idx + d))]
    if (n) onCurrent(n.id)
  }
  // Arrow keys work as long as the slides are visible – not only after a click into the area
  useEffect(() => {
    if (presenting) return
    const onKey = (e: KeyboardEvent) => {
      if (keyBelongsElsewhere(e)) return
      const d = ['ArrowRight', 'ArrowDown', 'PageDown'].includes(e.key) ? 1 : ['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key) ? -1 : 0
      if (d) {
        e.preventDefault()
        go(d)
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault()
        go(e.key === 'Home' ? -boards.length : boards.length)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  useEffect(() => {
    strip.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [idx])
  if (!board) return null
  const btn = 'flex h-7 items-center gap-1 rounded-md px-2 text-[12.5px] text-muted hover:bg-hover hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent'

  return (
    <div
      className="flex min-w-0 flex-1 flex-col outline-none"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return // Buttons, thumbnails and presentation handle their keys themselves
        if (e.key === 'Enter' && !e.metaKey) onOpen(board.id) // ⌘↩ plays (DesignViewer); arrow keys: see above, window-wide
      }}
    >
      <div className="flex h-9 flex-none items-center gap-1 border-b border-line-soft px-2">
        {leading}
        <div className="mx-1 h-4 w-px bg-line-soft" />
        <button type="button" className={btn} disabled={idx === 0} onClick={() => go(-1)} aria-label={t('Previous slide')}>
          <ChevronLeft size={14} />
        </button>
        <span className="text-[12.5px] text-muted tabular-nums">
          {idx + 1} / {boards.length}
        </span>
        <button type="button" className={btn} disabled={idx >= boards.length - 1} onClick={() => go(1)} aria-label={t('Next slide')}>
          <ChevronRight size={14} />
        </button>
        <span className="ml-auto" />
        <button type="button" className={btn} onClick={() => onOpen(board.id)}>
          <Maximize2 size={13} /> {viewOnly ? t('Open') : t('Edit', undefined, 'open editor')}
        </button>
        <Button size="sm" variant="primary" onClick={() => setPresenting(true)}>
          <Play size={13} /> {t('Present')}
        </Button>
        {trailing}
      </div>
      <div ref={root} className="relative flex min-h-0 flex-1 flex-col">
        <div ref={stage} className="flex min-h-0 flex-1 overflow-auto bg-raised" onDoubleClick={() => onOpen(board.id)}>
          {size.w > 0 && <Slide board={board} src={srcOf(board)} scale={z} onOpenAt={(at) => onOpen(board.id, at)} />}
        </div>
        {bar}
      </div>
      <div ref={strip} className="flex h-[104px] flex-none gap-2.5 overflow-x-auto border-t border-line-soft bg-surface px-3 py-2.5" role="listbox" aria-label={t('Slides')}>
        {boards.map((b, i) => (
          <button
            key={b.id}
            type="button"
            role="option"
            aria-selected={i === idx}
            aria-current={i === idx}
            aria-label={t('Slide {n}: {name}', { n: i + 1, name: b.name })}
            onClick={() => onCurrent(b.id)}
            onDoubleClick={() => onOpen(b.id)}
            className={`flex flex-none flex-col items-start gap-1 rounded-md p-0.5 ${i === idx ? 'outline-2 outline-info' : 'hover:outline-1 hover:outline-line3'}`}
          >
            <Slide board={b} src={srcOf(b)} scale={fitSlide(b, 128, 64)} />
            <span className="max-w-[128px] truncate text-[11px] text-muted">
              {i + 1}. {b.name}
            </span>
          </button>
        ))}
      </div>
      {presenting && <DesignPlayer boards={boards} start={idx} srcOf={srcOf} onClose={(i) => { setPresenting(false); onCurrent(boards[i].id) }} />}
    </div>
  )
}
