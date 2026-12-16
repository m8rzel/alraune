// Bibliothek (Oberfläche, ohne DOM): Filter, Sortierung, Reiter, gemerkte Filter, Hervorhebung, Pfeiltasten im Raster.
import { describe, expect, it } from 'vitest'
import type { LibraryItem } from '../src/shared/api/hub'
import {
  DEFAULT_LIBRARY_FILTERS,
  effectiveFilters,
  filterItems,
  gridMove,
  highlightParts,
  sourceKey,
  sourceKeysOf,
  visibleTabs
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
  it('trennt Threads nach Harness und ordnet die Quellen', () => {
    expect(sourceKey(items[0])).toBe('h:codex')
    expect(sourceKey(item({ source: 'thread' }))).toBe('thread')
    expect(sourceKeysOf(items)).toEqual(['h:codex', 'coordinator', 'chatgpt'])
  })

  it('filtert nach Reiter, Quelle, Projekt, Typ und sortiert', () => {
    const f = DEFAULT_LIBRARY_FILTERS
    expect(filterItems(items, f, '', new Set()).map((i) => i.id)).toEqual(['a', 'c', 'b'])
    expect(filterItems(items, { ...f, sort: 'title' }, '', new Set()).map((i) => i.id)).toEqual(['b', 'c', 'a'])
    expect(filterItems(items, { ...f, tab: 'imported' }, '', new Set()).map((i) => i.id)).toEqual(['b'])
    expect(filterItems(items, { ...f, tab: 'artifacts' }, '', new Set()).map((i) => i.id)).toEqual(['a', 'c'])
    expect(filterItems(items, { ...f, source: 'h:codex' }, '', new Set()).map((i) => i.id)).toEqual(['a'])
    expect(filterItems(items, { ...f, projectId: 'p2' }, '', new Set()).map((i) => i.id)).toEqual(['b'])
    expect(filterItems(items, { ...f, kind: 'image' }, '', new Set()).map((i) => i.id)).toEqual(['c'])
  })

  it('sucht im Titel und nimmt Inhaltstreffer dazu', () => {
    const f = DEFAULT_LIBRARY_FILTERS
    expect(filterItems(items, f, 'PLAN', new Set()).map((i) => i.id)).toEqual(['a'])
    expect(filterItems(items, f, 'kaffee', new Set(['b'])).map((i) => i.id)).toEqual(['b'])
  })

  it('setzt gemerkte Filter zurück, die es nicht mehr gibt', () => {
    const f = { ...DEFAULT_LIBRARY_FILTERS, tab: 'chats' as const, projectId: 'weg', source: 'v0' }
    expect(effectiveFilters(f, { projectIds: ['p1'], sourceKeys: ['coordinator'], tabs: ['recent'] })).toMatchObject({ tab: 'recent', projectId: 'all', source: 'all' })
  })

  it('zeigt nur Reiter mit Inhalt', () => {
    expect(visibleTabs({ artifacts: 2, imported: 0, chats: 3, schedules: 0 })).toEqual(['recent', 'artifacts', 'chats'])
    expect(visibleTabs({ artifacts: 0, imported: 0, chats: 0, schedules: 0 })).toEqual(['recent'])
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
