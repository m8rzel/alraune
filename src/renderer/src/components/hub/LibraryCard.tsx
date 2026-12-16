// Bibliothek (Block 5): Kachel und Listenzeile mit echter Vorschau.
// HTML: verkleinertes iframe über leitstand-artifact:// mit sandbox="" (keine Skripte, keine Navigation, keine Formulare),
// pointer-events:none und erst bei Sichtbarkeit geladen. Netz sperrt die CSP des Schemas (connect-src 'none', nur 'self'/data:).
// Bilder: verkleinertes Vorschaubild aus dem Hauptprozess (data-URL). Markdown/Text: Textauszug. Sonst Typ-Symbol.
import { forwardRef, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { AlertTriangle, File, FileCode2, FileText, Globe, Image as ImageIcon, MessageSquareText, MoreHorizontal, Sparkles, Upload } from 'lucide-react'
import { ARTIFACT_SOURCE_LABELS, type LibraryItem } from '@shared/api/hub'
import { invoke } from '../../lib/api'
import { KIND_TINT } from '../../lib/artifacts'
import { agoShort, cx } from '../../lib/format'
import { highlightParts } from '../../lib/library'
import { HarnessLogo, harnessName } from '../HarnessLogo'

/** Breite, in der HTML-Vorschauen gerendert und dann verkleinert werden. */
const RENDER_WIDTH = 1100

const artifactUrl = (id: string, version: number) => `leitstand-artifact://${id}/?v=${version}`

/** true, sobald das Element einmal (fast) sichtbar war. */
function useSeen<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || seen) return
    if (typeof IntersectionObserver === 'undefined') return setSeen(true)
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setSeen(true), { rootMargin: '200px' })
    io.observe(el)
    return () => io.disconnect()
  }, [seen])
  return [ref, seen]
}

function HtmlPreview({ item }: { item: LibraryItem }) {
  const [ref, seen] = useSeen<HTMLDivElement>()
  const [box, setBox] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  const scale = box.w ? box.w / RENDER_WIDTH : 0
  return (
    <div ref={ref} className="relative h-full w-full overflow-hidden bg-white">
      {seen && scale > 0 && (
        <iframe
          title={`Vorschau ${item.title}`}
          src={artifactUrl(item.id, item.version)}
          sandbox=""
          loading="lazy"
          tabIndex={-1}
          aria-hidden
          referrerPolicy="no-referrer"
          className="pointer-events-none absolute top-0 left-0 origin-top-left border-0 bg-white"
          style={{ width: RENDER_WIDTH, height: box.h / scale, transform: `scale(${scale})` }}
        />
      )}
    </div>
  )
}

function ImagePreview({ item }: { item: LibraryItem }) {
  const [ref, seen] = useSeen<HTMLDivElement>()
  const [src, setSrc] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    if (!seen) return
    let alive = true
    invoke('hub.artifacts.thumbnail', item.id)
      .then((d) => alive && setSrc(d))
      .catch(() => alive && setSrc(null))
    return () => {
      alive = false
    }
  }, [seen, item.id, item.version])
  return (
    <div ref={ref} className="flex h-full w-full items-center justify-center overflow-hidden bg-surface">
      {src ? <img src={src} alt="" draggable={false} className="h-full w-full object-cover" /> : src === null ? <KindSymbol item={item} /> : null}
    </div>
  )
}

function TextPreview({ item }: { item: LibraryItem }) {
  return (
    <div className="h-full w-full overflow-hidden bg-surface px-3 py-2.5">
      <p className="m-0 font-mono text-[10.5px] leading-[1.5] break-words whitespace-pre-wrap text-text2">{item.excerpt}</p>
    </div>
  )
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

function KindSymbol({ item }: { item: LibraryItem }) {
  const t = KIND_TINT[item.kind]
  const ext = item.fileName?.split('.').pop()?.toUpperCase()
  const Icon = item.kind === 'link' ? Globe : item.kind === 'image' ? ImageIcon : item.kind === 'markdown' ? FileText : item.kind === 'html' ? FileCode2 : File
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-surface" style={{ color: t.ink }}>
      <Icon size={26} strokeWidth={1.6} />
      <span className="max-w-[90%] truncate text-[11px] font-semibold tracking-wide">{item.kind === 'link' ? hostOf(item.path) : (ext ?? t.label)}</span>
    </div>
  )
}

/** Inhalt des weißen Blatts in der Kachel. */
export function LibraryPreview({ item }: { item: LibraryItem }) {
  if (item.missing)
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-surface text-[11px] text-muted">
        <AlertTriangle size={18} /> Dateien fehlen
      </div>
    )
  if (item.kind === 'html') return <HtmlPreview item={item} />
  if (item.kind === 'image') return <ImagePreview item={item} />
  if (item.excerpt) return <TextPreview item={item} />
  return <KindSymbol item={item} />
}

/** Quelle als Abzeichen: Harness mit Logo, Koordinator, Import-Quelle. */
export function SourceBadge({ item, className }: { item: LibraryItem; className?: string }) {
  let icon: ReactNode = null
  let label: string = ARTIFACT_SOURCE_LABELS[item.source]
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
          <mark key={i} className="rounded-[3px] bg-[rgba(201,106,74,0.22)] px-px text-inherit">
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

/** Kachel im Raster. Fokus per Tab/Pfeilen, Enter öffnet, Rechtsklick oder ⋯ öffnet die Aktionen. */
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
        aria-label={`${item.title} öffnen`}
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
        aria-label={`Aktionen für ${item.title}`}
        title="Aktionen"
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

/** Zeile in der Listenansicht. */
export const LibraryRow = forwardRef<HTMLDivElement, CardProps>(function LibraryRow({ item, q, snippet, index, onOpen, onMenu, onKeyNav }, ref) {
  const t = KIND_TINT[item.kind]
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
        aria-label={`${item.title} öffnen`}
        onClick={onOpen}
        onKeyDown={(e) => onKeyNav(e, index)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg px-2 py-2 outline-none hover:bg-hover focus-visible:shadow-[0_0_0_2px_var(--c-accent)]"
      >
        <span className="h-[44px] w-[64px] flex-none overflow-hidden rounded-md border border-line" style={{ background: t.tint }}>
          <LibraryPreview item={item} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[14px] font-medium text-ink">
            <Highlight text={item.title} q={q} />
          </span>
          <span className="truncate text-xs text-muted">{snippet ? <Highlight text={snippet} q={q} /> : itemMeta(item)}</span>
        </span>
        <SourceBadge item={item} className="flex-none shadow-none" />
        <span className="w-[90px] flex-none text-right text-xs text-muted">{agoShort(item.createdAt)}</span>
      </div>
      <button
        aria-label={`Aktionen für ${item.title}`}
        title="Aktionen"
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
