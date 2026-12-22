// Concurrent editing: mapping of docs and designs onto a Yjs document (CRDT) and back. Pure logic without
// database and network. Structure of the Yjs document and limits: docs/CRYPTO.md, section "Simultaneous editing".
//
//   meta   Y.Map   kind ('doc' | 'design' | 'page'), title, mode, format (page: 'markdown' | 'html' | 'pdf')
//   text   Y.Text  Doc: the Markdown text; page: Markdown or HTML of the page (merged character by character)
//   boards Y.Map   Design: board ID → JSON of the board properties (one version wins per board)
//   html   Y.Map   Design: board ID → Y.Text with the board's HTML (merged character by character)
//   notes  Y.Map   Design: element ID → JSON of the element (one version wins per element)
//   order  Y.Map   Design: 'boards' | 'notes' → Y.Array of the IDs (order, layers)
//   assets Y.Map   Design: path in the version folder → JSON of the reference to the encrypted file (src/shared/design-assets.ts);
//                  PDF page: exactly one entry, the PDF file itself
import * as Y from 'yjs'
import { cleanAssetRefs, type DesignAssetRef } from '@shared/design-assets'

export interface DocContent {
  kind: 'doc'
  title: string
  text: string
}

/** A board or element: id plus any further fields (checked when writing and when reading the design) */
export interface DesignItem {
  id: string
  [k: string]: unknown
}

export interface DesignContent {
  kind: 'design'
  title: string
  mode: string | null
  boards: DesignItem[]
  notes: DesignItem[]
  /** Board ID → HTML */
  html: Record<string, string>
  /** Path → reference to a file of the design (image, font …); missing if the design has none */
  assets?: Record<string, DesignAssetRef>
}

/**
 * Simple artifact without boards under the same key as a design (design:<artifact-id>, same permission tag):
 * Markdown and single HTML pages as text, PDFs as an encrypted file reference (like design files).
 */
export interface PageContent {
  kind: 'page'
  title: string
  format: 'markdown' | 'html' | 'pdf'
  text: string
  /** PDF only: file name → reference (exactly one) */
  assets?: Record<string, DesignAssetRef>
}

export const PAGE_FORMATS = new Set(['markdown', 'html', 'pdf'])

/**
 * Store of a live page (store:<artifact> or storeadmin:<artifact>): path → JSON of the record
 * ({data, owner, by, at}). In the Yjs document the map "records"; one version wins per record.
 */
export interface StoreContent {
  kind: 'store'
  title: string
  records: Record<string, string>
}

export type CollabContent = DocContent | DesignContent | PageContent | StoreContent

/** Fixed key order so that equal contents yield equal strings (no spurious update) */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v ?? null)
}

/** Checksum-suitable fingerprint of a content (equal contents → equal text) */
export function contentKey(c: CollabContent): string {
  return canonical(c)
}

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff

/** Smallest contiguous change from a to b (common prefix and common suffix), without splitting surrogate pairs */
export function textDiff(a: string, b: string): { at: number; remove: number; insert: string } | null {
  if (a === b) return null
  let start = 0
  const max = Math.min(a.length, b.length)
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++
  if (start > 0 && isHigh(a.charCodeAt(start - 1))) start--
  let end = 0
  while (end < max - start && a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end)) end++
  if (end > 0 && isLow(a.charCodeAt(a.length - end))) end--
  return { at: start, remove: a.length - start - end, insert: b.slice(start, b.length - end) }
}

export function applyTextDiff(t: Y.Text, next: string): void {
  const d = textDiff(t.toString(), next)
  if (!d) return
  if (d.remove) t.delete(d.at, d.remove)
  if (d.insert) t.insert(d.at, d.insert)
}

/**
 * Bring the order in a Y.Array to `want` with as few inserts/deletes as possible: foreign and duplicate IDs are
 * removed, the longest already correctly ordered sequence stays, the rest is put in the right place. That way
 * two devices can move different elements at the same time without resetting each other.
 */
export function applyOrder(arr: Y.Array<string>, want: string[]): void {
  const pos = new Map(want.map((id, i) => [id, i]))
  // 1. Delete: unknown or duplicate (from the back so the indices stay correct)
  const cur = arr.toArray()
  const seen = new Set<string>()
  const drop: number[] = []
  cur.forEach((id, i) => {
    if (!pos.has(id) || seen.has(id)) drop.push(i)
    else seen.add(id)
  })
  for (let k = drop.length - 1; k >= 0; k--) arr.delete(drop[k], 1)
  // 2. The longest increasing subsequence (by target position) stays, the rest is placed anew
  const now = arr.toArray()
  const idx = now.map((id) => pos.get(id)!)
  const tails: number[] = []
  const prev: number[] = new Array(idx.length).fill(-1)
  for (let i = 0; i < idx.length; i++) {
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (idx[tails[mid]] < idx[i]) lo = mid + 1
      else hi = mid
    }
    if (lo > 0) prev[i] = tails[lo - 1]
    tails[lo] = i
  }
  const keep = new Set<number>()
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) keep.add(i)
  for (let i = now.length - 1; i >= 0; i--) if (!keep.has(i)) arr.delete(i, 1)
  // 3. Insert missing ones at the right place (after the predecessor in `want`)
  const kept = new Set(arr.toArray())
  for (let w = 0; w < want.length; w++) {
    const id = want[w]
    if (kept.has(id)) continue
    const list = arr.toArray()
    let at = 0
    for (let p = w - 1; p >= 0; p--) {
      const j = list.indexOf(want[p])
      if (j >= 0) {
        at = j + 1
        break
      }
    }
    arr.insert(at, [id])
    kept.add(id)
  }
}

function orderOf(doc: Y.Doc, which: 'boards' | 'notes'): Y.Array<string> {
  const order = doc.getMap<Y.Array<string>>('order')
  let a = order.get(which)
  if (!a) {
    a = new Y.Array<string>()
    order.set(which, a)
  }
  return a
}

/** Ordered IDs: first according to the order (without duplicates), then the remaining existing ones by ID */
function orderedIds(doc: Y.Doc, which: 'boards' | 'notes', present: Set<string>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const arr = doc.getMap<Y.Array<string>>('order').get(which)
  for (const id of arr ? arr.toArray() : []) {
    if (!present.has(id) || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  for (const id of [...present].sort()) if (!seen.has(id)) out.push(id)
  return out
}

function setIfChanged(m: Y.Map<unknown>, key: string, value: string | null): void {
  if (value === null) {
    if (m.has(key)) m.delete(key)
    return
  }
  if (m.get(key) !== value) m.set(key, value)
}

/** Set at most this many elements per transaction: single changes stay small (size limit per log entry) */
const ITEMS_PER_TX = 2000

function syncItems(doc: Y.Doc, which: 'boards' | 'notes', items: DesignItem[], origin: unknown): void {
  const m = doc.getMap<string>(which)
  const want = new Set(items.map((i) => i.id))
  doc.transact(() => {
    for (const id of [...m.keys()]) if (!want.has(id)) m.delete(id)
    applyOrder(orderOf(doc, which), items.map((i) => i.id))
  }, origin)
  for (let i = 0; i < items.length; i += ITEMS_PER_TX) {
    doc.transact(() => {
      for (const it of items.slice(i, i + ITEMS_PER_TX)) setIfChanged(m as Y.Map<unknown>, it.id, canonical(it))
    }, origin)
  }
}

/**
 * Take over the local state into the Yjs document: only what differs from the document's current state.
 * Every board HTML in its own transaction so single changes stay small (size limit per entry).
 */
/** Store: a local entry goes into the document only if it is newer (at) – otherwise a device that did not take over a newer
 *  version (check, limits, key still unknown) would overwrite it in the shared state with its old one */
function newerRecord(local: string, shared: unknown, now: number): boolean {
  if (typeof shared !== 'string') return true
  const read = (v: string): { at: number; sig: boolean } => {
    try {
      const r = JSON.parse(v) as { at?: unknown; sig?: unknown }
      const t = Date.parse(r.at as string)
      return { at: Number.isNaN(t) ? -Infinity : t, sig: typeof r.sig === 'string' }
    } catch {
      return { at: -Infinity, sig: false }
    }
  }
  const l = read(local)
  const s = read(shared)
  // A time far in the future does not count (recipients discard it; otherwise the path would be frozen)
  if (s.at > now + 86_400_000) return true
  // same time: the signed version replaces the unsigned one (signing when sending does not change at)
  return l.at > s.at || (l.at === s.at && l.sig && !s.sig)
}

/** override: path → fingerprint of the shared version this device rejected – if exactly that one is still in the
 *  document, the local state wins (newer ones are compared normally again) */
export function ingest(doc: Y.Doc, c: CollabContent, origin: unknown, override?: { has: (path: string, shared: unknown) => boolean }): void {
  const meta = doc.getMap<unknown>('meta')
  if (c.kind === 'store') {
    doc.transact(() => setIfChanged(meta, 'kind', 'store'), origin)
    // Only set, never delete because of absence: deleting is a tombstone (deleted: true). What a device did not take over
    // (limits, check, rules) is thus not passed on as deleted when it writes itself.
    const records = doc.getMap<string>('records')
    // in chunks so single changes stay small (size limit per entry)
    const entries = Object.entries(c.records)
    for (let i = 0; i < entries.length; i += 200)
      doc.transact(() => {
        for (const [p, v] of entries.slice(i, i + 200)) if (override?.has(p, records.get(p)) || newerRecord(v, records.get(p), Date.now())) setIfChanged(records as Y.Map<unknown>, p, v)
      }, origin)
    return
  }
  doc.transact(() => {
    setIfChanged(meta, 'kind', c.kind)
    setIfChanged(meta, 'title', c.title)
    if (c.kind === 'doc' || c.kind === 'page') applyTextDiff(doc.getText('text'), c.text)
    if (c.kind === 'page') setIfChanged(meta, 'format', c.format)
    else if (c.kind === 'design') {
      setIfChanged(meta, 'mode', c.mode)
      const html = doc.getMap<Y.Text>('html')
      for (const id of [...html.keys()]) if (!(id in c.html)) html.delete(id)
    }
  }, origin)
  if (c.kind === 'page') {
    const assets = doc.getMap<string>('assets')
    const want = c.assets ?? {}
    doc.transact(() => {
      for (const p of [...assets.keys()]) if (!(p in want)) assets.delete(p)
      for (const [p, ref] of Object.entries(want)) setIfChanged(assets as Y.Map<unknown>, p, canonical(ref))
    }, origin)
    return
  }
  if (c.kind !== 'design') return
  syncItems(doc, 'boards', c.boards, origin)
  syncItems(doc, 'notes', c.notes, origin)
  const assets = doc.getMap<string>('assets')
  const want = c.assets ?? {}
  doc.transact(() => {
    for (const p of [...assets.keys()]) if (!(p in want)) assets.delete(p)
    for (const [p, ref] of Object.entries(want)) setIfChanged(assets as Y.Map<unknown>, p, canonical(ref))
  }, origin)
  const html = doc.getMap<Y.Text>('html')
  for (const [id, text] of Object.entries(c.html)) {
    doc.transact(() => {
      let t = html.get(id)
      if (!t) {
        t = new Y.Text()
        html.set(id, t)
      }
      applyTextDiff(t, text)
    }, origin)
  }
}

/** State of the Yjs document as content (null: still empty or unknown kind) */
export function render(doc: Y.Doc): CollabContent | null {
  const meta = doc.getMap<unknown>('meta')
  const kind = meta.get('kind')
  const title = typeof meta.get('title') === 'string' ? (meta.get('title') as string) : ''
  if (kind === 'doc') return { kind: 'doc', title, text: doc.getText('text').toString() }
  if (kind === 'store') {
    const records: Record<string, string> = {}
    for (const [p, v] of doc.getMap<unknown>('records').entries()) if (typeof v === 'string') records[p] = v
    return { kind: 'store', title: '', records }
  }
  if (kind === 'page') {
    const format = meta.get('format')
    if (typeof format !== 'string' || !PAGE_FORMATS.has(format)) return null
    const page: PageContent = { kind: 'page', title, format: format as PageContent['format'], text: doc.getText('text').toString() }
    const assets = cleanAssetRefs(rawAssets(doc))
    if (Object.keys(assets).length) page.assets = assets
    return page
  }
  if (kind !== 'design') return null
  const parse = (which: 'boards' | 'notes'): DesignItem[] => {
    const m = doc.getMap<string>(which)
    const out: DesignItem[] = []
    for (const id of orderedIds(doc, which, new Set(m.keys()))) {
      try {
        const v = JSON.parse(m.get(id) ?? '') as DesignItem
        if (v && typeof v === 'object' && !Array.isArray(v)) out.push({ ...v, id })
      } catch {
        /* broken entry: leave out */
      }
    }
    return out
  }
  const html: Record<string, string> = {}
  doc.getMap<Y.Text>('html').forEach((t, id) => {
    if (t instanceof Y.Text) html[id] = t.toString()
  })
  const mode = meta.get('mode')
  const out: DesignContent = { kind: 'design', title, mode: typeof mode === 'string' ? mode : null, boards: parse('boards'), notes: parse('notes'), html }
  // References from foreign hands: only valid paths and fields (paths become files in the version folder)
  const assets = cleanAssetRefs(rawAssets(doc))
  if (Object.keys(assets).length) out.assets = assets
  return out
}

function rawAssets(doc: Y.Doc): Record<string, unknown> {
  const raw: Record<string, unknown> = {}
  doc.getMap<string>('assets').forEach((v, p) => {
    try {
      raw[p] = JSON.parse(v)
    } catch {
      /* broken entry: leave out */
    }
  })
  return raw
}

/**
 * Three-way merge of a text with Yjs: `mine` and `theirs` both started from `base`. Both changes
 * are preserved (for "Save" of a doc while a newer version from elsewhere has already been applied).
 */
export function mergeText(base: string, mine: string, theirs: string): string {
  if (mine === base) return theirs
  if (theirs === base || theirs === mine) return mine
  const a = new Y.Doc()
  a.clientID = 1
  a.getText('t').insert(0, base)
  const b = new Y.Doc()
  b.clientID = 2
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  applyTextDiff(a.getText('t'), mine)
  applyTextDiff(b.getText('t'), theirs)
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)))
  const out = b.getText('t').toString()
  a.destroy()
  b.destroy()
  return out
}

/** Place where both sides changed the same board or element (one version wins as a whole) */
export interface MergeConflict {
  kind: 'title' | 'mode' | 'board' | 'note'
  id: string
  /** Which version applies: the own one or the one already arrived (a change wins against deletion) */
  kept: 'mine' | 'theirs'
}

export interface DesignMerge {
  merged: DesignContent
  /** The same piece changed differently on both sides: one version applies as a whole */
  conflicts: MergeConflict[]
  /** Board HTML that both sides changed: merged character by character */
  mergedHtml: string[]
}

function changedBoth(base: string | undefined, mine: string | undefined, theirs: string | undefined): boolean {
  return mine !== base && theirs !== base && mine !== theirs
}

const byId = (items: DesignItem[]): Map<string, string> => new Map(items.map((i) => [i.id, canonical(i)]))

/**
 * Three-way merge of a design with the same rules as in the sync (Yjs mapping from ingest/render): `mine`
 * and `theirs` both started from `base`. Text character by character, boards and elements per piece, order per element.
 * If both changed the same piece, `mine` (the own, later saved change) wins as a whole – only against
 * a deletion does the change win, no matter from which side (like Y.Map in the sync).
 */
export function mergeDesign(base: DesignContent, mine: DesignContent, theirs: DesignContent): DesignMerge {
  const origin = new Y.Doc()
  origin.clientID = 1
  ingest(origin, base, null)
  const start = Y.encodeStateAsUpdate(origin)
  const fork = (client: number, c: DesignContent): Y.Doc => {
    const d = new Y.Doc()
    d.clientID = client
    Y.applyUpdate(d, start)
    ingest(d, c, null)
    return d
  }
  // When the same key is set concurrently, the higher ID wins in Yjs: the own side gets it
  const t = fork(2, theirs)
  const m = fork(3, mine)
  Y.applyUpdate(t, Y.encodeStateAsUpdate(m, Y.encodeStateVector(t)))
  const merged = render(t) as DesignContent
  for (const d of [origin, t, m]) d.destroy()

  const conflicts: MergeConflict[] = []
  const kept = (now: string | undefined, mineV: string | undefined): 'mine' | 'theirs' => (now === mineV ? 'mine' : 'theirs')
  if (changedBoth(base.title, mine.title, theirs.title)) conflicts.push({ kind: 'title', id: '', kept: kept(merged.title, mine.title) })
  if (changedBoth(base.mode ?? '', mine.mode ?? '', theirs.mode ?? '')) conflicts.push({ kind: 'mode', id: '', kept: kept(merged.mode ?? '', mine.mode ?? '') })
  for (const which of ['boards', 'notes'] as const) {
    const b = byId(base[which])
    const mi = byId(mine[which])
    const th = byId(theirs[which])
    const now = byId(merged[which])
    for (const id of new Set([...mi.keys(), ...th.keys(), ...b.keys()]))
      if (changedBoth(b.get(id), mi.get(id), th.get(id))) conflicts.push({ kind: which === 'boards' ? 'board' : 'note', id, kept: kept(now.get(id), mi.get(id)) })
  }
  const mergedHtml = Object.keys(merged.html).filter((id) => changedBoth(base.html[id], mine.html[id], theirs.html[id]))
  return { merged, conflicts, mergedHtml }
}
