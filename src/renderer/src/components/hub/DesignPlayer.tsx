// Playing a design in full screen – the same for slides and canvas, like "Play" in Claude.
// Boards in list order; arrow keys/space bar page through, Esc ends, "Restart" jumps back to the board playback started from.
// Board with "Prototype" or with scripts/controls: clicks go to the page, links to other boards jump
// there (script via ?ls-play=1); Esc and the bar at the bottom stay with the app.
// Board with "Fills the window": at full window size instead of fitted at a fixed size.
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, RotateCcw, X } from 'lucide-react'
import type { DesignBoard } from '@shared/api/hub'
import { cx } from '../../lib/format'
import { useSize } from '../../lib/useSize'
import { t } from '@shared/i18n'

const withPlay = (src: string) => `${src}${src.includes('?') ? '&' : '?'}ls-play=1`

export function DesignPlayer({ boards, start, srcOf, onClose, bar = false }: { boards: DesignBoard[]; start: number; srcOf: (b: DesignBoard) => string; onClose: (i: number) => void; /** Keep the bar with Back and Next in view */ bar?: boolean }) {
  const [i, setI] = useState(Math.min(Math.max(0, start), boards.length - 1))
  const [reload, setReload] = useState(0)
  const [ref, size] = useSize<HTMLDivElement>()
  const frame = useRef<HTMLIFrameElement>(null)
  const iRef = useRef(i)
  iRef.current = i
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const board = boards[i]
  const go = (d: number) => setI((x) => Math.min(boards.length - 1, Math.max(0, x + d)))

  useEffect(() => {
    const el = ref.current
    el?.focus()
    el?.requestFullscreen?.().catch(() => {})
    const onFs = () => !document.fullscreenElement && closeRef.current(iRef.current)
    document.addEventListener('fullscreenchange', onFs)
    return () => {
      document.removeEventListener('fullscreenchange', onFs)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    }
  }, [])

  // After every board change the old frame is gone and with it the focus: keys back to the player
  // (a click into a prototype takes the focus by itself)
  useEffect(() => {
    ref.current?.focus()
  }, [i, reload, ref])

  // Messages only from our own frame: link to another board, keys from the page
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return
      const m = e.data as { __ls?: number; type?: string; board?: string; key?: string }
      if (m?.__ls !== 1) return
      if (m.type === 'play-go' && typeof m.board === 'string') {
        const n = boards.findIndex((b) => b.id === m.board)
        if (n >= 0) setI(n)
      } else if (m.type === 'play-key') {
        if (m.key === 'Escape') closeRef.current(iRef.current)
        else if (m.key === 'ArrowRight' || m.key === 'PageDown') go(1)
        else if (m.key === 'ArrowLeft' || m.key === 'PageUp') go(-1)
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  })

  if (!board) return null
  // Prototype or page with scripts/controls: clicks, keys and mouse wheel go to the page
  const interactive = !!board.interactive || !!board.scripted
  const scale = board.fill ? 1 : Math.max(0.02, Math.min(size.w / board.width, size.h / board.height))
  const src = interactive ? withPlay(srcOf(board)) : srcOf(board)
  return (
    <div
      ref={ref}
      tabIndex={0}
      role="dialog"
      aria-label={t('Play')}
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black outline-none"
      onClick={() => !interactive && go(1)}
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
      {size.w > 0 &&
        (board.fill ? (
          <iframe ref={frame} key={`${src}#${reload}`} title={board.name} src={src} sandbox="allow-scripts" className={cx('h-full w-full border-0 bg-white', !interactive && 'pointer-events-none')} />
        ) : (
          <div className="overflow-hidden bg-white" style={{ width: board.width * scale, height: board.height * scale }}>
            <iframe
              ref={frame}
              key={`${src}#${reload}`}
              title={board.name}
              src={src}
              sandbox="allow-scripts"
              tabIndex={interactive ? 0 : -1}
              className={cx('origin-top-left border-0 bg-white', !interactive && 'pointer-events-none')}
              style={{ width: board.width, height: board.height, transform: `scale(${scale})` }}
            />
          </div>
        ))}
      <div className="group absolute right-0 bottom-0 left-0 flex h-20 items-end justify-center pb-4">
        <div className={cx('flex items-center gap-1 rounded-full bg-black/60 px-2 py-1 text-[12.5px] text-white/85 backdrop-blur transition-opacity group-hover:opacity-100', bar ? 'opacity-90' : 'opacity-0')} onClick={(e) => e.stopPropagation()}>
          <button type="button" aria-label={t('Back')} disabled={i === 0} className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/15 disabled:opacity-40" onClick={() => go(-1)}>
            <ChevronLeft size={15} />
          </button>
          <span className="min-w-[110px] truncate px-1 text-center" title={board.name}>
            {i + 1} / {boards.length} · {board.name}
          </span>
          <button type="button" aria-label={t('Next')} disabled={i === boards.length - 1} className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/15 disabled:opacity-40" onClick={() => go(1)}>
            <ChevronRight size={15} />
          </button>
          <button
            type="button"
            aria-label={t('Restart')}
            title={t('Restart')}
            className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/15"
            onClick={() => {
              setI(Math.min(Math.max(0, start), boards.length - 1))
              setReload((n) => n + 1)
            }}
          >
            <RotateCcw size={14} />
          </button>
          <button type="button" aria-label={t('Stop playing')} className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/15" onClick={() => onClose(i)}>
            <X size={14} />
          </button>
        </div>
      </div>
    </div>
  )
}
