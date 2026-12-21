// Bibliothek nach claude.ai: Karte im Raster (Blatt mit echter Vorschau ragt unten aus der Fläche), Zeile in der Liste,
// Ordner als Karte/Zeile. Drei-Punkte-Knopf nur bei Hover/Fokus. Vorschau-Logik aus hub/LibraryCard (LibraryPreview).
import { forwardRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { Folder, MoreHorizontal, Pin } from 'lucide-react'
import { ARTIFACT_SOURCE_LABELS } from '@shared/api/hub'
import { agoShort, cx } from '../../lib/format'
import { isImported, timeLabel, typeOf, type LibraryEntry, type LibraryFolder, type LibrarySort } from '../../lib/library'
import { HarnessLogo, harnessName } from '../HarnessLogo'
import { Highlight, LibraryPreview } from '../hub/LibraryCard'
import { TypeIcon } from './types'
import { t, tn } from '@shared/i18n'

export interface EntryProps {
  item: LibraryEntry
  q: string
  snippet?: string
  index: number
  openedAt?: string
  pinned: boolean
  sort: LibrarySort
  /** Menü dieses Eintrags ist offen: Knopf bleibt sichtbar, Karte hervorgehoben. */
  menuOpen: boolean
  onOpen: () => void
  onMenu: (anchor: HTMLElement | { x: number; y: number }) => void
  onKeyNav: (e: KeyboardEvent<HTMLDivElement>, index: number) => void
  onHover: (on: boolean) => void
}

const ago = (iso: string) => {
  const a = agoShort(iso)
  return a === t('now') ? t('just now') : a
}

/** Graue Zeile: Zeit · Harness-Logo Projekt · Quelle bei Importen · vN. */
function MetaLine({ item, openedAt, sort, className }: { item: LibraryEntry; openedAt?: string; sort: LibrarySort; className?: string }) {
  const parts: ReactNode[] = []
  if (item.projectName)
    parts.push(
      <span key="p" className="inline-flex min-w-0 items-center gap-1">
        {item.threadHarness && <HarnessLogo harness={item.threadHarness} size={12} title={harnessName(item.threadHarness)} />}
        <span className="truncate">{item.projectName}</span>
      </span>
    )
  if (isImported(item)) parts.push(<span key="s">{t(ARTIFACT_SOURCE_LABELS[item.source])}</span>)
  if (item.version > 1) parts.push(<span key="v">v{item.version}</span>)
  return (
    <span className={cx('flex min-w-0 items-center gap-1.5 overflow-hidden text-[12.5px] whitespace-nowrap text-muted', className)}>
      <span className="flex-none">{timeLabel(item, openedAt, sort, ago)}</span>
      {parts.map((p, i) => (
        <span key={i} className={cx('flex items-center gap-1.5', i === 0 && item.projectName ? 'min-w-0' : 'flex-none')}>
          <span aria-hidden className="text-faint">
            ·
          </span>
          {p}
        </span>
      ))}
    </span>
  )
}

function MoreButton({ title, visible, onMenu, className }: { title: string; visible: boolean; onMenu: EntryProps['onMenu']; className?: string }) {
  return (
    <button
      aria-label={t('Actions for {title}', { title })}
      title={t('More options')}
      aria-haspopup="menu"
      onClick={(e) => {
        e.stopPropagation()
        onMenu(e.currentTarget)
      }}
      className={cx(
        'flex h-7 w-7 items-center justify-center rounded-lg text-text2 transition-[opacity,background-color] duration-[120ms] outline-none hover:text-ink focus-visible:opacity-100 focus-visible:shadow-[0_0_0_2px_var(--c-accent)]',
        visible ? 'opacity-100' : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100',
        className
      )}
    >
      <MoreHorizontal size={16} />
    </button>
  )
}

/** Karte im Raster. */
export const EntryCard = forwardRef<HTMLDivElement, EntryProps>(function EntryCard(p, ref) {
  const { item, q, snippet, index, openedAt, pinned, sort, menuOpen, onOpen, onMenu, onKeyNav, onHover } = p
  const onContext = (e: MouseEvent) => {
    e.preventDefault()
    onMenu({ x: e.clientX, y: e.clientY })
  }
  return (
    <div className="group relative flex min-w-0 flex-col" onContextMenu={onContext} onMouseEnter={() => onHover(true)} onMouseLeave={() => onHover(false)}>
      <div
        ref={ref}
        role="button"
        tabIndex={0}
        data-lib-index={index}
        aria-label={t('Open {title}', { title: item.title })}
        onClick={onOpen}
        onFocus={() => onHover(true)}
        onBlur={() => onHover(false)}
        onKeyDown={(e) => onKeyNav(e, index)}
        className="flex cursor-pointer flex-col rounded-[14px] text-left outline-none focus-visible:shadow-[0_0_0_2px_var(--c-accent)]"
      >
        <div
          className={cx(
            'relative h-[156px] overflow-hidden rounded-[14px] bg-raised2 px-[22px] pt-[20px] transition-colors duration-[120ms] group-hover:bg-active',
            menuOpen && 'bg-active'
          )}
        >
          <div className="h-[160px] w-full overflow-hidden rounded-t-[6px] bg-surface shadow-[0_0_0_1px_rgba(0,0,0,0.04),0_2px_8px_rgba(0,0,0,0.08)] transition-transform duration-200 group-hover:-translate-y-0.5">
            <LibraryPreview item={item} />
          </div>
          {pinned && (
            <span title={t('Pinned to the sidebar')} className="absolute top-2.5 left-2.5 flex h-6 w-6 items-center justify-center rounded-md bg-pop text-text2 shadow-[0_1px_2px_rgba(0,0,0,0.12)]">
              <Pin size={12} />
            </span>
          )}
        </div>
        <span className="mt-2.5 flex min-w-0 items-center gap-1.5 px-0.5" title={item.title}>
          <span className="truncate text-[14px] font-medium text-ink">
            <Highlight text={item.title} q={q} />
          </span>
        </span>
        <MetaLine item={item} openedAt={openedAt} sort={sort} className="mt-0.5 px-0.5" />
        {snippet && (
          <span className="mt-1 line-clamp-2 px-0.5 text-xs text-text2">
            <Highlight text={snippet} q={q} />
          </span>
        )}
      </div>
      <MoreButton title={item.title} visible={menuOpen} onMenu={onMenu} className="absolute top-2 right-2 bg-pop shadow-[0_1px_3px_rgba(0,0,0,0.14)]" />
    </div>
  )
})

/** Zeile in der Listenansicht (~33 px). */
export const EntryRow = forwardRef<HTMLDivElement, EntryProps>(function EntryRow(p, ref) {
  const { item, q, snippet, index, openedAt, pinned, sort, menuOpen, onOpen, onMenu, onKeyNav, onHover } = p
  return (
    <div
      className={cx('group relative flex items-center rounded-lg transition-colors duration-[120ms] hover:bg-hover', menuOpen && 'bg-hover')}
      onContextMenu={(e) => {
        e.preventDefault()
        onMenu({ x: e.clientX, y: e.clientY })
      }}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
    >
      <div
        ref={ref}
        role="button"
        tabIndex={0}
        data-lib-index={index}
        aria-label={t('Open {title}', { title: item.title })}
        onClick={onOpen}
        onFocus={() => onHover(true)}
        onBlur={() => onHover(false)}
        onKeyDown={(e) => onKeyNav(e, index)}
        className="flex min-h-[34px] min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg py-1.5 pr-10 pl-2.5 outline-none focus-visible:shadow-[0_0_0_2px_var(--c-accent)]"
      >
        <TypeIcon type={typeOf(item)} size={15} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[14px] text-ink">
              <Highlight text={item.title} q={q} />
            </span>
            {pinned && <Pin size={11} className="flex-none text-faint" aria-label={t('pinned')} />}
          </span>
          {snippet && (
            <span className="truncate text-xs text-text2">
              <Highlight text={snippet} q={q} />
            </span>
          )}
        </span>
        <MetaLine item={item} openedAt={openedAt} sort={sort} className="max-w-[55%] flex-none justify-end" />
      </div>
      <MoreButton title={item.title} visible={menuOpen} onMenu={onMenu} className="absolute top-1/2 right-1 -translate-y-1/2 hover:bg-active" />
    </div>
  )
})

interface FolderProps {
  folder: LibraryFolder
  count: number
  q: string
  menuOpen: boolean
  onOpen: () => void
  onMenu: (anchor: HTMLElement | { x: number; y: number }) => void
}

const countLabel = (n: number) => tn(n, '{count} item', '{count} items')

export function FolderCard({ folder, count, q, menuOpen, onOpen, onMenu }: FolderProps) {
  return (
    <div
      className="group relative flex min-w-0 flex-col"
      onContextMenu={(e) => {
        e.preventDefault()
        onMenu({ x: e.clientX, y: e.clientY })
      }}
    >
      <div
        role="button"
        tabIndex={0}
        aria-label={t('Open folder {name}', { name: folder.name })}
        onClick={onOpen}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onOpen())}
        className="flex cursor-pointer flex-col rounded-[14px] text-left outline-none focus-visible:shadow-[0_0_0_2px_var(--c-accent)]"
      >
        <div className={cx('flex h-[156px] items-center justify-center rounded-[14px] bg-raised2 text-muted transition-colors duration-[120ms] group-hover:bg-active', menuOpen && 'bg-active')}>
          <Folder size={44} strokeWidth={1.3} />
        </div>
        <span className="mt-2.5 truncate px-0.5 text-[14px] font-medium text-ink">
          <Highlight text={folder.name} q={q} />
        </span>
        <span className="mt-0.5 px-0.5 text-[12.5px] text-muted">{t('Folder · {count}', { count: countLabel(count) })}</span>
      </div>
      <MoreButton title={folder.name} visible={menuOpen} onMenu={onMenu} className="absolute top-2 right-2 bg-pop shadow-[0_1px_3px_rgba(0,0,0,0.14)]" />
    </div>
  )
}

export function FolderRow({ folder, count, q, menuOpen, onOpen, onMenu }: FolderProps) {
  return (
    <div
      className={cx('group relative flex items-center rounded-lg transition-colors duration-[120ms] hover:bg-hover', menuOpen && 'bg-hover')}
      onContextMenu={(e) => {
        e.preventDefault()
        onMenu({ x: e.clientX, y: e.clientY })
      }}
    >
      <div
        role="button"
        tabIndex={0}
        aria-label={t('Open folder {name}', { name: folder.name })}
        onClick={onOpen}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onOpen())}
        className="flex min-h-[34px] min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg py-1.5 pr-10 pl-2.5 outline-none focus-visible:shadow-[0_0_0_2px_var(--c-accent)]"
      >
        <Folder size={15} strokeWidth={1.9} className="flex-none text-muted" />
        <span className="min-w-0 flex-1 truncate text-[14px] text-ink">
          <Highlight text={folder.name} q={q} />
        </span>
        <span className="flex-none text-[12.5px] text-muted">{countLabel(count)}</span>
      </div>
      <MoreButton title={folder.name} visible={menuOpen} onMenu={onMenu} className="absolute top-1/2 right-1 -translate-y-1/2 hover:bg-active" />
    </div>
  )
}
