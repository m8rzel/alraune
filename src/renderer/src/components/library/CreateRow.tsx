// „Etwas Neues erstellen“: waagerecht scrollbare Reihe farbiger Kacheln mit Muster und weißem Symbol, rechts runder Pfeil.
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cx } from '../../lib/format'
import { CREATE_TILES, type CreateTile } from './types'
import { t } from '@shared/i18n'

/** Dezentes Muster je Kachel (weiße Linien/Punkte mit wenig Deckkraft). */
function pattern(id: CreateTile['id']): string {
  const w = 'rgba(255,255,255,0.10)'
  switch (id) {
    case 'document':
      return `repeating-linear-gradient(0deg, ${w} 0 1px, transparent 1px 9px)`
    case 'slides':
      return `linear-gradient(135deg, ${w} 25%, transparent 25% 50%, ${w} 50% 75%, transparent 75%) 0 0 / 22px 22px`
    case 'table':
      return `repeating-linear-gradient(0deg, ${w} 0 1px, transparent 1px 12px), repeating-linear-gradient(90deg, ${w} 0 1px, transparent 1px 18px)`
    case 'design':
      return `radial-gradient(circle at 80% 20%, rgba(255,255,255,0.18) 0 18px, transparent 19px), radial-gradient(circle at 15% 90%, ${w} 0 26px, transparent 27px)`
    case 'data':
      return `linear-gradient(to top, ${w} 0 40%, transparent 40%) 8px 100% / 10px 100% no-repeat, linear-gradient(to top, ${w} 0 65%, transparent 65%) 24px 100% / 10px 100% no-repeat, linear-gradient(to top, ${w} 0 30%, transparent 30%) 40px 100% / 10px 100% no-repeat`
    case 'whiteboard':
      return `radial-gradient(${w} 1.2px, transparent 1.4px) 0 0 / 10px 10px`
    default:
      return `repeating-linear-gradient(45deg, ${w} 0 1px, transparent 1px 10px)`
  }
}

export function CreateRow({ onCreate }: { onCreate: (tile: CreateTile, el: HTMLElement) => void }) {
  const scroller = useRef<HTMLDivElement>(null)
  const [edge, setEdge] = useState({ left: false, right: false })
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const update = () => setEdge({ left: el.scrollLeft > 4, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 })
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      ro.disconnect()
    }
  }, [])
  const scrollBy = (dir: 1 | -1) => scroller.current?.scrollBy({ left: dir * 260, behavior: 'smooth' })
  const arrow = (dir: 1 | -1) => (
    <button
      aria-label={dir === 1 ? t('More templates') : t('Back')}
      onClick={() => scrollBy(dir)}
      className={cx(
        'absolute top-[22px] z-[1] flex h-8 w-8 items-center justify-center rounded-full border border-line2 bg-pop text-text2 shadow-[0_2px_8px_rgba(0,0,0,0.12)] transition-colors duration-[120ms] outline-none hover:bg-hover hover:text-ink focus-visible:shadow-[0_0_0_2px_var(--c-accent)]',
        dir === 1 ? '-right-4' : '-left-4'
      )}
    >
      {dir === 1 ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
    </button>
  )
  return (
    <section aria-label={t('Create something new')} className="flex flex-col gap-3">
      <h2 className="m-0 text-[14px] font-medium text-ink">{t('Create something new')}</h2>
      <div className="relative">
        <div ref={scroller} className="no-scrollbar -mx-1 flex gap-3 overflow-x-auto px-1 pb-1" style={{ scrollbarWidth: 'none' }}>
          {CREATE_TILES.map((tile) => {
            const Icon = tile.icon
            return (
              <button key={tile.id} onClick={(e) => onCreate(tile, e.currentTarget)} className="group flex w-[110px] flex-none flex-col gap-2 rounded-[12px] text-left outline-none">
                <span
                  className="relative flex h-[76px] w-full items-center justify-center overflow-hidden rounded-[12px] text-white transition-[transform,box-shadow,filter] duration-[120ms] group-hover:brightness-110 group-focus-visible:shadow-[0_0_0_2px_var(--c-bg),0_0_0_4px_var(--c-accent)] group-active:scale-[0.98]"
                  style={{ background: `${pattern(tile.id)}, ${tile.color}` }}
                >
                  <Icon size={24} strokeWidth={1.8} />
                  {tile.beta && <span className="absolute top-1.5 right-1.5 rounded-[5px] bg-[rgba(255,255,255,0.22)] px-1.5 py-px text-[10px] font-semibold tracking-wide">Beta</span>}
                </span>
                <span className="truncate px-0.5 text-[13px] text-ink">{tile.label}</span>
              </button>
            )
          })}
        </div>
        {edge.left && arrow(-1)}
        {edge.right && arrow(1)}
      </div>
    </section>
  )
}
