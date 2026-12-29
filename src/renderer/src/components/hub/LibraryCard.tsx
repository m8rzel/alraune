// Library (block 5): tile and list row with a real preview.
// The main process renders thumbnails for every kind (hub/thumbnail-render.ts, sandboxed window or Quick Look),
// only once the tile becomes visible; links show their icon with the address.
import { forwardRef, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { AlertTriangle, File, FileCode2, FileText, Globe, Image as ImageIcon, MessageSquareText, MoreHorizontal, Sparkles, Upload } from 'lucide-react'
import { ARTIFACT_SOURCE_LABELS, type LibraryItem } from '@shared/api/hub'
import { ArtifactThumbnail } from './ArtifactThumbnail'
import { KIND_TINT } from '../../lib/artifacts'
import { agoShort, cx } from '../../lib/format'
import { highlightParts } from '../../lib/library'
import { HarnessLogo, harnessName } from '../HarnessLogo'
import { t } from '@shared/i18n'

function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

function KindSymbol({ item }: { item: LibraryItem }) {
  const tint = KIND_TINT[item.kind]
  const ext = item.fileName?.split('.').pop()?.toUpperCase()
  const Icon = item.kind === 'link' ? Globe : item.kind === 'image' ? ImageIcon : item.kind === 'markdown' ? FileText : item.kind === 'html' ? FileCode2 : File
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-surface" style={{ color: tint.ink }}>
      <Icon size={26} strokeWidth={1.6} />
      <span className="max-w-[90%] truncate text-[11px] font-semibold tracking-wide">{item.kind === 'link' ? hostOf(item.path) : (ext ?? tint.label)}</span>
    </div>
  )
}

/** Content of the white sheet in the tile. */
export function LibraryPreview({ item }: { item: LibraryItem }) {
  if (item.missing)
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-surface text-[11px] text-muted">
        <AlertTriangle size={18} /> {t('Files missing')}
      </div>
    )
  if (item.kind === 'link') return <KindSymbol item={item} />
  // One source for all thumbnails (also chat card and threads panel): rendered image, otherwise the kind's icon
  const ext = item.fileName?.split('.').pop()?.toUpperCase()
  return <ArtifactThumbnail id={item.id} version={item.version} kind={item.kind} design={item.isDesign} model={item.isModel} label={ext ?? (item.isModel ? t('3D model') : KIND_TINT[item.kind].label)} className="h-full w-full" />
}

/** Source as a badge: harness with initials, coordinator, import source. */
export function SourceBadge({ item, className }: { item: LibraryItem; className?: string }) {
  let icon: ReactNode = null
  let label: string = t(ARTIFACT_SOURCE_LABELS[item.source])
  if (item.source === 'thread' && item.threadHarness) {
    icon = <HarnessLogo harness={item.threadHarness} size={13} />
    label = harnessName(item.threadHarness)
  } else if (item.source === 'coordinator') icon = <Sparkles size={11} className="text-accent" />
  else if (item.source !== 'thread') icon = <Upload size={10} className="text-muted" />
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-md bg-pop px-[7px] py-0.5 text-[11px] font-medium text-ink2 shadow-[0_1px_2px_rgba(0,0,0,0.08)]', className)}>
      {icon}
      {label}
    </span>
  )
}

export function Highlight({ text, q }: { text: string; q: string }) {
  return (
    <>
      {highlightParts(text, q).map((p, i) =>
        p.hit ? (
          <mark key={i} className="rounded-[3px] bg-accent-soft px-px text-inherit">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        )
      )}
    </>
  )
}

export const itemMeta = (i: LibraryItem) => `${KIND_TINT[i.kind].label} · v${i.version} · ${agoShort(i.createdAt)}${i.projectName ? ' · ' + i.projectName : ''}`

interface CardProps {
  item: LibraryItem
  q: string
  snippet?: string
  index: number
  onOpen: () => void
  onMenu: (anchor: HTMLElement | { x: number; y: number }) => void
  onKeyNav: (e: KeyboardEvent<HTMLDivElement>, index: number) => void
}

/** Tile in the grid. Focus via Tab/arrows, Enter opens, right-click or ⋯ opens the actions. */
export const LibraryCard = forwardRef<HTMLDivElement, CardProps>(function LibraryCard({ item, q, snippet, index, onOpen, onMenu, onKeyNav }, ref) {
  const menuBtn = useRef<HTMLButtonElement>(null)
  const onContext = (e: MouseEvent) => {
    e.preventDefault()
    onMenu({ x: e.clientX, y: e.clientY })
  }
  return (
    <div className="group relative flex min-w-0 flex-col gap-1.5" onContextMenu={onContext}>
      <div
        ref={ref}
        role="button"
        tabIndex={0}
        data-lib-index={index}
        aria-label={t('Open {title}', { title: item.title })}
        onClick={onOpen}
        onKeyDown={(e) => onKeyNav(e, index)}
        className="flex cursor-pointer flex-col gap-1.5 rounded-xl text-left outline-none focus-visible:shadow-[0_0_0_2px_var(--c-accent)]"
      >
        <div className="relative flex h-[150px] items-end justify-center overflow-hidden rounded-xl bg-raised2 px-[22px] pt-[18px] transition-shadow group-hover:shadow-[0_6px_18px_rgba(0,0,0,0.07)]">
          <div className="h-[118px] w-full overflow-hidden rounded-t-md shadow-[0_1px_4px_rgba(0,0,0,0.08)]">
            <LibraryPreview item={item} />
          </div>
          <SourceBadge item={item} className="absolute top-2.5 left-2.5" />
          {item.commentCount > 0 && (
            <span className="absolute top-2.5 right-10 flex items-center gap-1 rounded-md bg-pop px-[7px] py-0.5 text-[11px] text-ink2 shadow-[0_1px_2px_rgba(0,0,0,0.08)]">
              <MessageSquareText size={11} /> {item.commentCount}
            </span>
          )}
        </div>
        <span className="truncate px-1 text-[14px] font-medium text-ink" title={item.title}>
          <Highlight text={item.title} q={q} />
        </span>
        <span className="truncate px-1 text-xs text-muted">{itemMeta(item)}</span>
        {snippet && (
          <span className="line-clamp-2 px-1 text-xs text-text2">
            <Highlight text={snippet} q={q} />
          </span>
        )}
      </div>
      <button
        ref={menuBtn}
        aria-label={t('Actions for {title}', { title: item.title })}
        title={t('Actions')}
        onClick={(e) => {
          e.stopPropagation()
          onMenu(e.currentTarget)
        }}
        className="absolute top-2 right-2 flex h-7 w-7 items-center justify-center rounded-md bg-pop text-text2 opacity-0 shadow-[0_1px_2px_rgba(0,0,0,0.12)] transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 hover:text-ink focus-visible:opacity-100"
      >
        <MoreHorizontal size={15} />
      </button>
    </div>
  )
})

/** Row in the list view. */
export const LibraryRow = forwardRef<HTMLDivElement, CardProps>(function LibraryRow({ item, q, snippet, index, onOpen, onMenu, onKeyNav }, ref) {
  const tint = KIND_TINT[item.kind]
  return (
    <div
      className="group relative flex items-center gap-3 border-b border-line-soft"
      onContextMenu={(e) => {
        e.preventDefault()
        onMenu({ x: e.clientX, y: e.clientY })
      }}
    >
      <div
        ref={ref}
        role="button"
        tabIndex={0}
        data-lib-index={index}
        aria-label={t('Open {title}', { title: item.title })}
        onClick={onOpen}
        onKeyDown={(e) => onKeyNav(e, index)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg px-2 py-2 outline-none hover:bg-hover focus-visible:shadow-[0_0_0_2px_var(--c-accent)]"
      >
        <span className="h-[44px] w-[64px] flex-none overflow-hidden rounded-md border border-line" style={{ background: tint.tint }}>
          <LibraryPreview item={item} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[14px] font-medium text-ink">
            <Highlight text={item.title} q={q} />
          </span>
          <span className="truncate text-xs text-muted">{snippet ? <Highlight text={snippet} q={q} /> : itemMeta(item)}</span>
        </span>
        <SourceBadge item={item} className="flex-none shadow-none" />
        <span className="label-mono w-[90px] flex-none text-right text-xs text-muted">{agoShort(item.createdAt)}</span>
      </div>
      <button
        aria-label={t('Actions for {title}', { title: item.title })}
        title={t('Actions')}
        onClick={(e) => {
          e.stopPropagation()
          onMenu(e.currentTarget)
        }}
        className="mr-1 flex h-7 w-7 flex-none items-center justify-center rounded-md text-text2 hover:bg-hover hover:text-ink"
      >
        <MoreHorizontal size={15} />
      </button>
    </div>
  )
})
