// Seitenleiste der Bearbeitungsfläche wie in Claude: Reiter Ebenen, Eigenschaften, Code und Anpassungen.
// Ebenen: Leinwände → Boards → Notizen, mit Suche; Klick zoomt hin. Code: Quelltext des gewählten Boards (nur lesen).
// Eigenschaften: Name, Größe und die Schalter fürs Abspielen des gewählten Boards. Im bearbeiteten Board zeigen
// Eigenschaften, Code und Anpassungen das gewählte Element (der Board-Editor hängt sich dort ein).
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowUpRight, Circle, Copy, Group, Pencil, Search, Spline, Square, SquareDashed, StickyNote, Type } from 'lucide-react'
import type { DesignBoard, DesignNote } from '@shared/api/hub'
import { friendlyError, invoke } from '../../lib/api'
import { SHAPE_LABEL } from './DesignCanvas'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Switch, inputCls } from '../ui'
import { localeTag, t } from '@shared/i18n'

export type SideTab = 'layers' | 'props' | 'code' | 'tweaks'

export function SideTabs({ tab, onTab, trailing }: { tab: SideTab; onTab: (t: SideTab) => void; trailing?: ReactNode }) {
  const tabs: [SideTab, string][] = [
    ['layers', t('Layers')],
    ['props', t('Properties')],
    ['code', t('Code')],
    ['tweaks', t('Tweaks')]
  ]
  return (
    <div role="tablist" aria-label={t('Sidebar')} className="flex h-9 flex-none items-center gap-0.5 border-b border-line-soft px-1">
      {tabs.map(([id, label]) => (
        <button
          key={id}
          role="tab"
          aria-selected={tab === id}
          onClick={() => onTab(id)}
          className={cx('h-7 rounded-md px-[5px] text-[12px] whitespace-nowrap', tab === id ? 'bg-active font-medium text-ink' : 'text-muted hover:bg-hover hover:text-ink')}
        >
          {label}
        </button>
      ))}
      <span className="ml-auto flex items-center">{trailing}</span>
    </div>
  )
}

/** Suchfeld der Ebenen; leere Suche zeigt alles. */
export function LayerSearch({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className="mx-2 mt-2 mb-1 flex h-7 flex-none items-center gap-1.5 rounded-md border border-line2 bg-surface px-2 text-[12.5px] focus-within:border-line3">
      <Search size={12} className="flex-none text-faint" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.stopPropagation()
            onChange('')
          }
        }}
        placeholder={t('Search layers')}
        aria-label={t('Search layers')}
        className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-faint"
      />
    </label>
  )
}

export const matches = (q: string, ...texts: (string | null | undefined)[]) => {
  const n = q.trim().toLocaleLowerCase(localeTag())
  return !n || texts.some((t) => t?.toLocaleLowerCase(localeTag()).includes(n))
}

const LAYER_ICON: Record<string, ReactNode> = {
  note: <StickyNote size={12} className="flex-none" />,
  heading: <Type size={12} className="flex-none" />,
  drawing: <Pencil size={12} className="flex-none" />,
  rect: <Square size={12} className="flex-none" />,
  ellipse: <Circle size={12} className="flex-none" />,
  arrow: <ArrowUpRight size={12} className="flex-none" />,
  frame: <SquareDashed size={12} className="flex-none" />,
  connector: <Spline size={12} className="flex-none" />
}
export const layerName = (n: DesignNote) =>
  n.kind === 'heading'
    ? t('Text')
    : n.kind === 'drawing'
      ? t('Drawing')
      : n.kind === 'shape'
        ? t(SHAPE_LABEL[n.shape ?? 'rect'])
        : n.kind === 'frame'
          ? t('Section')
          : n.kind === 'connector'
            ? t('Connector', undefined, 'whiteboard')
            : t('Note')

type LayerRow = { kind: 'note'; n: DesignNote; inGroup: boolean } | { kind: 'group'; n: DesignNote; size: number }
/** Ab so vielen Zeilen zeichnet die Ebenenliste nur den sichtbaren Teil */
const LAYER_VIRTUAL_FROM = 150
const LAYER_ROW_H = 28

/** Notizen, Texte, Formen und Zeichnungen einer Leinwand als Ebenen unter den Boards. */
export function NoteLayers({
  notes,
  query,
  onPick,
  boardsIn,
  scrollRef
}: {
  notes: DesignNote[]
  query: string
  onPick: (n: DesignNote) => void
  /** Boards je Gruppe (zählen mit) */
  boardsIn?: (cluster: string) => number
  /** Scrollbereich der Liste: mit ihm werden lange Listen nur im sichtbaren Teil gezeichnet */
  scrollRef?: RefObject<HTMLDivElement | null>
}) {
  const list = notes.filter((n) => matches(query, n.text, layerName(n)))
  // Gruppen (⌘G) als eigener Eintrag mit ihren Teilen darunter, in der Reihenfolge ihres ersten Teils
  const members = new Map<string, DesignNote[]>()
  const sizes = new Map<string, number>()
  for (const n of list) {
    if (!n.cluster) continue
    const m = members.get(n.cluster)
    if (m) m.push(n)
    else members.set(n.cluster, [n])
  }
  for (const n of notes) if (n.cluster) sizes.set(n.cluster, (sizes.get(n.cluster) ?? 0) + 1)
  const rows: LayerRow[] = []
  for (const n of list) {
    if (!n.cluster) rows.push({ kind: 'note', n, inGroup: false })
    else if (members.get(n.cluster)![0] === n) {
      rows.push({ kind: 'group', n, size: (sizes.get(n.cluster) ?? 0) + (boardsIn?.(n.cluster) ?? 0) })
      for (const m of members.get(n.cluster)!) rows.push({ kind: 'note', n: m, inGroup: true })
    }
  }
  const virtual = !!scrollRef && rows.length >= LAYER_VIRTUAL_FROM
  if (!rows.length) return null
  return virtual ? <VirtualLayers rows={rows} onPick={onPick} scrollRef={scrollRef!} /> : <>{rows.map((r) => layerRow(r, onPick))}</>
}

function layerRow(r: LayerRow, onPick: (n: DesignNote) => void, style?: CSSProperties) {
  if (r.kind === 'group')
    return (
      <button key={`g:${r.n.cluster}`} type="button" style={style} onClick={() => onPick(r.n)} className="flex h-7 w-full items-center gap-1.5 rounded-md pr-1 pl-4 text-left text-[12.5px] text-text2 hover:bg-hover hover:text-ink">
        <Group size={12} className="flex-none" />
        <span className="min-w-0 truncate">{t('Group')} · {r.size}</span>
      </button>
    )
  const n = r.n
  return (
    <button key={n.id} type="button" style={style} onClick={() => onPick(n)} className={cx('flex h-7 w-full items-center gap-1.5 rounded-md pr-1 text-left text-[12.5px] text-muted hover:bg-hover hover:text-ink', r.inGroup ? 'pl-7' : 'pl-4')}>
      {LAYER_ICON[n.kind === 'shape' ? (n.shape ?? 'rect') : n.kind]}
      <span className="min-w-0 truncate">{n.text.split('\n')[0] || layerName(n)}</span>
    </button>
  )
}

/** Lange Ebenenliste: feste Zeilenhöhe, nur die Zeilen im sichtbaren Teil des Scrollbereichs liegen im DOM. */
function VirtualLayers({ rows, onPick, scrollRef }: { rows: LayerRow[]; onPick: (n: DesignNote) => void; scrollRef: RefObject<HTMLDivElement | null> }) {
  const box = useRef<HTMLDivElement>(null)
  // Abstand der Liste vom Anfang des Scrollbereichs (darüber stehen Boards und andere Leinwände)
  const [offset, setOffset] = useState(0)
  useLayoutEffect(() => {
    const el = box.current
    const sc = scrollRef.current
    if (!el || !sc) return
    const at = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop
    if (Math.abs(at - offset) > 0.5) setOffset(at)
  })
  const v = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LAYER_ROW_H,
    getItemKey: (i) => (rows[i].kind === 'group' ? `g:${rows[i].n.cluster}` : rows[i].n.id),
    scrollMargin: offset,
    overscan: 12
  })
  return (
    <div ref={box} className="relative w-full" style={{ height: v.getTotalSize() }}>
      {v.getVirtualItems().map((it) => layerRow(rows[it.index], onPick, { position: 'absolute', top: 0, left: 0, transform: `translateY(${it.start - offset}px)` }))}
    </div>
  )
}

export function BoardCode({ artifactId, board, version }: { artifactId: string; board: DesignBoard | null; version?: number }) {
  const [html, setHtml] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    setHtml(null)
    setErr(null)
    if (!board) return
    let live = true
    invoke('hub.design.boardHtml', artifactId, board.id, version).then(
      (h) => live && setHtml(h.replace(/\sdata-ls-id\s*=\s*(["'])[^"']*\1/g, '')),
      (e) => live && setErr(friendlyError(e))
    )
    return () => {
      live = false
    }
  }, [artifactId, board?.id, version])
  if (!board) return <p className="m-0 px-3 py-3 text-[12.5px] text-muted">{t('Choose a board to see its code.')}</p>
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 flex-none items-center gap-1 px-3 text-[12px] text-muted">
        <span className="min-w-0 flex-1 truncate font-mono">boards/{board.id}.html</span>
        <button
          type="button"
          aria-label={t('Copy code')}
          title={t('Copy code')}
          disabled={!html}
          className="flex h-6 w-6 items-center justify-center rounded hover:bg-hover hover:text-ink disabled:opacity-40"
          onClick={() => html && void navigator.clipboard.writeText(html).then(() => toast.success(t('Code copied')))}
        >
          <Copy size={12} />
        </button>
      </div>
      {err ? (
        <p className="m-0 px-3 text-[12.5px] text-danger">{err}</p>
      ) : (
        <pre className="selectable m-0 min-h-0 flex-1 overflow-auto border-t border-line-soft bg-raised px-3 py-2 font-mono text-[11.5px] leading-[1.55] whitespace-pre-wrap break-all text-text2">{html ?? t('Loading …')}</pre>
      )}
      <p className="m-0 flex-none px-3 py-2 text-[11.5px] text-faint">{t('Change it in the board itself (double-click) or through the chat.')}</p>
    </div>
  )
}

const SIZES: { label: string; w: number; h: number }[] = [
  { label: 'Desktop', w: 1440, h: 900 },
  { label: 'Laptop', w: 1280, h: 800 },
  { label: 'Tablet', w: 834, h: 1194 },
  { label: 'Mobile', w: 390, h: 844 },
  { label: 'Slide 16:9', w: 1920, h: 1080 }
]

export function BoardTweaks({
  board,
  editable,
  onChange
}: {
  board: DesignBoard | null
  editable: boolean
  onChange: (update: { name?: string; width?: number; height?: number; fill?: boolean; interactive?: boolean }, note: string) => void
}) {
  const [name, setName] = useState(board?.name ?? '')
  const [w, setW] = useState(String(board?.width ?? ''))
  const [h, setH] = useState(String(board?.height ?? ''))
  useEffect(() => {
    setName(board?.name ?? '')
    setW(String(board?.width ?? ''))
    setH(String(board?.height ?? ''))
  }, [board?.id, board?.name, board?.width, board?.height])
  if (!board) return <p className="m-0 px-3 py-3 text-[12.5px] text-muted">{t('Nothing selected')}</p>
  const applySize = () => {
    const nw = Math.round(Number(w))
    const nh = Math.round(Number(h))
    if (!(nw >= 100 && nh >= 100 && nw <= 8000 && nh <= 8000)) {
      setW(String(board.width))
      setH(String(board.height))
      return toast.error(t('Width and height between 100 and 8000 pixels'))
    }
    if (nw !== board.width || nh !== board.height) onChange({ width: nw, height: nh }, t('“{name}” to {w}×{h}', { name: board.name, w: nw, h: nh }))
  }
  const row = (label: string, control: ReactNode, hint?: string) => (
    <div className="flex flex-col gap-1 border-b border-line-soft px-3 py-2.5 last:border-0">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-[12.5px] font-medium text-ink2">{label}</span>
        {control}
      </div>
      {hint && <span className="text-[11.5px] leading-snug text-muted">{hint}</span>}
    </div>
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex flex-col gap-1 border-b border-line-soft px-3 py-2.5">
        <span className="text-[12.5px] font-medium text-ink2">{t('Name')}</span>
        <input
          className={cx(inputCls, 'h-8 text-[13px]')}
          value={name}
          disabled={!editable}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          onBlur={() => name.trim() && name.trim() !== board.name && onChange({ name: name.trim() }, t('Board “{old}” renamed to “{name}”', { old: board.name, name: name.trim() }))}
        />
      </div>
      <div className="flex flex-col gap-1.5 border-b border-line-soft px-3 py-2.5">
        <span className="text-[12.5px] font-medium text-ink2">{t('Size')}</span>
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1.5" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && applySize()}>
          <input aria-label={t('Width')} inputMode="numeric" disabled={!editable} className={cx(inputCls, 'h-8 text-[13px]')} value={w} onChange={(e) => setW(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
          <span className="text-muted">×</span>
          <input aria-label={t('Height')} inputMode="numeric" disabled={!editable} className={cx(inputCls, 'h-8 text-[13px]')} value={h} onChange={(e) => setH(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
        </div>
        <div className="flex flex-wrap gap-1">
          {SIZES.map((s) => (
            <button
              key={s.label}
              type="button"
              disabled={!editable}
              aria-pressed={board.width === s.w && board.height === s.h}
              onClick={() => onChange({ width: s.w, height: s.h }, t('“{name}” as {size} ({w}×{h})', { name: board.name, size: t(s.label), w: s.w, h: s.h }))}
              className={cx('rounded-md border px-1.5 py-0.5 text-[11.5px] disabled:opacity-50', board.width === s.w && board.height === s.h ? 'border-line3 bg-active text-ink' : 'border-line2 text-muted hover:bg-hover hover:text-ink')}
            >
              {t(s.label)}
            </button>
          ))}
        </div>
      </div>
      {row(
        t('Prototype (clickable)'),
        <Switch
          label={t('Prototype (clickable)')}
          disabled={!editable}
          checked={!!board.interactive}
          onChange={(v) => editable && onChange({ interactive: v }, v ? t('“{name}” as a prototype', { name: board.name }) : t('“{name}” no longer a prototype', { name: board.name }))}
        />,
        t('When playing, clicks go to the page; links to other boards jump there.')
      )}
      {row(
        t('Fills the window'),
        <Switch
          label={t('Fills the window')}
          disabled={!editable}
          checked={!!board.fill}
          onChange={(v) => editable && onChange({ fill: v }, v ? t('“{name}” fills the window', { name: board.name }) : t('“{name}” fitted', { name: board.name }))}
        />,
        t('For responsive pages: full window size when playing.')
      )}
      {!editable && <p className="m-0 px-3 py-2.5 text-[11.5px] text-faint">{t('Older version, view only.')}</p>}
    </div>
  )
}

const SHAPE_COLORS = ['#1f1e1d', '#8b8983', '#ffffff', '#c96a4a', '#d8a24a', '#4f9d69', '#3f7fd8', '#7e5ad8', '#d65a7a', '#f4e7b8', '#dbe8f7', '#e3f0e3']

/** Eigenschaften einer Form oder Zeichnung auf der Leinwand: Füllung und Linienfarbe. */
export function ShapeProps({ note, editable, onChange }: { note: DesignNote; editable: boolean; onChange: (patch: { fill?: string; stroke?: string }) => void }) {
  const canFill = note.kind === 'shape' && note.shape !== 'arrow'
  const row = (label: string, value: string | undefined, key: 'fill' | 'stroke', none: string) => (
    <div className="flex flex-col gap-1.5">
      <span className="text-[12px] text-muted">{label}</span>
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={label}>
        <button
          type="button"
          role="radio"
          aria-checked={!value}
          aria-label={none}
          disabled={!editable}
          onClick={() => onChange({ [key]: undefined })}
          className={cx('relative h-6 w-6 overflow-hidden rounded-full border border-line2 bg-surface disabled:opacity-40', !value && 'ring-2 ring-info ring-offset-1')}
        >
          <span className="absolute top-1/2 left-[-2px] h-px w-7 -rotate-45 bg-danger" />
        </button>
        {SHAPE_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={value === c}
            aria-label={c}
            disabled={!editable}
            onClick={() => onChange({ [key]: c })}
            className={cx('h-6 w-6 rounded-full border border-line2 disabled:opacity-40', value === c && 'ring-2 ring-info ring-offset-1')}
            style={{ background: c }}
          />
        ))}
      </div>
    </div>
  )
  return (
    <div className="flex flex-col gap-4 px-3 py-3">
      <div className="text-[13px] font-medium text-ink">{layerName(note)}</div>
      {canFill && row(t('Fill'), note.fill, 'fill', t('No fill'))}
      {row(t('Line'), note.stroke, 'stroke', t('Default color'))}
      <p className="m-0 text-[11.5px] text-muted">
        {note.width} × {note.height ?? note.width} px
      </p>
    </div>
  )
}
