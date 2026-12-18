// Bibliothek (Oberfläche, ohne DOM): Arten, Filter, Sortierung, Ordner, Angepinntes, gemerkte Filter, Hervorhebung, Pfeiltasten.
import { describe, expect, it } from 'vitest'
import type { LibraryItem } from '../src/shared/api/hub'
import {
  addFolder,
  DEFAULT_LIBRARY_FILTERS,
  docEntry,
  effectiveFilters,
  emptyContext,
  filterItems,
  folderIndex,
  gridMove,
  highlightParts,
  mixRecents,
  moveToFolder,
  normalizeFilters,
  recordOpened,
  sourceKey,
  sourceKeysOf,
  syncRefTitles,
  timeLabel,
  togglePinned,
  typeOf
} from '../src/renderer/src/lib/library'

const item = (p: Partial<LibraryItem>): LibraryItem => ({
  id: 'a',
  projectId: 'p1',
  threadId: null,
  title: 'T',
  kind: 'html',
  path: 'x',
  version: 1,
  createdAt: '2026-12-01T00:00:00Z',
  source: 'coordinator',
  originUrl: null,
  commentCount: 0,
  projectName: 'P',
  threadTitle: null,
  threadHarness: null,
  fileName: null,
  excerpt: null,
  missing: false,
  ...p
})

const items = [
  item({ id: 'a', title: 'Zebra Plan', source: 'thread', threadHarness: 'codex', createdAt: '2026-12-03T00:00:00Z' }),
  item({ id: 'b', title: 'apfel Notiz', kind: 'markdown', source: 'chatgpt', projectId: 'p2', createdAt: '2026-12-01T00:00:00Z' }),
  item({ id: 'c', title: 'Mitte', kind: 'image', source: 'coordinator', createdAt: '2026-12-02T00:00:00Z' })
]

describe('Bibliothek-Filter', () => {
  const ctx = emptyContext({ now: Date.parse('2026-12-10T12:00:00Z') })
  const ids = (l: { id: string }[]) => l.map((i) => i.id)

  it('trennt Threads nach Harness und ordnet die Quellen', () => {
    expect(sourceKey(items[0])).toBe('h:codex')
    expect(sourceKey(item({ source: 'thread' }))).toBe('thread')
    expect(sourceKeysOf(items)).toEqual(['h:codex', 'coordinator', 'chatgpt'])
  })

  it('ordnet Arten wie claude.ai zu', () => {
    expect(typeOf(item({ kind: 'markdown' }))).toBe('document')
    expect(typeOf(item({ kind: 'html' }))).toBe('design')
    expect(typeOf(item({ kind: 'file', fileName: 'umsatz.csv' }))).toBe('table')
    expect(typeOf(item({ kind: 'file', fileName: 'deck.pptx' }))).toBe('slides')
    expect(typeOf(item({ kind: 'file', fileName: 'conf.json' }))).toBe('data')
    expect(typeOf(item({ kind: 'file', fileName: 'x.bin' }))).toBe('other')
    expect(typeOf(item({ kind: 'link' }))).toBe('link')
  })

  it('filtert nach Quelle (auch „Nur Importierte“), Projekt, Typen und sortiert', () => {
    const f = { ...DEFAULT_LIBRARY_FILTERS, sort: 'edited' as const }
    expect(ids(filterItems(items, f, '', ctx))).toEqual(['a', 'c', 'b'])
    expect(ids(filterItems(items, { ...f, sort: 'title' }, '', ctx))).toEqual(['b', 'c', 'a'])
    expect(ids(filterItems(items, { ...f, source: 'imported' }, '', ctx))).toEqual(['b'])
    expect(ids(filterItems(items, { ...f, source: 'h:codex' }, '', ctx))).toEqual(['a'])
    expect(ids(filterItems(items, { ...f, projectId: 'p2' }, '', ctx))).toEqual(['b'])
    expect(ids(filterItems(items, { ...f, types: ['image', 'document'] }, '', ctx))).toEqual(['c', 'b'])
  })

  it('sortiert „Zuletzt geöffnet“ nach Öffnen, sonst nach Bearbeiten', () => {
    const opened = new Map([['b', '2026-12-09T00:00:00Z']])
    // Standard ist „bearbeitet“: Öffnen sortiert nicht um; „Zuletzt geöffnet“ nur auf Wahl
    expect(ids(filterItems(items, DEFAULT_LIBRARY_FILTERS, '', { ...ctx, opened }))).toEqual(['a', 'c', 'b'])
    expect(ids(filterItems(items, { ...DEFAULT_LIBRARY_FILTERS, sort: 'opened' }, '', { ...ctx, opened }))).toEqual(['b', 'a', 'c'])
    expect(ids(filterItems(items, { ...DEFAULT_LIBRARY_FILTERS, opened: '7d' }, '', { ...ctx, opened }))).toEqual(['b'])
    expect(ids(filterItems(items, { ...DEFAULT_LIBRARY_FILTERS, opened: 'today' }, '', { ...ctx, opened }))).toEqual([])
  })

  it('filtert Status (archivierte Projekte) und Angepinntes', () => {
    const f = DEFAULT_LIBRARY_FILTERS
    expect(ids(filterItems(items, { ...f, status: 'archived' }, '', { ...ctx, archivedProjects: new Set(['p2']) }))).toEqual(['b'])
    expect(ids(filterItems(items, { ...f, status: 'active', sort: 'edited' }, '', { ...ctx, archivedProjects: new Set(['p2']) }))).toEqual(['a', 'c'])
    expect(ids(filterItems(items, { ...f, pinnedOnly: true }, '', { ...ctx, pinned: new Set(['c']) }))).toEqual(['c'])
  })

  it('zeigt unter „Artefakte“ nur die oberste Ebene bzw. den offenen Ordner, „Neueste“ zeigt alles', () => {
    let folders = addFolder([], ' Entwürfe ', 'f1', '2026-12-01T00:00:00Z')
    folders = moveToFolder(folders, 'a', 'f1')
    expect(folders[0].name).toBe('Entwürfe')
    const folderOf = folderIndex(folders)
    const f = { ...DEFAULT_LIBRARY_FILTERS, sort: 'edited' as const }
    expect(ids(filterItems(items, { ...f, tab: 'artifacts' }, '', { ...ctx, folderOf }))).toEqual(['c', 'b'])
    expect(ids(filterItems(items, { ...f, tab: 'artifacts' }, '', { ...ctx, folderOf, folderId: 'f1' }))).toEqual(['a'])
    expect(ids(filterItems(items, { ...f, tab: 'recent' }, '', { ...ctx, folderOf }))).toEqual(['a', 'c', 'b'])
    // Suche geht über alles, auch in Ordnern
    expect(ids(filterItems(items, { ...f, tab: 'artifacts' }, 'zebra', { ...ctx, folderOf }))).toEqual(['a'])
    // Ein Eintrag liegt in höchstens einem Ordner
    folders = moveToFolder(addFolder(folders, 'B', 'f2', 'x'), 'a', 'f2')
    expect(folders.map((x) => x.itemIds)).toEqual([[], ['a']])
  })

  it('sucht im Titel und nimmt Inhaltstreffer dazu', () => {
    const f = DEFAULT_LIBRARY_FILTERS
    expect(ids(filterItems(items, f, 'PLAN', ctx))).toEqual(['a'])
    expect(ids(filterItems(items, f, 'kaffee', { ...ctx, contentHits: new Set(['b']) }))).toEqual(['b'])
  })

  it('nimmt Docs als Dokumente auf', () => {
    const d = docEntry({ id: 'd1', projectId: 'p1', title: 'Spec', content: '# Spec\nText', version: 2, openComments: 1, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-05T00:00:00Z' }, 'P')
    expect(d.id).toBe('doc:d1')
    expect(typeOf(d)).toBe('document')
    expect(sourceKey(d)).toBe('docs')
    expect(ids(filterItems([...items, d], { ...DEFAULT_LIBRARY_FILTERS, sort: 'edited', source: 'imported' }, '', ctx))).toEqual(['b'])
    expect(ids(filterItems([...items, d], { ...DEFAULT_LIBRARY_FILTERS, sort: 'edited' }, '', ctx))[0]).toBe('doc:d1') // bearbeitet 5.12. > 3.12.
  })

  it('liest alte gemerkte Filter und setzt Ungültiges zurück', () => {
    expect(normalizeFilters({ tab: 'imported', kind: 'markdown', sort: 'newest', layout: 'list' })).toMatchObject({ tab: 'artifacts', source: 'imported', types: ['document'], sort: 'edited', layout: 'list' })
    expect(normalizeFilters(null)).toEqual(DEFAULT_LIBRARY_FILTERS)
    const f = { ...DEFAULT_LIBRARY_FILTERS, tab: 'chats' as const, projectId: 'weg', source: 'v0' }
    expect(effectiveFilters(f, { projectIds: ['p1'], sourceKeys: ['coordinator'] })).toMatchObject({ tab: 'chats', projectId: 'all', source: 'all' })
  })

  it('merkt Angepinntes und Geöffnetes und mischt „Letzte Elemente“', () => {
    const ref = { key: 'a', title: 'A', projectId: 'p1', type: 'design' as const }
    const pins = togglePinned([], ref, '2026-12-01')
    expect(pins).toHaveLength(1)
    expect(togglePinned(pins, ref, 'x')).toEqual([])
    const opened = recordOpened(recordOpened([], ref, '2026-12-01'), { ...ref, key: 'b' }, '2026-12-03')
    expect(recordOpened(opened, ref, '2026-12-04').map((r) => r.key)).toEqual(['a', 'b'])
    expect(syncRefTitles(opened, new Map([['a', 'A']]))).toBe(opened)
    expect(syncRefTitles(opened, new Map([['a', 'Neu']])).find((r) => r.key === 'a')?.title).toBe('Neu')
    const mixed = mixRecents([{ id: 'p', at: '2026-12-02' }], opened, 2)
    expect(mixed.map((m) => m.kind)).toEqual(['artifact', 'project'])
  })

  it('zeigt „Geöffnet“ bzw. „Bearbeitet“ in der grauen Zeile', () => {
    const fmt = (iso: string) => iso.slice(0, 10)
    expect(timeLabel(items[0], '2026-12-09T00:00:00Z', 'opened', fmt)).toBe('Geöffnet: 2026-12-09')
    expect(timeLabel(items[0], undefined, 'opened', fmt)).toBe('Bearbeitet: 2026-12-03')
    expect(timeLabel(items[0], '2026-12-09T00:00:00Z', 'edited', fmt)).toBe('Bearbeitet: 2026-12-03')
  })

  it('hebt alle Treffer ohne Groß-/Kleinschreibung hervor', () => {
    expect(highlightParts('Plan B plan', 'plan')).toEqual([
      { text: 'Plan', hit: true },
      { text: ' B ', hit: false },
      { text: 'plan', hit: true }
    ])
    expect(highlightParts('abc', '')).toEqual([{ text: 'abc', hit: false }])
  })

  it('bewegt den Fokus im Raster und bleibt am Rand stehen', () => {
    expect(gridMove(0, 'ArrowRight', 7, 3)).toBe(1)
    expect(gridMove(1, 'ArrowDown', 7, 3)).toBe(4)
    expect(gridMove(4, 'ArrowDown', 7, 3)).toBe(4) // 7 gibt es nicht
    expect(gridMove(0, 'ArrowUp', 7, 3)).toBe(0)
    expect(gridMove(5, 'Home', 7, 3)).toBe(0)
    expect(gridMove(0, 'End', 7, 3)).toBe(6)
  })
})
