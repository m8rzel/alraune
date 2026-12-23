// The project's latest artifacts as tiles to flip through (Threads tab); the last tile opens the full list in the Context tab.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import type { Artifact } from '@shared/types'
import { ArtifactThumbnail } from '../../components/hub/ArtifactThumbnail'
import { useOpened } from '../../components/library/prefs'
import { KIND_TINT } from '../../lib/artifacts'
import { cx, relTime } from '../../lib/format'
import { CAROUSEL_MAX, isNewArtifact, listArtifacts } from '../../lib/projectArtifacts'
import { t } from '@shared/i18n'

const GAP = 8
// Three tiles side by side at the default panel width; a wider panel shows more instead of larger ones
const TILE = 'h-[88px] min-w-[clamp(104px,calc((100%-16px)/3),160px)] max-w-[220px] flex-1 snap-start rounded-[10px] border'
const ARROW = 'absolute inset-y-0 flex items-center justify-center rounded-md text-muted transition-colors hover:text-ink'

export function ArtifactCarousel({ artifacts, onOpen, onShowAll }: { artifacts: Artifact[]; onOpen: (a: Artifact) => void; onShowAll: () => void }) {
  const [open, setOpen] = useState(true)
  const [opened] = useOpened()
  const scroller = useRef<HTMLDivElement>(null)
  const [edge, setEdge] = useState({ left: false, right: false })
  const shown = listArtifacts(artifacts).slice(0, CAROUSEL_MAX)

  const measure = useCallback(() => {
    const el = scroller.current
    if (!el) return
    const left = el.scrollLeft > 2
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2
    setEdge((e) => (e.left === left && e.right === right ? e : { left, right }))
  }, [])
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [measure, open, shown.length])

  const page = (dir: -1 | 1) => {
    const el = scroller.current
    el?.scrollBy({ left: dir * (el.clientWidth + GAP), behavior: 'smooth' })
  }

  return (
    <div className="flex flex-col gap-2">
      <button aria-expanded={open} className="flex items-center gap-1 self-start text-[13px] text-muted hover:text-ink" onClick={() => setOpen((v) => !v)}>
        {t('Artifacts')} {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {open && (
        <div className={cx('relative', (edge.left || edge.right) && 'mr-3')}>
          <div ref={scroller} onScroll={measure} role="group" aria-label={t('Artifacts')} className="no-scrollbar flex snap-x snap-mandatory gap-2 overflow-x-auto" style={{ scrollbarWidth: 'none' }}>
            {shown.map((a) => {
              const fresh = isNewArtifact(a, opened)
              return (
                <button
                  key={a.id}
                  onClick={() => onOpen(a)}
                  title={a.title}
                  className={cx('relative flex flex-col overflow-hidden bg-raised text-left transition-colors', TILE, fresh ? 'border-info/40 hover:border-info/70' : 'border-line hover:border-line3')}
                >
                  <ArtifactThumbnail id={a.id} version={a.version} kind={a.kind} label={KIND_TINT[a.kind].label} className="min-h-0 w-full flex-1 border-b border-line" />
                  {fresh && <span className="absolute top-1.5 left-1.5 rounded-[5px] bg-info px-1.5 py-px text-[11px] font-medium text-white">{t('New')}</span>}
                  <span className={cx('flex w-full items-baseline gap-1 px-2 py-1 text-xs', fresh && 'bg-info/10')}>
                    <span className="min-w-0 truncate text-ink">{a.title}</span>
                    <span className="ml-auto flex-none pl-1 text-[11px] text-faint">{relTime(a.createdAt)}</span>
                  </span>
                </button>
              )
            })}
            <button className={cx('flex items-center justify-center border-line text-[13px] text-text2 hover:bg-hover', TILE)} onClick={onShowAll}>
              {t('Show all')}
            </button>
          </div>
          {edge.left && (
            <button type="button" aria-label={t('Previous artifacts')} title={t('Previous artifacts')} onClick={() => page(-1)} className={cx(ARROW, '-left-3.5 w-3.5')}>
              <ChevronLeft size={16} className="flex-none" />
            </button>
          )}
          {edge.right && (
            <button type="button" aria-label={t('More artifacts')} title={t('More artifacts')} onClick={() => page(1)} className={cx(ARROW, '-right-[26px] w-[26px]')}>
              <ChevronRight size={18} className="flex-none" />
            </button>
          )}
        </div>
      )}
    </div>
  )
}
