// Bibliothek (Block 5): Reiter, Suche über Titel und Textinhalt mit Hervorhebung, Filter (Quelle mit Logo, Projekt, Typ),
// Sortierung, Raster/Liste mit echter Vorschau, Aktionen je Kachel, „Neu“-Menü. Filter werden per Pref gemerkt.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { CalendarClock, ChevronDown, Copy, Download, ExternalLink, FilePlus2, FileUp, FolderOpen, LayoutGrid, Link2, List, MessageSquare, Pencil, Plus, Search, Trash2, X } from 'lucide-react'
import { ARTIFACT_SOURCE_LABELS, type ArtifactSource, type LibraryItem, type ScheduledTask } from '@shared/api/hub'
import { THREAD_STATUS_LABELS, type Project, type Thread } from '@shared/types'
import { HarnessLogo, harnessName } from '../components/HarnessLogo'
import { HeaderLead } from '../components/HeaderLead'
import { ArtifactDetail } from '../components/hub/ArtifactDetail'
import { ImportDialog, selectCls, type ImportMode } from '../components/hub/ImportDialog'
import { Highlight, LibraryCard, LibraryRow } from '../components/hub/LibraryCard'
import { DOC_TEMPLATES } from '../components/docTemplates'
import { Menu, MenuButton, useMenuState, withClose, type MenuEntry } from '../components/Menu'
import { Button, Empty, Field, inputCls, Modal, Spinner } from '../components/ui'
import { act, invoke, onUiEvent, useApi } from '../lib/api'
import { KIND_TINT } from '../lib/artifacts'
import { agoShort, cx, ld } from '../lib/format'
import {
  DEFAULT_LIBRARY_FILTERS,
  effectiveFilters,
  filterItems,
  gridMove,
  isImported,
  sortItems,
  sourceKeysOf,
  TAB_LABELS,
  titleMatches,
  visibleTabs,
  type LibraryFilters,
  type LibraryTab
} from '../lib/library'
import { PREF, usePref } from '../lib/prefs'
import { useStore } from '../lib/store'
import { toast } from '../lib/toast'
import { Select } from '../components/controls'

/** Threads aller Projekte, für Reiter „Chats“ und „Thread öffnen“. */
function useThreads(projectIds: string[]): Thread[] {
  const [list, setList] = useState<Thread[]>([])
  const [tick, setTick] = useState(0)
  useEffect(() => onUiEvent((e) => e.type === 'thread.updated' && setTick((t) => t + 1)), [])
  const key = projectIds.join(',')
  useEffect(() => {
    let alive = true
    Promise.all(projectIds.map((p) => invoke('threads.list', p).catch(() => [] as Thread[]))).then((all) => {
      if (alive) setList(all.flat())
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick])
  return list
}

/** Inhaltstreffer zur Suche (verzögert), id → Ausschnitt. */
function useContentHits(q: string, reloadKey: unknown): Map<string, string> {
  const [hits, setHits] = useState<Map<string, string>>(new Map())
  useEffect(() => {
    const query = q.trim()
    if (query.length < 2) {
      setHits(new Map())
      return
    }
    let alive = true
    const t = setTimeout(() => {
      invoke('hub.artifacts.searchText', query)
        .then((r) => alive && setHits(new Map(r.map((h) => [h.artifactId, h.snippet]))))
        .catch(() => alive && setHits(new Map()))
    }, 180)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [q, reloadKey])
  return hits
}

const DAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']
function rhythm(t: ScheduledTask): string {
  if (t.frequency === 'daily') return `Täglich um ${t.time}`
  const days = [1, 2, 3, 4, 5, 6, 0].filter((d) => t.weekdays.includes(d)).map((d) => DAYS[d])
  return `${days.join(', ')} um ${t.time}`
}

function sourceLabel(key: string): string {
  if (key.startsWith('h:')) return harnessName(key.slice(2))
  return ARTIFACT_SOURCE_LABELS[key as ArtifactSource] ?? key
}

/** Kacheln „Etwas Neues erstellen“ – nur Funktionen, die es wirklich gibt. */
const CREATE_TILES: { id: 'doc' | 'html' | 'file' | 'link' | 'schedule'; label: string; mark: ReactNode; bg: string; fg: string }[] = [
  { id: 'doc', label: 'Doc aus Vorlage', mark: 'D', bg: ld('#DCE7FB', 'rgba(138,168,240,0.16)'), fg: ld('#2F55B5', '#9DB6F2') },
  { id: 'html', label: 'HTML importieren', mark: 'H', bg: ld('#E3DDF8', 'rgba(167,150,240,0.16)'), fg: ld('#5B46C2', '#B5A8F2') },
  { id: 'file', label: 'Datei importieren', mark: '↓', bg: ld('#E6E4DF', 'rgba(255,255,255,0.07)'), fg: ld('#33322F', '#DCDAD3') },
  { id: 'link', label: 'Link speichern', mark: <Link2 size={20} />, bg: ld('#D5EFD9', 'rgba(124,195,154,0.16)'), fg: ld('#2E7D45', '#8FD0AB') },
  { id: 'schedule', label: 'Geplante Aufgabe', mark: <CalendarClock size={20} />, bg: ld('#F8DCCB', 'rgba(232,165,138,0.16)'), fg: ld('#A8501E', '#E8A58A') }
]

export function LibraryView() {
  const s = useStore()
  const projects = s.projects.filter((p) => !p.archived)
  const arts = useApi('hub.artifacts.library', [], (e) => (e.type === 'message.created' && e.message.kind === 'artifact') || e.type === 'project.updated')
  const schedules = useApi('hub.schedules.list', [null], (e) => e.type === 'thread.updated')
  const threads = useThreads(projects.map((p) => p.id))
  const threadById = useMemo(() => new Map(threads.map((t) => [t.id, t])), [threads])
  const items = useMemo(() => arts.data ?? [], [arts.data])

  const [saved, setSaved] = usePref<LibraryFilters>(PREF.library, DEFAULT_LIBRARY_FILTERS)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<LibraryItem | null>(null)
  const [importMode, setImportMode] = useState<ImportMode | null>(null)
  const [renaming, setRenaming] = useState<LibraryItem | null>(null)
  const [deleting, setDeleting] = useState<LibraryItem | null>(null)
  const actionMenu = useMenuState()
  const [menuItem, setMenuItem] = useState<LibraryItem | null>(null)
  const templateMenu = useMenuState()
  const cardRefs = useRef<(HTMLDivElement | null)[]>([])
  const searchRef = useRef<HTMLInputElement>(null)

  const counts = {
    artifacts: items.filter((i) => !isImported(i)).length,
    imported: items.filter(isImported).length,
    chats: threads.length,
    schedules: (schedules.data ?? []).length
  }
  const tabs = visibleTabs(counts)
  const merged = { ...DEFAULT_LIBRARY_FILTERS, ...saved }
  // Quellen-Chips nur für den gewählten Reiter (unter „Artefakte“ keine Import-Quellen und umgekehrt)
  const sourceKeys = useMemo(
    () => sourceKeysOf(items.filter((i) => (merged.tab === 'artifacts' ? !isImported(i) : merged.tab === 'imported' ? isImported(i) : true))),
    [items, merged.tab]
  )
  const f = effectiveFilters(merged, { projectIds: projects.map((p) => p.id), sourceKeys, tabs })
  const set = (patch: Partial<LibraryFilters>) => setSaved((prev) => ({ ...DEFAULT_LIBRARY_FILTERS, ...prev, ...patch }))
  const hits = useContentHits(q, arts.data)
  const list = useMemo(() => filterItems(items, f, q, new Set(hits.keys())), [items, f.tab, f.source, f.projectId, f.kind, f.sort, q, hits]) // eslint-disable-line react-hooks/exhaustive-deps
  cardRefs.current.length = list.length
  const artifactTab = f.tab === 'recent' || f.tab === 'artifacts' || f.tab === 'imported'
  const filtered = f.source !== 'all' || f.projectId !== 'all' || f.kind !== 'all' || !!q.trim()
  const resetFilters = () => {
    set({ source: 'all', projectId: 'all', kind: 'all' })
    setQ('')
  }

  // Aus der Suche (⌘K): Artefakt direkt öffnen
  const { focus, clearFocus } = s
  useEffect(() => {
    if (focus?.kind !== 'artifact' || !arts.data) return
    const hit = arts.data.find((a) => a.id === focus.id)
    if (hit) setOpen(hit)
    clearFocus()
  }, [focus, arts.data, clearFocus])
  // ⌘F fokussiert die Suche
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const targetProject: Project | undefined = projects.find((p) => p.id === f.projectId) ?? projects.find((p) => p.id === s.projectId) ?? projects[0]
  const templateItems = (): MenuEntry[] =>
    targetProject
      ? [
          { kind: 'label', label: `Neues Doc in „${targetProject.name}“` },
          ...DOC_TEMPLATES.map<MenuEntry>((t) => ({
            label: t.title,
            description: t.description,
            icon: <FilePlus2 size={15} />,
            onSelect: async () => {
              const doc = await act('hub.docs.create', targetProject.id, t.title)
              if (!doc) return
              await act('hub.docs.save', doc.id, { content: t.content(targetProject.name) })
              toast.success(`Doc „${t.title}“ angelegt`)
              s.openDoc(targetProject.id, doc.id)
            }
          })),
          { kind: 'separator' },
          {
            label: 'Leeres Doc',
            icon: <FilePlus2 size={15} />,
            onSelect: async () => {
              const doc = await act('hub.docs.create', targetProject.id, 'Neues Doc')
              if (doc) s.openDoc(targetProject.id, doc.id)
            }
          }
        ]
      : [{ label: 'Erst ein Projekt anlegen', disabled: 'Docs und Importe landen in einem Projekt', icon: <FilePlus2 size={15} /> }]
  const noProject = projects.length === 0 ? 'Erst ein Projekt anlegen' : undefined
  const newItems = (): MenuEntry[] => [
    { label: 'Doc aus Vorlage', icon: <FilePlus2 size={15} />, submenu: templateItems(), disabled: noProject },
    { kind: 'separator' },
    { label: 'HTML-Datei importieren …', icon: <FileUp size={15} />, onSelect: () => setImportMode('html'), disabled: noProject },
    { label: 'Datei importieren …', icon: <FileUp size={15} />, onSelect: () => setImportMode('file'), disabled: noProject },
    { label: 'Link speichern …', icon: <Link2 size={15} />, onSelect: () => setImportMode('link'), disabled: noProject },
    { kind: 'separator' },
    { label: 'Geplante Aufgabe …', icon: <CalendarClock size={15} />, onSelect: () => s.go('schedule') }
  ]
  const createTile = (id: (typeof CREATE_TILES)[number]['id'], el: HTMLElement) => {
    if (id === 'schedule') return s.go('schedule')
    if (!targetProject) return toast.info('Lege zuerst ein Projekt an.')
    if (id === 'doc') return templateMenu.openAt(el)
    setImportMode(id)
  }

  // ---------- Aktionen ----------
  const copy = async (a: LibraryItem) => {
    const kind = await act('hub.artifacts.copy', a.id)
    if (kind) toast.success(kind === 'image' ? 'Bild kopiert' : kind === 'link' ? 'Link kopiert' : 'Inhalt kopiert')
  }
  const exportItem = async (a: LibraryItem) => {
    const path = await act('hub.artifacts.export', a.id)
    if (path) toast.success(`Exportiert nach ${path}`)
  }
  const actionItems = (a: LibraryItem): MenuEntry[] => {
    const thread = a.threadId ? threadById.get(a.threadId) : undefined
    return [
      { label: 'Öffnen', icon: <ExternalLink size={15} />, shortcut: '↵', onSelect: () => setOpen(a) },
      {
        label: 'Im Projekt zeigen',
        icon: <FolderOpen size={15} />,
        onSelect: () => {
          s.openProject(a.projectId)
          s.setRightTab('context')
        },
        disabled: projects.some((p) => p.id === a.projectId) ? undefined : 'Projekt ist archiviert'
      },
      ...(a.threadId
        ? [{ label: 'Thread öffnen', icon: <MessageSquare size={15} />, onSelect: () => thread && s.openThread(thread.projectId, thread.id, thread.title), disabled: thread ? undefined : 'Thread gibt es nicht mehr' } as MenuEntry]
        : []),
      { kind: 'separator' },
      { label: a.kind === 'link' ? 'Link kopieren' : 'Kopieren', icon: <Copy size={15} />, onSelect: () => void copy(a), disabled: a.missing ? 'Dateien fehlen' : undefined },
      { label: 'Exportieren …', icon: <Download size={15} />, onSelect: () => void exportItem(a), disabled: a.missing ? 'Dateien fehlen' : undefined },
      { label: 'Umbenennen …', icon: <Pencil size={15} />, onSelect: () => setRenaming(a) },
      { kind: 'separator' },
      { label: 'Löschen …', icon: <Trash2 size={15} />, danger: true, shortcut: '⌫', onSelect: () => setDeleting(a) }
    ]
  }
  const openMenu = (a: LibraryItem, anchor: HTMLElement | { x: number; y: number }) => {
    setMenuItem(a)
    if (anchor instanceof HTMLElement) actionMenu.openAt(anchor)
    else actionMenu.openAtPoint(anchor.x, anchor.y)
  }

  // ---------- Tastatur ----------
  const columns = (): number => {
    if (f.layout === 'list') return 1
    const els = cardRefs.current.filter(Boolean) as HTMLDivElement[]
    if (!els.length) return 1
    const top = els[0].getBoundingClientRect().top
    return Math.max(1, els.filter((e) => Math.abs(e.getBoundingClientRect().top - top) < 4).length)
  }
  const onKeyNav = (e: KeyboardEvent<HTMLDivElement>, index: number) => {
    const a = list[index]
    if (!a) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      return setOpen(a)
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault()
      return setDeleting(a)
    }
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault()
      return openMenu(a, e.currentTarget)
    }
    const next = gridMove(index, e.key, list.length, columns())
    if (next !== index && next >= 0) {
      e.preventDefault()
      cardRefs.current[next]?.focus()
      cardRefs.current[next]?.scrollIntoView({ block: 'nearest' })
    } else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) e.preventDefault()
  }

  const chats = useMemo(
    () => sortItems(threads.filter((t) => (f.projectId === 'all' || t.projectId === f.projectId) && titleMatches(t.title, q)).map((t) => ({ ...t, createdAt: t.updatedAt })), f.sort),
    [threads, f.projectId, f.sort, q]
  )
  const tasks = useMemo(
    () => sortItems((schedules.data ?? []).filter((t) => (f.projectId === 'all' || t.projectId === f.projectId) && titleMatches(t.title, q)).map((t) => ({ ...t, createdAt: t.updatedAt })), f.sort),
    [schedules.data, f.projectId, f.sort, q]
  )
  const projectName = (id: string) => s.projects.find((p) => p.id === id)?.name ?? ''

  const pill = (active: boolean) =>
    cx('inline-flex h-[30px] items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors', active ? 'border-ink bg-ink text-surface' : 'border-line2 bg-surface text-ink2 hover:bg-hover')

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="drag flex h-12 flex-none items-center px-4">
        <HeaderLead />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[880px] flex-col gap-[22px] px-8 pt-2 pb-10">
          <div className="flex items-center gap-3">
            <h1 className="m-0 font-serif text-[30px] font-normal text-ink">Deine Bibliothek</h1>
            <label className="ml-auto flex h-[34px] w-[240px] items-center gap-2 rounded-[9px] bg-raised2 px-2.5 text-[13px] text-faint focus-within:shadow-[0_0_0_3px_rgba(201,106,74,0.14)]">
              <Search size={14} />
              <input
                ref={searchRef}
                aria-label="Suchen"
                placeholder="Titel und Inhalt suchen"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && q) {
                    e.stopPropagation()
                    setQ('')
                  }
                  if (e.key === 'ArrowDown' && list.length) {
                    e.preventDefault()
                    cardRefs.current[0]?.focus()
                  }
                }}
                className="min-w-0 flex-1 border-0 bg-transparent text-ink outline-none placeholder:text-faint"
              />
              {q && (
                <button aria-label="Suche leeren" onClick={() => setQ('')} className="text-faint hover:text-ink">
                  <X size={13} />
                </button>
              )}
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-[18px] border-b border-line-soft">
            <div role="tablist" aria-label="Bereich" className="flex flex-wrap gap-[18px]">
              {tabs.map((t) => (
                <button
                  key={t}
                  role="tab"
                  aria-selected={f.tab === t}
                  onClick={() => set({ tab: t })}
                  className={cx('-mb-px border-b-2 pb-2.5 text-[14px] transition-colors', f.tab === t ? 'border-ink font-medium text-ink' : 'border-transparent text-muted hover:text-ink')}
                >
                  {TAB_LABELS[t]}
                </button>
              ))}
            </div>
            <span className="ml-auto flex items-center gap-2 pb-2">
              {artifactTab && (
                <Select
                  label="Typ"
                  size="sm"
                  className="w-[120px] flex-none text-[13px]"
                  width={160}
                  value={f.kind}
                  onChange={(v) => set({ kind: v as LibraryFilters['kind'] })}
                  options={[{ value: 'all', label: 'Typ: alle' }, ...Object.entries(KIND_TINT).map(([k, v]) => ({ value: k, label: v.label }))]}
                />
              )}
              <MenuButton label="Neu erstellen oder importieren" title="Neu" items={newItems} placement="bottom-end" width={250} className="inline-flex h-8 items-center gap-1 rounded-lg bg-ink px-3 text-[13px] font-medium text-surface hover:opacity-90">
                <Plus size={14} /> Neu <ChevronDown size={13} />
              </MenuButton>
            </span>
          </div>

          {artifactTab && (
            <div className="flex flex-wrap items-center gap-1.5">
              <div role="group" aria-label="Quelle" className="flex flex-wrap gap-1.5">
                {['all', ...sourceKeys].map((k) => (
                  <button key={k} aria-pressed={f.source === k} onClick={() => set({ source: k })} className={pill(f.source === k)}>
                    {k.startsWith('h:') && <HarnessLogo harness={k.slice(2)} size={14} />}
                    {k === 'all' ? 'Alle' : sourceLabel(k)}
                  </button>
                ))}
              </div>
              <span className="ml-auto flex items-center gap-1.5">
                <ProjectFilter projects={projects} value={f.projectId} onChange={(v) => set({ projectId: v })} />
                <Select
                  label="Sortierung"
                  size="sm"
                  className="w-[120px] flex-none rounded-full text-xs"
                  value={f.sort}
                  onChange={(v) => set({ sort: v })}
                  options={[
                    { value: 'newest' as LibraryFilters['sort'], label: 'Neueste' },
                    { value: 'title' as LibraryFilters['sort'], label: 'Titel A–Z' }
                  ]}
                />
                <LayoutToggle value={f.layout} onChange={(v) => set({ layout: v })} />
              </span>
            </div>
          )}
          {!artifactTab && (
            <div className="flex items-center gap-1.5">
              <ProjectFilter projects={projects} value={f.projectId} onChange={(v) => set({ projectId: v })} />
              <Select
                label="Sortierung"
                size="sm"
                className="w-[120px] flex-none rounded-full text-xs"
                value={f.sort}
                onChange={(v) => set({ sort: v })}
                options={[
                  { value: 'newest' as LibraryFilters['sort'], label: 'Neueste' },
                  { value: 'title' as LibraryFilters['sort'], label: 'Titel A–Z' }
                ]}
              />
            </div>
          )}

          {artifactTab && !q.trim() && f.tab !== 'artifacts' && (
            <div className="flex flex-col gap-2.5">
              <div className="text-[13px] text-muted">Etwas Neues erstellen</div>
              <div className="grid grid-cols-5 gap-2.5">
                {CREATE_TILES.map((t) => (
                  <button key={t.id} onClick={(e) => createTile(t.id, e.currentTarget)} className="group flex flex-col gap-1.5 text-left outline-none">
                    <span
                      className="flex h-16 items-center justify-center rounded-[10px] font-serif text-[22px] transition-shadow group-hover:shadow-[0_4px_12px_rgba(0,0,0,0.08)] group-focus-visible:shadow-[0_0_0_2px_var(--c-accent)]"
                      style={{ background: t.bg, color: t.fg }}
                    >
                      {t.mark}
                    </span>
                    <span className="text-[13px] text-ink">{t.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {arts.loading && !arts.data && (
            <div className="flex justify-center py-10">
              <Spinner />
            </div>
          )}
          {arts.error && !arts.data && <Empty title="Bibliothek nicht verfügbar">{arts.error}</Empty>}

          {artifactTab && arts.data && list.length === 0 && (
            <Empty title={items.length === 0 ? 'Noch keine Artefakte' : filtered ? 'Nichts passt zu Suche und Filter' : 'Hier ist noch nichts'} icon={<LayoutGrid size={20} />}>
              {items.length === 0 ? (
                'Bitte in einem Thread um eine HTML-Seite, ein Dokument oder einen Entwurf – oder importiere eine Datei oder einen Link. Alle Ergebnisse aus allen Projekten landen hier.'
              ) : filtered ? (
                <Button size="sm" variant="ghost" onClick={resetFilters} className="mt-1">
                  Filter zurücksetzen
                </Button>
              ) : null}
            </Empty>
          )}

          {artifactTab && list.length > 0 && (
            <div
              role="list"
              aria-label="Artefakte"
              className={f.layout === 'grid' ? 'grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-[18px]' : 'flex flex-col'}
            >
              {list.map((a, i) => {
                const Comp = f.layout === 'grid' ? LibraryCard : LibraryRow
                const snippet = q.trim() && !titleMatches(a.title, q) ? hits.get(a.id) : undefined
                return (
                  <div role="listitem" key={a.id} className="min-w-0">
                    <Comp
                      ref={(el) => {
                        cardRefs.current[i] = el
                      }}
                      item={a}
                      q={q}
                      snippet={snippet}
                      index={i}
                      onOpen={() => setOpen(a)}
                      onMenu={(anchor) => openMenu(a, anchor)}
                      onKeyNav={onKeyNav}
                    />
                  </div>
                )
              })}
            </div>
          )}

          {f.tab === 'chats' &&
            (chats.length === 0 ? (
              <Empty title="Keine Chats gefunden">{filtered ? 'Suche oder Projektfilter ändern.' : null}</Empty>
            ) : (
              <div role="list" aria-label="Chats" className="flex flex-col">
                {chats.map((t) => (
                  <button
                    role="listitem"
                    key={t.id}
                    onClick={() => s.openThread(t.projectId, t.id, t.title)}
                    className="flex items-center gap-3 rounded-lg border-b border-line-soft px-2 py-2.5 text-left outline-none hover:bg-hover focus-visible:shadow-[0_0_0_2px_var(--c-accent)]"
                  >
                    <HarnessLogo harness={t.harness} size={22} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[14px] font-medium text-ink">
                        <Highlight text={t.title} q={q} />
                      </span>
                      <span className="truncate text-xs text-muted">
                        {harnessName(t.harness)} · {projectName(t.projectId)}
                      </span>
                    </span>
                    <span className="flex-none text-xs text-muted">{THREAD_STATUS_LABELS[t.status]}</span>
                    <span className="w-[90px] flex-none text-right text-xs text-muted">{agoShort(t.updatedAt)}</span>
                  </button>
                ))}
              </div>
            ))}

          {f.tab === 'schedules' &&
            (tasks.length === 0 ? (
              <Empty title="Keine geplanten Aufgaben gefunden">{filtered ? 'Suche oder Projektfilter ändern.' : null}</Empty>
            ) : (
              <div role="list" aria-label="Geplante Aufgaben" className="flex flex-col">
                {tasks.map((t) => (
                  <button
                    role="listitem"
                    key={t.id}
                    onClick={() => s.go('schedule')}
                    className="flex items-center gap-3 rounded-lg border-b border-line-soft px-2 py-2.5 text-left outline-none hover:bg-hover focus-visible:shadow-[0_0_0_2px_var(--c-accent)]"
                  >
                    <CalendarClock size={18} className="flex-none text-text2" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[14px] font-medium text-ink">
                        <Highlight text={t.title} q={q} />
                      </span>
                      <span className="truncate text-xs text-muted">
                        {rhythm(t)} · {projectName(t.projectId)}
                        {t.enabled ? '' : ' · pausiert'}
                      </span>
                    </span>
                    <span className="flex-none text-xs text-muted">{t.nextRunAt ? `nächster Lauf ${new Date(t.nextRunAt).toLocaleString('de-DE', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : '—'}</span>
                  </button>
                ))}
              </div>
            ))}
        </div>
      </div>

      {actionMenu.anchor && menuItem && <Menu items={withClose(actionItems(menuItem), actionMenu.close)} anchor={actionMenu.anchor} onClose={actionMenu.close} width={220} label={`Aktionen für ${menuItem.title}`} />}
      {templateMenu.anchor && <Menu items={withClose(templateItems(), templateMenu.close)} anchor={templateMenu.anchor} onClose={templateMenu.close} width={260} label="Doc aus Vorlage" />}

      {open && (
        <ArtifactDetail
          key={open.id}
          artifact={open}
          threadTitle={open.threadTitle ?? undefined}
          onClose={() => setOpen(null)}
          onChanged={arts.reload}
        />
      )}
      {importMode && (
        <ImportDialog
          projects={projects}
          initialMode={importMode}
          defaultProjectId={targetProject?.id}
          onClose={() => setImportMode(null)}
          onImported={(a) => {
            setImportMode(null)
            arts.reload()
            setOpen({ ...a, projectName: projectName(a.projectId), threadTitle: null, threadHarness: null, fileName: null, excerpt: null, missing: false })
          }}
        />
      )}
      {renaming && (
        <RenameDialog
          item={renaming}
          onClose={() => setRenaming(null)}
          onDone={() => {
            setRenaming(null)
            arts.reload()
          }}
        />
      )}
      {deleting && (
        <DeleteDialog
          item={deleting}
          onClose={() => setDeleting(null)}
          onDone={() => {
            setDeleting(null)
            arts.reload()
          }}
        />
      )}
    </main>
  )
}

function ProjectFilter({ projects, value, onChange }: { projects: Project[]; value: string; onChange: (v: string) => void }) {
  return (
    <Select
      label="Projekt"
      size="sm"
      className="flex-none rounded-full text-xs"
      width={200}
      value={value}
      onChange={onChange}
      options={[{ value: 'all', label: 'Alle Projekte' }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
    />
  )
}

function LayoutToggle({ value, onChange }: { value: LibraryFilters['layout']; onChange: (v: LibraryFilters['layout']) => void }) {
  const btn = (v: LibraryFilters['layout'], label: string, icon: ReactNode) => (
    <button
      aria-label={label}
      title={label}
      aria-pressed={value === v}
      onClick={() => onChange(v)}
      className={cx('flex h-[26px] w-[30px] items-center justify-center rounded-full transition-colors', value === v ? 'bg-surface text-ink shadow-[0_1px_2px_rgba(0,0,0,0.12)]' : 'text-muted hover:text-ink')}
    >
      {icon}
    </button>
  )
  return (
    <span role="group" aria-label="Ansicht" className="flex h-[30px] items-center gap-0.5 rounded-full bg-raised2 p-0.5">
      {btn('grid', 'Raster', <LayoutGrid size={14} />)}
      {btn('list', 'Liste', <List size={14} />)}
    </span>
  )
}

function RenameDialog({ item, onClose, onDone }: { item: LibraryItem; onClose: () => void; onDone: () => void }) {
  const [title, setTitle] = useState(item.title)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (!title.trim() || busy) return
    setBusy(true)
    const r = await act('hub.artifacts.rename', item.id, title)
    setBusy(false)
    if (r) onDone()
  }
  return (
    <Modal
      title="Artefakt umbenennen"
      onClose={onClose}
      width={440}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={!title.trim() || busy} onClick={() => void submit()}>
            Umbenennen
          </Button>
        </>
      }
    >
      <Field label="Titel">
        <input
          className={inputCls}
          value={title}
          maxLength={200}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
          onFocus={(e) => e.currentTarget.select()}
        />
      </Field>
    </Modal>
  )
}

function DeleteDialog({ item, onClose, onDone }: { item: LibraryItem; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    const r = await act('hub.artifacts.delete', item.id)
    setBusy(false)
    if (!r) return
    if (r.keptPaths.length) toast.info(`Gelöscht. ${r.keptPaths.length} Datei(en) außerhalb des Artefakt-Ordners wurden nicht angefasst: ${r.keptPaths.join(', ')}`)
    else toast.success(`„${item.title}“ gelöscht`)
    onDone()
  }
  return (
    <Modal
      title={`„${item.title}“ löschen?`}
      onClose={onClose}
      width={460}
      footer={
        <>
          <Button variant="ghost" data-autofocus onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="danger" disabled={busy} onClick={() => void submit()}>
            <Trash2 size={13} /> Löschen
          </Button>
        </>
      }
    >
      <p className="m-0 text-[13px] leading-normal text-text2">
        Entfernt den Eintrag aus der Bibliothek samt Versionen und Kommentaren
        {item.kind === 'link' ? '.' : ' und die Kopie im Leitstand-Datenordner.'} Dateien in deinem Projektordner bleiben unberührt. Das lässt sich nicht rückgängig machen.
      </p>
    </Modal>
  )
}
