import { keyBelongsElsewhere } from '../../lib/keys'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Maximize2, Play, X } from 'lucide-react'
import type { DesignBoard } from '@shared/api/hub'
import { Button } from '../ui'

/** Gemessene Größe eines Elements (für das Einpassen der Folie). */
function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [s, setS] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setS({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    setS({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [])
  return [ref, s] as const
}

function Slide({ board, src, w, h, pad = 0 }: { board: DesignBoard; src: string; w: number; h: number; pad?: number }) {
  const scale = Math.max(0.02, Math.min((w - pad * 2) / board.width, (h - pad * 2) / board.height))
  return (
    <div className="overflow-hidden bg-white shadow-[0_1px_6px_rgba(0,0,0,0.14)]" style={{ width: board.width * scale, height: board.height * scale }}>
      <iframe key={src} title={board.name} src={src} sandbox="allow-scripts" tabIndex={-1} className="pointer-events-none origin-top-left border-0 bg-white" style={{ width: board.width, height: board.height, transform: `scale(${scale})` }} />
    </div>
  )
}

/**
 * Folien: eine nach der anderen, unten die Miniaturleiste, Präsentieren im Vollbild (Pfeiltasten, Leertaste, Esc).
 * Reihenfolge = Reihenfolge der Seitenliste.
 */
export function DesignSlides({
  boards,
  srcOf,
  current,
  onCurrent,
  onOpen,
  leading,
  trailing
}: {
  boards: DesignBoard[]
  srcOf: (b: DesignBoard) => string
  current: string | null
  onCurrent: (id: string) => void
  onOpen: (id: string) => void
  leading: ReactNode
  trailing: ReactNode
}) {
  const idx = Math.max(0, boards.findIndex((b) => b.id === current))
  const board = boards[idx]
  const [presenting, setPresenting] = useState(false)
  const [stage, size] = useSize<HTMLDivElement>()
  const strip = useRef<HTMLDivElement>(null)
  const go = (d: number) => {
    const n = boards[Math.min(boards.length - 1, Math.max(0, idx + d))]
    if (n) onCurrent(n.id)
  }
  // Pfeiltasten wirken, solange die Folien zu sehen sind – nicht erst nach einem Klick in die Fläche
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
        if (e.target !== e.currentTarget) return // Knöpfe, Miniaturen und Präsentation behandeln ihre Tasten selbst
        if (e.key === 'Enter') onOpen(board.id) // Pfeiltasten: siehe oben, fensterweit
      }}
    >
      <div className="flex h-9 flex-none items-center gap-1 border-b border-line-soft px-2">
        {leading}
        <div className="mx-1 h-4 w-px bg-line-soft" />
        <button type="button" className={btn} disabled={idx === 0} onClick={() => go(-1)} aria-label="Vorherige Folie">
          <ChevronLeft size={14} />
        </button>
        <span className="text-[12.5px] text-muted tabular-nums">
          {idx + 1} / {boards.length}
        </span>
        <button type="button" className={btn} disabled={idx >= boards.length - 1} onClick={() => go(1)} aria-label="Nächste Folie">
          <ChevronRight size={14} />
        </button>
        <span className="ml-auto" />
        <button type="button" className={btn} onClick={() => onOpen(board.id)}>
          <Maximize2 size={13} /> Bearbeiten
        </button>
        <Button size="sm" variant="primary" onClick={() => setPresenting(true)}>
          <Play size={13} /> Präsentieren
        </Button>
        {trailing}
      </div>
      <div ref={stage} className="flex min-h-0 flex-1 items-center justify-center bg-raised" onDoubleClick={() => onOpen(board.id)}>
        {size.w > 0 && <Slide board={board} src={srcOf(board)} w={size.w} h={size.h} pad={28} />}
      </div>
      <div ref={strip} className="flex h-[104px] flex-none gap-2.5 overflow-x-auto border-t border-line-soft bg-surface px-3 py-2.5" role="listbox" aria-label="Folien">
        {boards.map((b, i) => (
          <button
            key={b.id}
            type="button"
            role="option"
            aria-selected={i === idx}
            aria-current={i === idx}
            aria-label={`Folie ${i + 1}: ${b.name}`}
            onClick={() => onCurrent(b.id)}
            onDoubleClick={() => onOpen(b.id)}
            className={`flex flex-none flex-col items-start gap-1 rounded-md p-0.5 ${i === idx ? 'outline-2 outline-info' : 'hover:outline-1 hover:outline-line3'}`}
          >
            <Slide board={b} src={srcOf(b)} w={128} h={64} />
            <span className="max-w-[128px] truncate text-[11px] text-muted">
              {i + 1}. {b.name}
            </span>
          </button>
        ))}
      </div>
      {presenting && <Presenter boards={boards} start={idx} srcOf={srcOf} onClose={(i) => { setPresenting(false); onCurrent(boards[i].id) }} />}
    </div>
  )
}

function Presenter({ boards, start, srcOf, onClose }: { boards: DesignBoard[]; start: number; srcOf: (b: DesignBoard) => string; onClose: (i: number) => void }) {
  const [i, setI] = useState(start)
  const [ref, size] = useSize<HTMLDivElement>()
  useEffect(() => {
    const el = ref.current
    el?.focus()
    el?.requestFullscreen?.().catch(() => {})
    const onFs = () => !document.fullscreenElement && onClose(iRef.current)
    document.addEventListener('fullscreenchange', onFs)
    return () => {
      document.removeEventListener('fullscreenchange', onFs)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    }
  }, [])
  const iRef = useRef(i)
  iRef.current = i
  const go = (d: number) => setI((x) => Math.min(boards.length - 1, Math.max(0, x + d)))
  return (
    <div
      ref={ref}
      tabIndex={0}
      role="dialog"
      aria-label="Präsentation"
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black outline-none"
      onClick={() => go(1)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (['ArrowRight', 'ArrowDown', ' ', 'PageDown', 'Enter'].includes(e.key)) {
          e.preventDefault()
          go(1)
        } else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(e.key)) {
          e.preventDefault()
          go(-1)
        } else if (e.key === 'Home') setI(0)
        else if (e.key === 'End') setI(boards.length - 1)
        else if (e.key === 'Escape') {
          e.preventDefault()
          onClose(i)
        }
      }}
    >
      {size.w > 0 && <Slide board={boards[i]} src={srcOf(boards[i])} w={size.w} h={size.h} />}
      <div className="group absolute right-0 bottom-0 left-0 flex h-16 items-end justify-center pb-4">
        <div className="flex items-center gap-3 rounded-full bg-white/10 px-4 py-1.5 text-[12.5px] text-white/80 opacity-0 transition-opacity group-hover:opacity-100">
          {i + 1} / {boards.length}
          <button
            type="button"
            aria-label="Präsentation beenden"
            className="flex h-6 w-6 items-center justify-center rounded-full hover:bg-white/15"
            onClick={(e) => {
              e.stopPropagation()
              onClose(i)
            }}
          >
            <X size={14} />
          </button>
        </div>
      </div>
    </div>
  )
}
