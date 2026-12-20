// Gleichzeitiges Bearbeiten von Docs und Designs (Yjs) im Abgleich: lokale Änderungen ins Yjs-Dokument übernehmen
// (Ausgang), eingetroffene Yjs-Änderungen anwenden und als neue lokale Version schreiben, Log gelegentlich verdichten.
// Netz und Verschlüsselung macht die SyncEngine; hier liegt nur der Zustand je Objekt und Doc. Format: docs/KRYPTO.md.
import { createHash, randomInt } from 'node:crypto'
import * as Y from 'yjs'
import { b64, unb64 } from '@protocol'
import type { Repo } from '../db/repo'
import { DOC_KEY_RE, listLocal, readLocal, storeRejected, storeValueHash, writeLocal, type DocKey, type WriteOpts } from './collab-local'
import { contentKey, ingest, render, type CollabContent } from './collab-model'

/** Eintrag im Änderungs-Log des Projekts (verschlossen wie jeder andere Datensatz) */
export interface CrdtRecord {
  t: 'crdt'
  v: {
    project_id: string
    doc: DocKey
    /** Yjs-Update (base64url) */
    u: string
    /** Momentaufnahme des ganzen Dokuments (Verdichten) */
    snap?: true
    /** Wer geändert hat (E-Mail, nur zur Anzeige „bearbeitet gerade“; nicht signiert) */
    by?: string
  }
}

export function isCrdtRecord(r: unknown): r is CrdtRecord {
  const x = r as CrdtRecord
  return !!x && x.t === 'crdt' && !!x.v && typeof x.v.project_id === 'string' && typeof x.v.doc === 'string' && DOC_KEY_RE.test(x.v.doc) && typeof x.v.u === 'string'
}

/** Ausgangs-Einträge bis zu dieser Größe zusammenfassen (Rohbytes; verschlossen + base64 bleibt unter der Server-Grenze) */
const MERGE_UP_TO = 1024 * 1024
/** Größer geht kein einzelner Eintrag zum Server (4 MiB je Feld, base64 und Hülle eingerechnet) */
export const MAX_UPDATE_BYTES = 2_900_000
const LOCAL = 'local'
const REMOTE = 'remote'

export interface PendingUpdate { rowid: number; doc: DocKey; update: Uint8Array }
export interface Activity { doc: DocKey; by: string | null; at: string }

export interface CollabDeps {
  repo: Repo
  dataDir: string
  overview?: WriteOpts['overview']
}

const hash = (c: CollabContent): string => createHash('sha256').update(contentKey(c)).digest('base64url')

/** Feste Yjs-Kennung fürs erste Anlegen aus einem Inhalt (gleiches Doc, gleicher Inhalt → gleiche Kennung) */
export function initClientId(key: DocKey, contentHash: string): number {
  return createHash('sha256').update(`alraune-collab-init-v1\n${key}\n${contentHash}`).digest().readUInt32BE(0) || 1
}

export class CollabSync {
  /** Ab so vielen Log-Einträgen eines Docs wird verdichtet (Tests setzen kleiner) */
  compactAfter = 200
  private docs = new Map<string, Y.Doc>()
  /** Zuletzt von anderswo eingetroffene Änderung je Doc (nur im Speicher) */
  private recent = new Map<string, Activity & { projectId: string }>()

  constructor(private deps: CollabDeps) {}

  private get db() {
    return this.deps.repo.db
  }

  private load(objectId: string, key: DocKey): Y.Doc {
    const k = `${objectId}|${key}`
    let d = this.docs.get(k)
    if (d) return d
    d = new Y.Doc()
    const row = this.db.prepare('SELECT state FROM sync_crdt WHERE object_id = ? AND doc_key = ?').get(objectId, key) as { state: Buffer } | undefined
    if (row) Y.applyUpdate(d, new Uint8Array(row.state), REMOTE)
    this.docs.set(k, d)
    return d
  }

  private has(objectId: string, key: DocKey): boolean {
    return !!this.db.prepare('SELECT 1 FROM sync_crdt WHERE object_id = ? AND doc_key = ?').get(objectId, key)
  }

  private save(objectId: string, key: DocKey, d: Y.Doc, patch: { stamp?: string; contentHash?: string; dirty?: boolean } = {}): void {
    const state = Buffer.from(Y.encodeStateAsUpdate(d))
    const cur = this.db.prepare('SELECT stamp, content_hash, dirty FROM sync_crdt WHERE object_id = ? AND doc_key = ?').get(objectId, key) as
      | { stamp: string; content_hash: string; dirty: number }
      | undefined
    this.db
      .prepare(
        'INSERT INTO sync_crdt (object_id, doc_key, state, stamp, content_hash, dirty) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(object_id, doc_key) DO UPDATE SET state = excluded.state, stamp = excluded.stamp, content_hash = excluded.content_hash, dirty = excluded.dirty'
      )
      .run(objectId, key, state, patch.stamp ?? cur?.stamp ?? '', patch.contentHash ?? cur?.content_hash ?? '', (patch.dirty ?? cur?.dirty === 1) ? 1 : 0)
  }

  /**
   * Lokale Änderungen an Docs und Designs eines Projekts ins jeweilige Yjs-Dokument übernehmen; was neu ist, kommt in den
   * Ausgang. onlyKnown: nur Docs, die schon einen Stand haben (vor dem Holen – neue Docs erst nach dem Holen anlegen,
   * damit ein schon vorhandener Stand vom Server nicht doppelt entsteht). skip: Docs, an denen dieses Konto nicht schreiben darf.
   */
  ingestProject(objectId: string, projectId: string, onlyKnown = false, skip?: { has(key: DocKey): boolean }): number {
    let n = 0
    for (const l of listLocal(this.deps.repo, this.deps.dataDir, projectId)) {
      // Nur lesen/kommentieren an diesem Artefakt (Rechte je Artefakt): lokale Änderungen gehen nicht in den Ausgang
      if (skip?.has(l.key)) continue
      const st = this.db.prepare('SELECT stamp, content_hash FROM sync_crdt WHERE object_id = ? AND doc_key = ?').get(objectId, l.key) as { stamp: string; content_hash: string } | undefined
      // Speicher einer Seite (store:/storeadmin:) legen alle Geräte unabhängig an: vor dem Holen schon übernehmen, sonst
      // überschriebe der erste eingetroffene Stand die lokalen Einträge
      if (!st && onlyKnown && !/^store(admin)?:/.test(l.key)) continue
      if (st && st.stamp === l.stamp) continue
      const c = readLocal(this.deps.repo, this.deps.dataDir, l.key, projectId)
      if (!c) continue
      const h = hash(c)
      const d = this.load(objectId, l.key)
      if (st && st.content_hash === h) {
        this.save(objectId, l.key, d, { stamp: l.stamp })
        continue
      }
      const updates: Uint8Array[] = []
      const onUpdate = (u: Uint8Array, origin: unknown) => {
        if (origin === LOCAL) updates.push(u)
      }
      // Erstes Anlegen: Kennung aus Doc und Inhalt. Legen zwei Geräte denselben Inhalt unabhängig an (z. B. nach einer
      // Übergabe), entstehen dieselben Yjs-Elemente – beim Zusammenführen doppelt sich nichts. Danach wieder zufällig.
      const fresh = !st && d.store.clients.size === 0
      if (fresh) d.clientID = initClientId(l.key, h)
      d.on('update', onUpdate)
      try {
        const rejected = c.kind === 'store' ? storeRejected(this.deps.repo, l.key) : null
        ingest(d, c, LOCAL, rejected ? { has: (p, shared) => typeof shared === 'string' && rejected.get(p) === storeValueHash(shared) } : undefined)
      } finally {
        d.off('update', onUpdate)
        if (fresh) d.clientID = randomInt(1, 0xffffffff)
      }
      this.enqueue(objectId, l.key, updates)
      this.save(objectId, l.key, d, { stamp: l.stamp, contentHash: h })
      n += updates.length
    }
    return n
  }

  /** Kleine Änderungen zusammenfassen, große einzeln lassen */
  private enqueue(objectId: string, key: DocKey, updates: Uint8Array[]): void {
    const ins = this.db.prepare('INSERT INTO sync_crdt_outbox (object_id, doc_key, body) VALUES (?, ?, ?)')
    let batch: Uint8Array[] = []
    let size = 0
    const flush = () => {
      if (!batch.length) return
      ins.run(objectId, key, Buffer.from(batch.length === 1 ? batch[0] : Y.mergeUpdates(batch)))
      batch = []
      size = 0
    }
    for (const u of updates) {
      if (size + u.length > MERGE_UP_TO) flush()
      batch.push(u)
      size += u.length
    }
    flush()
  }

  /** Ganzen Stand jedes Docs/Designs neu in den Ausgang (nach frischem Inhalts-Schlüssel: alte Einträge liest sonst niemand) */
  reseed(objectId: string): void {
    const keys = this.db.prepare('SELECT doc_key FROM sync_crdt WHERE object_id = ?').all(objectId) as { doc_key: DocKey }[]
    for (const { doc_key } of keys) this.enqueue(objectId, doc_key, [Y.encodeStateAsUpdate(this.load(objectId, doc_key))])
  }

  outbox(objectId: string): PendingUpdate[] {
    return (this.db.prepare('SELECT id, doc_key, body FROM sync_crdt_outbox WHERE object_id = ? ORDER BY id').all(objectId) as { id: number; doc_key: DocKey; body: Buffer }[]).map((r) => ({
      rowid: r.id,
      doc: r.doc_key,
      update: new Uint8Array(r.body)
    }))
  }

  /** Hochgeladen: aus dem Ausgang nehmen und als Bestandteil des Stands merken */
  sent(objectId: string, items: { rowid: number; doc: DocKey; entryId: string; seq: number }[]): void {
    const del = this.db.prepare('DELETE FROM sync_crdt_outbox WHERE id = ?')
    const add = this.db.prepare('INSERT OR REPLACE INTO sync_crdt_entries (object_id, doc_key, entry_id, seq) VALUES (?, ?, ?, ?)')
    this.db.transaction(() => {
      for (const i of items) {
        del.run(i.rowid)
        add.run(objectId, i.doc, i.entryId, i.seq)
      }
    })()
  }

  /** Zu großer Eintrag (geht nie durch): verwerfen, damit der Rest nicht dahinter hängen bleibt */
  drop(rowid: number): void {
    this.db.prepare('DELETE FROM sync_crdt_outbox WHERE id = ?').run(rowid)
  }

  /**
   * Eingetroffene Yjs-Änderung anwenden (noch nicht lokal schreiben: materialize). false: unbrauchbar (kaputt, fremdes
   * Projekt). Eine Momentaufnahme von anderswo ersetzt die Einträge davor in der eigenen Liste fürs Verdichten.
   */
  receive(objectId: string, projectId: string, e: { id: string; seq: number }, rec: CrdtRecord, fromOther: boolean): boolean {
    if (rec.v.project_id !== projectId) return false
    let update: Uint8Array
    try {
      update = unb64(rec.v.u)
    } catch {
      return false
    }
    const d = this.load(objectId, rec.v.doc)
    try {
      Y.applyUpdate(d, update, REMOTE)
    } catch (x) {
      console.warn('[sync] Yjs-Änderung nicht anwendbar:', x instanceof Error ? x.message : x)
      this.docs.delete(`${objectId}|${rec.v.doc}`)
      return false
    }
    this.save(objectId, rec.v.doc, d, { dirty: true })
    if (rec.v.snap) this.db.prepare('DELETE FROM sync_crdt_entries WHERE object_id = ? AND doc_key = ? AND seq < ?').run(objectId, rec.v.doc, e.seq)
    this.db.prepare('INSERT OR REPLACE INTO sync_crdt_entries (object_id, doc_key, entry_id, seq) VALUES (?, ?, ?, ?)').run(objectId, rec.v.doc, e.id, e.seq)
    if (fromOther && !rec.v.snap) this.recent.set(`${objectId}|${rec.v.doc}`, { doc: rec.v.doc, by: typeof rec.v.by === 'string' ? rec.v.by.slice(0, 200) : null, at: new Date().toISOString(), projectId })
    return true
  }

  /** Liegt ein eingetroffener, noch nicht geschriebener Speicher-Stand einer Live-Seite vor? */
  hasDirtyStore(objectId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM sync_crdt WHERE object_id = ? AND dirty = 1 AND (doc_key LIKE 'store:%' OR doc_key LIKE 'storeadmin:%')").get(objectId)
  }

  /** Geänderte Stände lokal als neue Version schreiben. Liefert die betroffenen Projekte. */
  materialize(objectId: string, projectId: string, storeCheck?: WriteOpts['storeCheck']): boolean {
    const rows = this.db.prepare('SELECT doc_key FROM sync_crdt WHERE object_id = ? AND dirty = 1').all(objectId) as { doc_key: DocKey }[]
    let changed = false
    for (const { doc_key: key } of rows) {
      const d = this.load(objectId, key)
      const c = render(d)
      if (!c) continue
      const before = readLocal(this.deps.repo, this.deps.dataDir, key, projectId)
      let ok = true
      if (!before || hash(before) !== hash(c)) {
        try {
          ok = writeLocal(this.deps.repo, this.deps.dataDir, key, projectId, c, { overview: this.deps.overview, storeCheck })
        } catch (x) {
          console.warn('[sync] Gemeinsamer Stand nicht geschrieben:', x instanceof Error ? x.message : x)
          ok = false
        }
        if (ok) changed = true
      }
      // Projekt fehlt noch oder ID gehört hier zu etwas anderem: bleibt „dirty“ und wird beim nächsten Mal wieder versucht
      if (!ok) continue
      const now = readLocal(this.deps.repo, this.deps.dataDir, key, projectId)
      const stamp = listLocal(this.deps.repo, this.deps.dataDir, projectId).find((l) => l.key === key)?.stamp ?? ''
      this.save(objectId, key, d, { dirty: false, stamp, contentHash: now ? hash(now) : '' })
    }
    return changed
  }

  /** Docs mit genug Einträgen fürs Verdichten (und ohne offenen Ausgang): Momentaufnahme und die zu löschenden Kennungen */
  compactable(objectId: string, max: number): { doc: DocKey; snapshot: Uint8Array; remove: string[] }[] {
    const rows = this.db
      .prepare('SELECT doc_key, COUNT(*) AS n FROM sync_crdt_entries WHERE object_id = ? GROUP BY doc_key HAVING n >= ?')
      .all(objectId, this.compactAfter) as { doc_key: DocKey; n: number }[]
    const out: { doc: DocKey; snapshot: Uint8Array; remove: string[] }[] = []
    for (const r of rows) {
      if (this.db.prepare('SELECT 1 FROM sync_crdt_outbox WHERE object_id = ? AND doc_key = ?').get(objectId, r.doc_key)) continue
      if (!this.has(objectId, r.doc_key)) continue
      const remove = (this.db.prepare('SELECT entry_id FROM sync_crdt_entries WHERE object_id = ? AND doc_key = ? ORDER BY seq LIMIT ?').all(objectId, r.doc_key, max) as { entry_id: string }[]).map(
        (x) => x.entry_id
      )
      out.push({ doc: r.doc_key, snapshot: Y.encodeStateAsUpdate(this.load(objectId, r.doc_key)), remove })
    }
    return out
  }

  /** Verdichtet: die gelöschten Einträge vergessen, die Momentaufnahme merken */
  compacted(objectId: string, doc: DocKey, removed: string[], snapshot: { entryId: string; seq: number }): void {
    const del = this.db.prepare('DELETE FROM sync_crdt_entries WHERE object_id = ? AND entry_id = ?')
    this.db.transaction(() => {
      for (const id of removed) del.run(objectId, id)
      this.db.prepare('INSERT OR REPLACE INTO sync_crdt_entries (object_id, doc_key, entry_id, seq) VALUES (?, ?, ?, ?)').run(objectId, doc, snapshot.entryId, snapshot.seq)
    })()
  }

  /** Wer in den letzten Minuten anderswo an Docs/Designs dieses Projekts geändert hat */
  activity(projectId: string, withinMs = 120_000): Activity[] {
    const since = new Date(Date.now() - withinMs).toISOString()
    return [...this.recent.values()].filter((a) => a.projectId === projectId && a.at >= since).map(({ doc, by, at }) => ({ doc, by, at }))
  }

  /** Zuordnung gelöst (Verlassen, Abmelden): Stand dieses Objekts vergessen; lokale Docs und Designs bleiben */
  forget(objectId?: string): void {
    for (const t of ['sync_crdt', 'sync_crdt_outbox', 'sync_crdt_entries']) {
      if (objectId) this.db.prepare(`DELETE FROM ${t} WHERE object_id = ?`).run(objectId)
      else this.db.prepare(`DELETE FROM ${t}`).run()
    }
    for (const [k, d] of this.docs) {
      if (objectId && !k.startsWith(`${objectId}|`)) continue
      d.destroy()
      this.docs.delete(k)
    }
    if (!objectId) this.recent.clear()
  }

  /** base64url eines Updates (für den Datensatz) */
  static encode(u: Uint8Array): string {
    return b64(u)
  }
}
