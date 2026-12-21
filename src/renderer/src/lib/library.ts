// Bibliothek: Typen, Filter, Sortierung, Ordner, Angepinntes, Quellen-Schlüssel und Hervorhebung – ohne DOM, damit testbar.
import type { ArtifactSource, HubDoc, LibraryItem } from '@shared/api/hub'
import { translatedLabels } from './format'
import { getLocale, t } from '@shared/i18n'

export type LibraryTab = 'recent' | 'artifacts' | 'chats' | 'schedules'
export type LibrarySort = 'opened' | 'edited' | 'title'
export type LibraryLayout = 'grid' | 'list'
/** Inhaltliche Art wie bei claude.ai (Dokumente, Folien, Tabelle, …), abgebildet auf unsere Artefakt-Arten. */
export type LibraryType = 'document' | 'slides' | 'table' | 'design' | 'data' | 'image' | 'link' | 'other'
export type OpenedWithin = 'any' | 'today' | '7d' | '30d'
export type LibraryStatus = 'all' | 'active' | 'archived'

/** Gemerkte Filter (Pref „library“). Suche wird bewusst nicht gemerkt. */
export interface LibraryFilters {
  tab: LibraryTab
  /** Leer = alle Arten. */
  types: LibraryType[]
  /** 'all' | 'imported' | 'h:<harness>' | 'thread' | 'coordinator' | 'docs' | Import-Quelle */
  source: string
  projectId: string
  sort: LibrarySort
  layout: LibraryLayout
  opened: OpenedWithin
  status: LibraryStatus
  pinnedOnly: boolean
}

export const DEFAULT_LIBRARY_FILTERS: LibraryFilters = {
  tab: 'recent',
  types: [],
  source: 'all',
  projectId: 'all',
  // „Neueste“ = letzte Bearbeitung; „Zuletzt geöffnet“ nur, wenn man es wählt (Öffnen sortiert sonst nicht um)
  sort: 'edited',
  layout: 'grid',
  opened: 'any',
  status: 'all',
  pinnedOnly: false
}

export const LIBRARY_TABS: LibraryTab[] = ['recent', 'artifacts', 'chats', 'schedules']
export const TAB_LABELS: Record<LibraryTab, string> = translatedLabels({
  recent: 'Recent',
  artifacts: 'Artifacts',
  chats: 'Chats',
  schedules: 'Scheduled tasks'
})
export const LIBRARY_TYPES: LibraryType[] = ['document', 'slides', 'table', 'design', 'data', 'image', 'link', 'other']
export const TYPE_LABELS: Record<LibraryType, string> = translatedLabels({
  document: 'Documents',
  slides: 'Slides',
  table: 'Table',
  design: 'Design',
  data: 'Data',
  image: 'Images',
  link: 'Links',
  other: 'Other'
})
export const SORT_LABELS: Record<LibrarySort, string> = translatedLabels({ opened: 'Last opened', edited: 'Last edited', title: 'Title A–Z' })
export const OPENED_LABELS: Record<OpenedWithin, string> = translatedLabels({ any: 'Any time', today: 'Today', '7d': 'Last 7 days', '30d': 'Last 30 days' })
export const STATUS_LABELS: Record<LibraryStatus, string> = translatedLabels({ all: 'All', active: 'Active', archived: 'Archived' })

/** Eintrag der Bibliothek: Artefakt oder Doc. Docs tragen die id „doc:<docId>“ und docId. */
export type LibraryEntry = LibraryItem & { docId?: string; updatedAt?: string }

/** Doc als Bibliothekseintrag (Art „Dokument“), damit jedes Doc in der Bibliothek auftaucht und dort öffnet. */
export function docEntry(d: HubDoc, projectName: string): LibraryEntry {
  const text = d.content.replace(/\s+\n/g, '\n').trim()
  return {
    id: `doc:${d.id}`,
    docId: d.id,
    projectId: d.projectId,
    threadId: null,
    title: d.title,
    kind: 'markdown',
    path: '',
    version: d.version,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    source: 'coordinator',
    originUrl: null,
    commentCount: d.openComments,
    projectName,
    threadTitle: null,
    threadHarness: null,
    fileName: null,
    excerpt: text ? text.slice(0, 600) : null,
    missing: false
  }
}

const CREATED_IN_APP: ArtifactSource[] = ['thread', 'coordinator']
export const isImported = (i: Pick<LibraryEntry, 'source' | 'docId'>): boolean => !i.docId && !CREATED_IN_APP.includes(i.source)

const ext = (name: string | null | undefined): string => (name && name.includes('.') ? name.split('.').pop()!.toLowerCase() : '')
const DOC_EXT = ['pdf', 'doc', 'docx', 'odt', 'rtf', 'txt', 'md', 'markdown', 'pages']
const SLIDE_EXT = ['ppt', 'pptx', 'key', 'odp']
const TABLE_EXT = ['xls', 'xlsx', 'csv', 'tsv', 'ods', 'numbers']
const DATA_EXT = ['json', 'ndjson', 'xml', 'yaml', 'yml', 'sql', 'parquet', 'sqlite', 'db']
const DESIGN_EXT = ['svg', 'fig', 'sketch', 'psd', 'ai', 'html', 'htm']

/** Inhaltliche Art eines Eintrags. */
export function typeOf(i: Pick<LibraryEntry, 'kind' | 'fileName' | 'path' | 'docId'>): LibraryType {
  if (i.docId || i.kind === 'markdown') return 'document'
  if (i.kind === 'html') return 'design'
  if (i.kind === 'image') return 'image'
  if (i.kind === 'link') return 'link'
  const e = ext(i.fileName) || ext(i.path)
  if (DOC_EXT.includes(e)) return 'document'
  if (SLIDE_EXT.includes(e)) return 'slides'
  if (TABLE_EXT.includes(e)) return 'table'
  if (DATA_EXT.includes(e)) return 'data'
  if (DESIGN_EXT.includes(e)) return 'design'
  return 'other'
}

/** Quelle für den Filter: Threads nach Harness getrennt, Docs eigen, sonst die gespeicherte Quelle. */
export function sourceKey(i: Pick<LibraryEntry, 'source' | 'threadHarness' | 'docId'>): string {
  if (i.docId) return 'docs'
  if (i.source === 'thread') return i.threadHarness ? `h:${i.threadHarness}` : 'thread'
  return i.source
}

/** Reihenfolge im Filter: Harnesses, Thread ohne Harness, Koordinator, Docs, Importe. */
export function sourceKeysOf(items: Pick<LibraryEntry, 'source' | 'threadHarness' | 'docId'>[]): string[] {
  const keys = [...new Set(items.map(sourceKey))]
  const rank = (k: string) => (k.startsWith('h:') ? 0 : k === 'thread' ? 1 : k === 'coordinator' ? 2 : k === 'docs' ? 3 : 4)
  return keys.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

const norm = (s: string) => s.toLocaleLowerCase('de')

export function titleMatches(title: string, q: string): boolean {
  const n = norm(q.trim())
  return !n || norm(title).includes(n)
}

// ---------- Ordner, Angepinntes, Geöffnet (renderer-Prefs, kein Backend) ----------

export interface LibraryFolder {
  id: string
  name: string
  /** Schlüssel der Einträge (Artefakt-ID bzw. „doc:<id>“). */
  itemIds: string[]
  createdAt: string
}

/** Verweis auf einen Eintrag für Seitenleiste (angepinnt, zuletzt geöffnet). */
export interface LibraryRef {
  key: string
  title: string
  projectId: string
  type: LibraryType
  /** Angepinnt bzw. geöffnet am. */
  at: string
  /** Nur „zuletzt geöffnet“: erstes Öffnen. Die Seitenleiste sortiert danach, damit erneutes Öffnen nichts verschiebt. */
  firstAt?: string
}

export function folderIndex(folders: LibraryFolder[]): Map<string, string> {
  const m = new Map<string, string>()
  for (const f of folders) for (const id of f.itemIds) m.set(id, f.id)
  return m
}

/** Legt einen Eintrag in einen Ordner (null = aus allen Ordnern nehmen). Ein Eintrag liegt in höchstens einem Ordner. */
export function moveToFolder(folders: LibraryFolder[], key: string, folderId: string | null): LibraryFolder[] {
  return folders.map((f) => {
    const rest = f.itemIds.filter((x) => x !== key)
    return { ...f, itemIds: f.id === folderId ? [...rest, key] : rest }
  })
}

export function addFolder(folders: LibraryFolder[], name: string, id: string, now: string): LibraryFolder[] {
  const n = name.trim() || t('New folder')
  return [...folders, { id, name: n, itemIds: [], createdAt: now }]
}

export function renameFolder(folders: LibraryFolder[], id: string, name: string): LibraryFolder[] {
  const n = name.trim()
  return n ? folders.map((f) => (f.id === id ? { ...f, name: n } : f)) : folders
}

/** Entfernt Einträge aus Ordnern, Angepinntem und „Geöffnet“ (nach dem Löschen). */
export function forgetKey<T extends { key: string }>(refs: T[], key: string): T[] {
  return refs.filter((r) => r.key !== key)
}

export function togglePinned(pins: LibraryRef[], ref: Omit<LibraryRef, 'at'>, now: string): LibraryRef[] {
  return pins.some((p) => p.key === ref.key) ? pins.filter((p) => p.key !== ref.key) : [...pins, { ...ref, at: now }]
}

/** Merkt „zuletzt geöffnet“ (neueste zuerst, höchstens max Einträge). */
export function recordOpened(list: LibraryRef[], ref: Omit<LibraryRef, 'at'>, now: string, max = 60): LibraryRef[] {
  const prev = list.find((r) => r.key === ref.key)
  return [{ ...ref, at: now, firstAt: prev?.firstAt ?? prev?.at ?? now }, ...list.filter((r) => r.key !== ref.key)].slice(0, max)
}

/** Hält Titel in Verweisen aktuell (nach Umbenennen) – gibt dieselbe Liste zurück, wenn sich nichts ändert. */
export function syncRefTitles(refs: LibraryRef[], titles: Map<string, string>): LibraryRef[] {
  let changed = false
  const next = refs.map((r) => {
    const t = titles.get(r.key)
    if (t === undefined || t === r.title) return r
    changed = true
    return { ...r, title: t }
  })
  return changed ? next : refs
}

/** „Letzte Elemente“ der Seitenleiste: Projekte und geöffnete Artefakte gemischt nach Zeit. */
export function mixRecents<P extends { id: string; at: string }, A extends { key: string; at: string }>(
  projects: P[],
  artifacts: A[],
  limit: number
): ({ kind: 'project'; item: P } | { kind: 'artifact'; item: A })[] {
  const all = [...projects.map((p) => ({ kind: 'project' as const, item: p, at: p.at })), ...artifacts.map((a) => ({ kind: 'artifact' as const, item: a, at: a.at }))]
  all.sort((a, b) => b.at.localeCompare(a.at))
  return all.slice(0, limit).map(({ kind, item }) => ({ kind, item }) as { kind: 'project'; item: P } | { kind: 'artifact'; item: A })
}

// ---------- Filter und Sortierung ----------

export interface FilterContext {
  /** IDs mit Treffer im Textinhalt (aus hub.artifacts.searchText). */
  contentHits: ReadonlySet<string>
  /** Schlüssel → zuletzt geöffnet (ISO). */
  opened: ReadonlyMap<string, string>
  pinned: ReadonlySet<string>
  archivedProjects: ReadonlySet<string>
  /** Schlüssel → Ordner-ID. */
  folderOf: ReadonlyMap<string, string>
  /** Geöffneter Ordner (null = oberste Ebene). */
  folderId: string | null
  now: number
}

export const emptyContext = (over: Partial<FilterContext> = {}): FilterContext => ({
  contentHits: new Set(),
  opened: new Map(),
  pinned: new Set(),
  archivedProjects: new Set(),
  folderOf: new Map(),
  folderId: null,
  now: Date.now(),
  ...over
})

export const editedAt = (i: Pick<LibraryEntry, 'createdAt' | 'updatedAt'>): string => i.updatedAt ?? i.createdAt

function openedSince(within: OpenedWithin, now: number): number {
  if (within === 'today') {
    const d = new Date(now)
    d.setHours(0, 0, 0, 0)
    return d.getTime()
  }
  return now - (within === '7d' ? 7 : 30) * 86_400_000
}

/**
 * Filtert und sortiert Einträge für die Artefakt-Reiter.
 * „Neueste“: alles (auch Einträge in Ordnern). „Artefakte“: oberste Ebene ohne Ordner-Inhalt bzw. Inhalt des offenen Ordners.
 * Mit Suche wird immer über alles gesucht.
 */
export function filterItems(items: LibraryEntry[], f: LibraryFilters, q: string, ctx: FilterContext): LibraryEntry[] {
  const query = q.trim()
  const since = f.opened === 'any' ? 0 : openedSince(f.opened, ctx.now)
  const out = items.filter((i) => {
    if (f.tab === 'artifacts' && !query) {
      const folder = ctx.folderOf.get(i.id) ?? null
      if (folder !== ctx.folderId) return false
    }
    if (f.source === 'imported' ? !isImported(i) : f.source !== 'all' && sourceKey(i) !== f.source) return false
    if (f.projectId !== 'all' && i.projectId !== f.projectId) return false
    if (f.types.length && !f.types.includes(typeOf(i))) return false
    if (f.status === 'active' && ctx.archivedProjects.has(i.projectId)) return false
    if (f.status === 'archived' && !ctx.archivedProjects.has(i.projectId)) return false
    if (f.pinnedOnly && !ctx.pinned.has(i.id)) return false
    if (since) {
      const o = ctx.opened.get(i.id)
      if (!o || new Date(o).getTime() < since) return false
    }
    return !query || titleMatches(i.title, query) || ctx.contentHits.has(i.id)
  })
  return sortEntries(out, f.sort, ctx.opened)
}

export function sortEntries<T extends { id: string; title: string; createdAt: string; updatedAt?: string }>(items: T[], sort: LibrarySort, opened: ReadonlyMap<string, string> = new Map()): T[] {
  const copy = [...items]
  const edited = (x: T) => x.updatedAt ?? x.createdAt
  if (sort === 'title') copy.sort((a, b) => a.title.localeCompare(b.title, getLocale(), { sensitivity: 'base' }) || edited(b).localeCompare(edited(a)))
  else if (sort === 'edited') copy.sort((a, b) => edited(b).localeCompare(edited(a)))
  else {
    const t = (x: T) => {
      const o = opened.get(x.id)
      const e = edited(x)
      return o && o > e ? o : e
    }
    copy.sort((a, b) => t(b).localeCompare(t(a)))
  }
  return copy
}

/** Sortiert Chats/Aufgaben (ohne „geöffnet“): opened wirkt wie „bearbeitet“. */
export const sortItems = <T extends { id: string; title: string; createdAt: string; updatedAt?: string }>(items: T[], sort: LibrarySort): T[] => sortEntries(items, sort)

/** Graue Zeile unter dem Titel: „Geöffnet: vor 18 Min.“ bzw. „Bearbeitet: …“. ago formatiert relativ. */
export function timeLabel(i: Pick<LibraryEntry, 'createdAt' | 'updatedAt'>, openedIso: string | undefined, sort: LibrarySort, ago: (iso: string) => string): string {
  const edited = editedAt(i)
  if (sort !== 'edited' && openedIso) return t('Opened: {time}', { time: ago(openedIso) })
  return t('Edited: {time}', { time: ago(edited) })
}

/** Liest gemerkte Filter, auch alte Stände (Reiter „Importiert“, Einzel-Typ, Sortierung „newest“). */
export function normalizeFilters(raw: unknown): LibraryFilters {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const f: LibraryFilters = { ...DEFAULT_LIBRARY_FILTERS }
  if (typeof r.tab === 'string') {
    if (r.tab === 'imported') {
      f.tab = 'artifacts'
      f.source = 'imported'
    } else if ((LIBRARY_TABS as string[]).includes(r.tab)) f.tab = r.tab as LibraryTab
  }
  if (typeof r.source === 'string' && f.source === 'all') f.source = r.source
  if (typeof r.projectId === 'string') f.projectId = r.projectId
  if (Array.isArray(r.types)) f.types = r.types.filter((t): t is LibraryType => (LIBRARY_TYPES as unknown[]).includes(t))
  else if (typeof r.kind === 'string' && r.kind !== 'all') {
    const legacy: Record<string, LibraryType> = { markdown: 'document', html: 'design', image: 'image', link: 'link' }
    if (legacy[r.kind]) f.types = [legacy[r.kind]]
  }
  if (r.sort === 'opened' || r.sort === 'edited' || r.sort === 'title') f.sort = r.sort
  if (r.layout === 'grid' || r.layout === 'list') f.layout = r.layout
  if (r.opened === 'today' || r.opened === '7d' || r.opened === '30d') f.opened = r.opened
  if (r.status === 'active' || r.status === 'archived') f.status = r.status
  if (r.pinnedOnly === true) f.pinnedOnly = true
  return f
}

/** Setzt gemerkte Werte zurück, die es nicht mehr gibt (Projekt, Quelle). */
export function effectiveFilters(f: LibraryFilters, ctx: { projectIds: string[]; sourceKeys: string[] }): LibraryFilters {
  return {
    ...f,
    tab: LIBRARY_TABS.includes(f.tab) ? f.tab : 'recent',
    projectId: f.projectId === 'all' || ctx.projectIds.includes(f.projectId) ? f.projectId : 'all',
    source: f.source === 'all' || f.source === 'imported' || ctx.sourceKeys.includes(f.source) ? f.source : 'all'
  }
}

/** Anzahl gesetzter Filter neben Suche (für Hinweis/„Zurücksetzen“). */
export function activeFilterCount(f: LibraryFilters): number {
  return (f.types.length ? 1 : 0) + (f.source !== 'all' ? 1 : 0) + (f.projectId !== 'all' ? 1 : 0) + (f.opened !== 'any' ? 1 : 0) + (f.status !== 'all' ? 1 : 0) + (f.pinnedOnly ? 1 : 0)
}

/** Zerlegt Text in Stücke mit/ohne Treffer (Groß-/Kleinschreibung egal). */
export function highlightParts(text: string, q: string): { text: string; hit: boolean }[] {
  const n = norm(q.trim())
  if (!n) return [{ text, hit: false }]
  const lower = norm(text)
  const parts: { text: string; hit: boolean }[] = []
  let pos = 0
  for (let i = lower.indexOf(n); i >= 0; i = lower.indexOf(n, i + n.length)) {
    if (i > pos) parts.push({ text: text.slice(pos, i), hit: false })
    parts.push({ text: text.slice(i, i + n.length), hit: true })
    pos = i + n.length
  }
  if (pos < text.length) parts.push({ text: text.slice(pos), hit: false })
  return parts.length ? parts : [{ text, hit: false }]
}

/** Nächster Index für Pfeiltasten im Raster (cols = Spalten der aktuellen Breite). */
export function gridMove(index: number, key: string, count: number, cols: number): number {
  if (count === 0) return -1
  const c = Math.max(1, cols)
  let next = index
  if (key === 'ArrowRight') next = index + 1
  else if (key === 'ArrowLeft') next = index - 1
  else if (key === 'ArrowDown') next = index + c
  else if (key === 'ArrowUp') next = index - c
  else if (key === 'Home') next = 0
  else if (key === 'End') next = count - 1
  if (next < 0 || next >= count) return index
  return next
}
