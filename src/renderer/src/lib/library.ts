// Library: types, filters, sorting, folders, pinned items, source keys and highlighting – without DOM so it is testable.
import type { ArtifactSource, HubDoc, LibraryItem } from '@shared/api/hub'
import { translatedLabels } from './format'
import { getLocale, t } from '@shared/i18n'

export type LibraryTab = 'recent' | 'artifacts' | 'chats' | 'schedules'
export type LibrarySort = 'opened' | 'edited' | 'title'
export type LibraryLayout = 'grid' | 'list'
/** Content kind as on claude.ai (documents, slides, spreadsheet, …), mapped to our artifact kinds. */
export type LibraryType = 'document' | 'slides' | 'table' | 'design' | 'model' | 'data' | 'image' | 'link' | 'other'
export type OpenedWithin = 'any' | 'today' | '7d' | '30d'
export type LibraryStatus = 'all' | 'active' | 'archived'

/** Remembered filters (pref "library"). Search is deliberately not remembered. */
export interface LibraryFilters {
  tab: LibraryTab
  /** Empty = all kinds. */
  types: LibraryType[]
  /** 'all' | 'imported' | 'h:<harness>' | 'thread' | 'coordinator' | 'docs' | import source */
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
  // "Newest" = last edit; "Recently opened" only when chosen (otherwise opening doesn't re-sort)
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
export const LIBRARY_TYPES: LibraryType[] = ['document', 'slides', 'table', 'design', 'model', 'data', 'image', 'link', 'other']
export const TYPE_LABELS: Record<LibraryType, string> = translatedLabels({
  document: 'Documents',
  slides: 'Slides',
  table: 'Table',
  design: 'Design',
  model: '3D models',
  data: 'Data',
  image: 'Images',
  link: 'Links',
  other: 'Other'
})
export const SORT_LABELS: Record<LibrarySort, string> = translatedLabels({ opened: 'Last opened', edited: 'Last edited', title: 'Title A–Z' })
export const OPENED_LABELS: Record<OpenedWithin, string> = translatedLabels({ any: 'Any time', today: 'Today', '7d': 'Last 7 days', '30d': 'Last 30 days' })
export const STATUS_LABELS: Record<LibraryStatus, string> = translatedLabels({ all: 'All', active: 'Active', archived: 'Archived' })

/** Library entry: artifact or doc. Docs carry the id "doc:<docId>" and docId. */
export type LibraryEntry = LibraryItem & { docId?: string; updatedAt?: string }

/** Doc as a library entry (kind "document"), so that every doc shows up in the library and opens there. */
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
const MODEL_EXT = ['step', 'stp', 'stl', '3mf', 'obj', 'iges', 'igs', 'glb', 'gltf']
const DESIGN_EXT = ['svg', 'fig', 'sketch', 'psd', 'ai', 'html', 'htm']

/** Content kind of an entry. */
export function typeOf(i: Pick<LibraryEntry, 'kind' | 'fileName' | 'path' | 'docId' | 'isModel'>): LibraryType {
  if (i.docId || i.kind === 'markdown') return 'document'
  if (i.isModel) return 'model'
  if (i.kind === 'html') return 'design'
  if (i.kind === 'image') return 'image'
  if (i.kind === 'link') return 'link'
  const e = ext(i.fileName) || ext(i.path)
  if (DOC_EXT.includes(e)) return 'document'
  if (SLIDE_EXT.includes(e)) return 'slides'
  if (TABLE_EXT.includes(e)) return 'table'
  if (DATA_EXT.includes(e)) return 'data'
  if (MODEL_EXT.includes(e)) return 'model'
  if (DESIGN_EXT.includes(e)) return 'design'
  return 'other'
}

/** Source for the filter: threads separated by harness, docs on their own, otherwise the stored source. */
export function sourceKey(i: Pick<LibraryEntry, 'source' | 'threadHarness' | 'docId'>): string {
  if (i.docId) return 'docs'
  if (i.source === 'thread') return i.threadHarness ? `h:${i.threadHarness}` : 'thread'
  return i.source
}

/** Order in the filter: harnesses, thread without harness, coordinator, docs, imports. */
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

// ---------- Folders, pinned, opened (renderer prefs, no backend) ----------

export interface LibraryFolder {
  id: string
  name: string
  /** Keys of the entries (artifact ID or "doc:<id>"). */
  itemIds: string[]
  createdAt: string
}

/** Reference to an entry for the sidebar (pinned, recently opened). */
export interface LibraryRef {
  key: string
  title: string
  projectId: string
  type: LibraryType
  /** Pinned or opened at. */
  at: string
  /** Only "recently opened": first opening. The sidebar sorts by it so that opening again doesn't move anything. */
  firstAt?: string
}

export function folderIndex(folders: LibraryFolder[]): Map<string, string> {
  const m = new Map<string, string>()
  for (const f of folders) for (const id of f.itemIds) m.set(id, f.id)
  return m
}

/** Puts an entry into a folder (null = take it out of all folders). An entry lives in at most one folder. */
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

/** Removes entries from folders, pinned and "opened" (after deleting). */
export function forgetKey<T extends { key: string }>(refs: T[], key: string): T[] {
  return refs.filter((r) => r.key !== key)
}

export function togglePinned(pins: LibraryRef[], ref: Omit<LibraryRef, 'at'>, now: string): LibraryRef[] {
  return pins.some((p) => p.key === ref.key) ? pins.filter((p) => p.key !== ref.key) : [...pins, { ...ref, at: now }]
}

/** Pinned entries in the order of `keys`; entries not listed there keep their place. The order is that of `at`, so the times are dealt out again. */
export function arrangePins(pins: LibraryRef[], keys: string[]): LibraryRef[] {
  const byKey = new Map(pins.map((p) => [p.key, p]))
  const queue = keys.filter((k) => byKey.has(k))
  const listed = new Set(queue)
  let i = 0
  let last = -Infinity
  const times = pins.map((p) => Date.parse(p.at) || 0).sort((a, b) => a - b)
  return pins.map((p, n) => {
    last = Math.max(times[n], last + 1)
    return { ...(listed.has(p.key) ? byKey.get(queue[i++])! : p), at: new Date(last).toISOString() }
  })
}

/** Remembers "recently opened" (newest first, at most max entries). */
export function recordOpened(list: LibraryRef[], ref: Omit<LibraryRef, 'at'>, now: string, max = 60): LibraryRef[] {
  const prev = list.find((r) => r.key === ref.key)
  return [{ ...ref, at: now, firstAt: prev?.firstAt ?? prev?.at ?? now }, ...list.filter((r) => r.key !== ref.key)].slice(0, max)
}

/** Keeps titles in references up to date (after renaming) – returns the same list if nothing changes. */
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

/** "Recent items" in the sidebar: projects and opened artifacts mixed by time. */
export function mixRecents<P extends { id: string; at: string }, A extends { key: string; at: string }>(
  projects: P[],
  artifacts: A[],
  limit: number
): ({ kind: 'project'; item: P } | { kind: 'artifact'; item: A })[] {
  const all = [...projects.map((p) => ({ kind: 'project' as const, item: p, at: p.at })), ...artifacts.map((a) => ({ kind: 'artifact' as const, item: a, at: a.at }))]
  all.sort((a, b) => b.at.localeCompare(a.at))
  return all.slice(0, limit).map(({ kind, item }) => ({ kind, item }) as { kind: 'project'; item: P } | { kind: 'artifact'; item: A })
}

// ---------- Filters and sorting ----------

export interface FilterContext {
  /** IDs with a match in the text content (from hub.artifacts.searchText). */
  contentHits: ReadonlySet<string>
  /** Key → last opened (ISO). */
  opened: ReadonlyMap<string, string>
  pinned: ReadonlySet<string>
  archivedProjects: ReadonlySet<string>
  /** Key → folder ID. */
  folderOf: ReadonlyMap<string, string>
  /** Open folder (null = top level). */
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
 * Filters and sorts entries for the artifact tabs.
 * "Newest": everything (including entries in folders). "Artifacts": top level without folder contents, or contents of the open folder.
 * With a search, everything is always searched.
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

/** Sorts chats/tasks (without "opened"): opened acts like "edited". */
export const sortItems = <T extends { id: string; title: string; createdAt: string; updatedAt?: string }>(items: T[], sort: LibrarySort): T[] => sortEntries(items, sort)

/** Gray line below the title: "Opened: 18 min ago" or "Edited: …". ago formats relatively. */
export function timeLabel(i: Pick<LibraryEntry, 'createdAt' | 'updatedAt'>, openedIso: string | undefined, sort: LibrarySort, ago: (iso: string) => string): string {
  const edited = editedAt(i)
  if (sort !== 'edited' && openedIso) return t('Opened: {time}', { time: ago(openedIso) })
  return t('Edited: {time}', { time: ago(edited) })
}

/** Reads remembered filters, including old states (tab "Imported", single type, sort "newest"). */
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

/** Resets remembered values that no longer exist (project, source). */
export function effectiveFilters(f: LibraryFilters, ctx: { projectIds: string[]; sourceKeys: string[] }): LibraryFilters {
  return {
    ...f,
    tab: LIBRARY_TABS.includes(f.tab) ? f.tab : 'recent',
    projectId: f.projectId === 'all' || ctx.projectIds.includes(f.projectId) ? f.projectId : 'all',
    source: f.source === 'all' || f.source === 'imported' || ctx.sourceKeys.includes(f.source) ? f.source : 'all'
  }
}

/** Number of filters set besides search (for notice/"Reset"). */
export function activeFilterCount(f: LibraryFilters): number {
  return (f.types.length ? 1 : 0) + (f.source !== 'all' ? 1 : 0) + (f.projectId !== 'all' ? 1 : 0) + (f.opened !== 'any' ? 1 : 0) + (f.status !== 'all' ? 1 : 0) + (f.pinnedOnly ? 1 : 0)
}

/** Splits text into pieces with/without a match (case-insensitive). */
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

/** Next index for arrow keys in the grid (cols = columns at the current width). */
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
