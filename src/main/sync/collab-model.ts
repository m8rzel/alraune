// Gleichzeitiges Bearbeiten: Abbildung von Docs und Designs auf ein Yjs-Dokument (CRDT) und zurück. Reine Logik ohne
// Datenbank und Netz. Aufbau des Yjs-Dokuments und Grenzen: docs/KRYPTO.md, Abschnitt „Gleichzeitiges Bearbeiten“.
//
//   meta   Y.Map   kind ('doc' | 'design' | 'page'), title, mode, format (Seite: 'markdown' | 'html' | 'pdf')
//   text   Y.Text  Doc: der Markdown-Text; Seite: Markdown bzw. HTML der Seite (zeichengenau zusammengeführt)
//   boards Y.Map   Design: Board-ID → JSON der Board-Eigenschaften (je Board gewinnt eine Fassung)
//   html   Y.Map   Design: Board-ID → Y.Text mit dem HTML des Boards (zeichengenau zusammengeführt)
//   notes  Y.Map   Design: Element-ID → JSON des Elements (je Element gewinnt eine Fassung)
//   order  Y.Map   Design: 'boards' | 'notes' → Y.Array der IDs (Reihenfolge, Ebenen)
//   assets Y.Map   Design: Pfad im Versionsordner → JSON des Verweises auf die verschlüsselte Datei (src/shared/design-assets.ts);
//                  PDF-Seite: genau ein Eintrag, die PDF-Datei selbst
import * as Y from 'yjs'
import { cleanAssetRefs, type DesignAssetRef } from '@shared/design-assets'

export interface DocContent {
  kind: 'doc'
  title: string
  text: string
}

/** Ein Board oder Element: id plus beliebige weitere Felder (geprüft wird beim Schreiben und beim Lesen des Designs) */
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
  /** Board-ID → HTML */
  html: Record<string, string>
  /** Pfad → Verweis auf eine Datei des Designs (Bild, Schrift …); fehlt, wenn das Design keine hat */
  assets?: Record<string, DesignAssetRef>
}

/**
 * Einfaches Artefakt ohne Boards unter demselben Schlüssel wie ein Design (design:<artefakt-id>, gleiche Rechte-Marke):
 * Markdown und einzelne HTML-Seiten als Text, PDFs als ein verschlüsselter Datei-Verweis (wie Design-Dateien).
 */
export interface PageContent {
  kind: 'page'
  title: string
  format: 'markdown' | 'html' | 'pdf'
  text: string
  /** Nur PDF: Dateiname → Verweis (genau einer) */
  assets?: Record<string, DesignAssetRef>
}

export const PAGE_FORMATS = new Set(['markdown', 'html', 'pdf'])

/**
 * Speicher einer Live-Seite (store:<artefakt> bzw. storeadmin:<artefakt>): Pfad → JSON des Datensatzes
 * ({data, owner, by, at}). Im Yjs-Dokument die Map „records“; je Datensatz gewinnt eine Fassung.
 */
export interface StoreContent {
  kind: 'store'
  title: string
  records: Record<string, string>
}

export type CollabContent = DocContent | DesignContent | PageContent | StoreContent

/** Reihenfolge der Schlüssel fest, damit gleiche Inhalte gleiche Zeichenketten ergeben (kein Schein-Update) */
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

/** Prüfsumme-tauglicher Fingerabdruck eines Inhalts (gleiche Inhalte → gleicher Text) */
export function contentKey(c: CollabContent): string {
  return canonical(c)
}

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff

/** Kleinste zusammenhängende Änderung von a nach b (gemeinsamer Anfang und gemeinsames Ende), ohne Ersatzpaare zu teilen */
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
 * Reihenfolge in einem Y.Array auf `want` bringen, mit möglichst wenig Einfügen/Löschen: Fremde und doppelte IDs fliegen
 * raus, die längste schon richtig geordnete Folge bleibt stehen, der Rest wird an die richtige Stelle gesetzt. So
 * verschieben zwei Geräte gleichzeitig verschiedene Elemente, ohne sich gegenseitig zurückzusetzen.
 */
export function applyOrder(arr: Y.Array<string>, want: string[]): void {
  const pos = new Map(want.map((id, i) => [id, i]))
  // 1. Löschen: unbekannt oder doppelt (von hinten, damit die Indizes stimmen)
  const cur = arr.toArray()
  const seen = new Set<string>()
  const drop: number[] = []
  cur.forEach((id, i) => {
    if (!pos.has(id) || seen.has(id)) drop.push(i)
    else seen.add(id)
  })
  for (let k = drop.length - 1; k >= 0; k--) arr.delete(drop[k], 1)
  // 2. Längste aufsteigende Teilfolge (nach Zielposition) bleibt, der Rest wird neu gesetzt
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
  // 3. Fehlende an der richtigen Stelle einsetzen (nach dem Vorgänger in `want`)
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

/** Geordnete IDs: zuerst laut Reihenfolge (ohne Doppelte), dann übrige vorhandene nach ID */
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

/** Je Transaktion höchstens so viele Elemente setzen: einzelne Änderungen bleiben klein (Größengrenze je Log-Eintrag) */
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
 * Lokalen Stand ins Yjs-Dokument übernehmen: nur, was sich gegenüber dem jetzigen Stand des Dokuments unterscheidet.
 * Jedes Board-HTML in einer eigenen Transaktion, damit einzelne Änderungen klein bleiben (Größengrenze je Eintrag).
 */
/** Speicher: lokaler Eintrag nur ins Dokument, wenn er neuer ist (at) – sonst überschriebe ein Gerät, das eine neuere
 *  Fassung nicht übernommen hat (Prüfung, Grenzen, Schlüssel noch unbekannt), sie im gemeinsamen Stand mit seiner alten */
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
  // Zeit weit in der Zukunft gilt nicht (Empfänger verwerfen sie; sonst wäre der Pfad eingefroren)
  if (s.at > now + 86_400_000) return true
  // gleiche Zeit: die signierte Fassung ersetzt die unsignierte (Signieren beim Senden ändert at nicht)
  return l.at > s.at || (l.at === s.at && l.sig && !s.sig)
}

/** override: Pfad → Fingerabdruck der gemeinsamen Fassung, die dieses Gerät verworfen hat – steht genau sie noch im
 *  Dokument, gewinnt der lokale Stand (Neueres wird wieder normal verglichen) */
export function ingest(doc: Y.Doc, c: CollabContent, origin: unknown, override?: { has: (path: string, shared: unknown) => boolean }): void {
  const meta = doc.getMap<unknown>('meta')
  if (c.kind === 'store') {
    doc.transact(() => setIfChanged(meta, 'kind', 'store'), origin)
    // Nur setzen, nie wegen Fehlens löschen: Löschen ist ein Grabstein (deleted: true). Was ein Gerät nicht übernommen
    // hat (Grenzen, Prüfung, Regeln), gibt es so beim eigenen Schreiben nicht als gelöscht weiter.
    const records = doc.getMap<string>('records')
    // in Stücken, damit einzelne Änderungen klein bleiben (Größengrenze je Eintrag)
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

/** Stand des Yjs-Dokuments als Inhalt (null: noch leer oder unbekannte Art) */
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
        /* kaputter Eintrag: weglassen */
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
  // Verweise aus fremder Hand: nur gültige Pfade und Felder (Pfade werden zu Dateien im Versionsordner)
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
      /* kaputter Eintrag: weglassen */
    }
  })
  return raw
}

/**
 * Dreiwege-Zusammenführung eines Textes mit Yjs: `mine` und `theirs` gingen beide von `base` aus. Beide Änderungen
 * bleiben erhalten (für „Speichern“ eines Docs, während von anderswo schon eine neuere Fassung eingespielt wurde).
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

/** Stelle, an der beide Seiten dasselbe Board bzw. Element geändert haben (eine Fassung gewinnt als Ganzes) */
export interface MergeConflict {
  kind: 'title' | 'mode' | 'board' | 'note'
  id: string
  /** Welche Fassung gilt: die eigene oder die schon eingetroffene (eine Änderung gewinnt gegen das Löschen) */
  kept: 'mine' | 'theirs'
}

export interface DesignMerge {
  merged: DesignContent
  /** Dasselbe Stück auf beiden Seiten verschieden geändert: eine Fassung gilt als Ganzes */
  conflicts: MergeConflict[]
  /** Board-HTML, das beide Seiten geändert haben: zeichengenau zusammengeführt */
  mergedHtml: string[]
}

function changedBoth(base: string | undefined, mine: string | undefined, theirs: string | undefined): boolean {
  return mine !== base && theirs !== base && mine !== theirs
}

const byId = (items: DesignItem[]): Map<string, string> => new Map(items.map((i) => [i.id, canonical(i)]))

/**
 * Dreiwege-Zusammenführung eines Designs mit denselben Regeln wie im Abgleich (Yjs-Abbildung aus ingest/render): `mine`
 * und `theirs` gingen beide von `base` aus. Text zeichengenau, Boards und Elemente je Stück, Reihenfolge je Element.
 * Haben beide dasselbe Stück geändert, gewinnt `mine` (die eigene, später gespeicherte Änderung) als Ganzes – nur gegen
 * ein Löschen gewinnt die Änderung, egal von welcher Seite (wie Y.Map im Abgleich).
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
  // Bei gleichzeitigem Setzen desselben Schlüssels gewinnt in Yjs die höhere Kennung: die eigene Seite bekommt sie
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
