// Bibliothek: Filter, Sortierung, Quellen-Schlüssel und Hervorhebung – ohne DOM, damit testbar.
import type { ArtifactSource, LibraryItem } from '@shared/api/hub'
import type { Artifact } from '@shared/types'

export type LibraryTab = 'recent' | 'artifacts' | 'chats' | 'schedules' | 'imported'
export type LibrarySort = 'newest' | 'title'
export type LibraryLayout = 'grid' | 'list'

/** Gemerkte Filter (Pref „library“). Suche wird bewusst nicht gemerkt. */
export interface LibraryFilters {
  tab: LibraryTab
  /** 'all' | 'h:<harness>' | 'thread' | 'coordinator' | Import-Quelle */
  source: string
  projectId: string
  kind: 'all' | Artifact['kind']
  sort: LibrarySort
  layout: LibraryLayout
}

export const DEFAULT_LIBRARY_FILTERS: LibraryFilters = { tab: 'recent', source: 'all', projectId: 'all', kind: 'all', sort: 'newest', layout: 'grid' }

export const TAB_LABELS: Record<LibraryTab, string> = {
  recent: 'Neueste',
  artifacts: 'Artefakte',
  chats: 'Chats',
  schedules: 'Geplante Aufgaben',
  imported: 'Importiert'
}

const CREATED_IN_APP: ArtifactSource[] = ['thread', 'coordinator']
export const isImported = (i: Pick<LibraryItem, 'source'>): boolean => !CREATED_IN_APP.includes(i.source)

/** Quelle für Filter-Chips: Threads nach Harness getrennt (mit Logo), sonst die gespeicherte Quelle. */
export function sourceKey(i: Pick<LibraryItem, 'source' | 'threadHarness'>): string {
  if (i.source === 'thread') return i.threadHarness ? `h:${i.threadHarness}` : 'thread'
  return i.source
}

/** Reihenfolge der Chips: Harnesses, Thread ohne Harness, Koordinator, Importe. */
export function sourceKeysOf(items: Pick<LibraryItem, 'source' | 'threadHarness'>[]): string[] {
  const keys = [...new Set(items.map(sourceKey))]
  const rank = (k: string) => (k.startsWith('h:') ? 0 : k === 'thread' ? 1 : k === 'coordinator' ? 2 : 3)
  return keys.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

const norm = (s: string) => s.toLocaleLowerCase('de')

export function titleMatches(title: string, q: string): boolean {
  const n = norm(q.trim())
  return !n || norm(title).includes(n)
}

/**
 * Filtert und sortiert Artefakte für einen Reiter. contentHits: IDs mit Treffer im Textinhalt (aus hub.artifacts.searchText).
 * Gemerkte Filter, die nicht mehr passen (z. B. gelöschtes Projekt), wirken wie „alle“ – siehe effectiveFilters.
 */
export function filterItems(items: LibraryItem[], f: LibraryFilters, q: string, contentHits: ReadonlySet<string>): LibraryItem[] {
  const query = q.trim()
  const out = items.filter(
    (i) =>
      (f.tab !== 'artifacts' || !isImported(i)) &&
      (f.tab !== 'imported' || isImported(i)) &&
      (f.source === 'all' || sourceKey(i) === f.source) &&
      (f.projectId === 'all' || i.projectId === f.projectId) &&
      (f.kind === 'all' || i.kind === f.kind) &&
      (!query || titleMatches(i.title, query) || contentHits.has(i.id))
  )
  return sortItems(out, f.sort)
}

export function sortItems<T extends { title: string; createdAt: string }>(items: T[], sort: LibrarySort): T[] {
  const copy = [...items]
  if (sort === 'title') copy.sort((a, b) => a.title.localeCompare(b.title, 'de', { sensitivity: 'base' }) || b.createdAt.localeCompare(a.createdAt))
  else copy.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return copy
}

/** Setzt gemerkte Werte zurück, die es nicht mehr gibt (Projekt, Quelle, Reiter ohne Inhalt). */
export function effectiveFilters(f: LibraryFilters, ctx: { projectIds: string[]; sourceKeys: string[]; tabs: LibraryTab[] }): LibraryFilters {
  return {
    ...f,
    tab: ctx.tabs.includes(f.tab) ? f.tab : 'recent',
    projectId: f.projectId === 'all' || ctx.projectIds.includes(f.projectId) ? f.projectId : 'all',
    source: f.source === 'all' || ctx.sourceKeys.includes(f.source) ? f.source : 'all'
  }
}

/** Nur Reiter mit echten Inhalten; „Neueste“ bleibt immer (leerer Zustand dort). */
export function visibleTabs(counts: { artifacts: number; imported: number; chats: number; schedules: number }): LibraryTab[] {
  const tabs: LibraryTab[] = ['recent']
  if (counts.artifacts > 0) tabs.push('artifacts')
  if (counts.chats > 0) tabs.push('chats')
  if (counts.schedules > 0) tabs.push('schedules')
  if (counts.imported > 0) tabs.push('imported')
  return tabs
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
