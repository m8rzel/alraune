// Concurrent editing of docs and designs (Yjs) in the sync: take local changes into the Yjs document
// (outbox), apply arriving Yjs changes and write them as a new local version, occasionally compact the log.
// Network and encryption are done by the SyncEngine; here lies only the state per object and doc. Format: docs/CRYPTO.md.
import { createHash, randomInt } from 'node:crypto'
import * as Y from 'yjs'
import { b64, unb64 } from '@protocol'
import type { Repo } from '../db/repo'
import { DOC_KEY_RE, listLocal, readLocal, storeRejected, storeValueHash, writeLocal, type DocKey, type WriteOpts } from './collab-local'
import { contentKey, ingest, render, type CollabContent } from './collab-model'

/** Entry in the project's change log (sealed like any other record) */
export interface CrdtRecord {
  t: 'crdt'
  v: {
    project_id: string
    doc: DocKey
    /** Yjs update (base64url) */
    u: string
    /** Snapshot of the whole document (compaction) */
    snap?: true
    /** Who changed it (email, only for the "currently editing" display; not signed) */
    by?: string
  }
}

export function isCrdtRecord(r: unknown): r is CrdtRecord {
  const x = r as CrdtRecord
  return !!x && x.t === 'crdt' && !!x.v && typeof x.v.project_id === 'string' && typeof x.v.doc === 'string' && DOC_KEY_RE.test(x.v.doc) && typeof x.v.u === 'string'
}

/** Combine outbox entries up to this size (raw bytes; sealed + base64 stays below the server limit) */
const MERGE_UP_TO = 1024 * 1024
/** No single entry larger than this goes to the server (4 MiB per field, base64 and envelope included) */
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

/** Fixed Yjs ID for the first creation from a content (same doc, same content → same ID) */
export function initClientId(key: DocKey, contentHash: string): number {
  return createHash('sha256').update(`alraune-collab-init-v1\n${key}\n${contentHash}`).digest().readUInt32BE(0) || 1
}

export class CollabSync {
  /** Compaction starts at this many log entries of a doc (tests set it smaller) */
  compactAfter = 200
  private docs = new Map<string, Y.Doc>()
  /** Last change that arrived from elsewhere per doc (in memory only) */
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
   * Take local changes to a project's docs and designs into the respective Yjs document; what is new goes into the
   * outbox. onlyKnown: only docs that already have a state (before fetching – create new docs only after fetching,
   * so a state already present on the server does not arise twice). skip: docs this account may not write to.
   */
  ingestProject(objectId: string, projectId: string, onlyKnown = false, skip?: { has(key: DocKey): boolean }): number {
    let n = 0
    for (const l of listLocal(this.deps.repo, this.deps.dataDir, projectId)) {
      // Only read/comment on this artifact (per-artifact permissions): local changes do not go into the outbox
      if (skip?.has(l.key)) continue
      const st = this.db.prepare('SELECT stamp, content_hash FROM sync_crdt WHERE object_id = ? AND doc_key = ?').get(objectId, l.key) as { stamp: string; content_hash: string } | undefined
      // A page's store (store:/storeadmin:) is created by all devices independently: take it over before fetching, otherwise
      // the first arriving state would overwrite the local entries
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
      // First creation: ID from doc and content. If two devices create the same content independently (e.g. after a
      // handover), the same Yjs elements arise – nothing gets duplicated when merging. Random again afterwards.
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

  /** Combine small changes, leave large ones separate */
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

  /** Put the whole state of every doc/design into the outbox again (after a fresh content key: otherwise nobody can read old entries) */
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

  /** Uploaded: remove from the outbox and remember as part of the state */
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

  /** Entry too large (never gets through): discard so the rest does not get stuck behind it */
  drop(rowid: number): void {
    this.db.prepare('DELETE FROM sync_crdt_outbox WHERE id = ?').run(rowid)
  }

  /**
   * Apply an arriving Yjs change (do not write locally yet: materialize). false: unusable (broken, foreign
   * project). A snapshot from elsewhere replaces the entries before it in the own list for compaction.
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
      console.warn('[sync] Yjs update could not be applied:', x instanceof Error ? x.message : x)
      this.docs.delete(`${objectId}|${rec.v.doc}`)
      return false
    }
    this.save(objectId, rec.v.doc, d, { dirty: true })
    if (rec.v.snap) this.db.prepare('DELETE FROM sync_crdt_entries WHERE object_id = ? AND doc_key = ? AND seq < ?').run(objectId, rec.v.doc, e.seq)
    this.db.prepare('INSERT OR REPLACE INTO sync_crdt_entries (object_id, doc_key, entry_id, seq) VALUES (?, ?, ?, ?)').run(objectId, rec.v.doc, e.id, e.seq)
    if (fromOther && !rec.v.snap) this.recent.set(`${objectId}|${rec.v.doc}`, { doc: rec.v.doc, by: typeof rec.v.by === 'string' ? rec.v.by.slice(0, 200) : null, at: new Date().toISOString(), projectId })
    return true
  }

  /** Is there an arrived, not yet written store state of a live page? */
  hasDirtyStore(objectId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM sync_crdt WHERE object_id = ? AND dirty = 1 AND (doc_key LIKE 'store:%' OR doc_key LIKE 'storeadmin:%')").get(objectId)
  }

  /** Write changed states locally as a new version. Returns the affected projects. */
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
          console.warn('[sync] Shared state not written:', x instanceof Error ? x.message : x)
          ok = false
        }
        if (ok) changed = true
      }
      // Project still missing or the ID belongs to something else here: stays "dirty" and is retried next time
      if (!ok) continue
      const now = readLocal(this.deps.repo, this.deps.dataDir, key, projectId)
      const stamp = listLocal(this.deps.repo, this.deps.dataDir, projectId).find((l) => l.key === key)?.stamp ?? ''
      this.save(objectId, key, d, { dirty: false, stamp, contentHash: now ? hash(now) : '' })
    }
    return changed
  }

  /** Docs with enough entries for compaction (and without open outbox): snapshot and the IDs to delete */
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

  /** Compacted: forget the deleted entries, remember the snapshot */
  compacted(objectId: string, doc: DocKey, removed: string[], snapshot: { entryId: string; seq: number }): void {
    const del = this.db.prepare('DELETE FROM sync_crdt_entries WHERE object_id = ? AND entry_id = ?')
    this.db.transaction(() => {
      for (const id of removed) del.run(objectId, id)
      this.db.prepare('INSERT OR REPLACE INTO sync_crdt_entries (object_id, doc_key, entry_id, seq) VALUES (?, ?, ?, ?)').run(objectId, doc, snapshot.entryId, snapshot.seq)
    })()
  }

  /** Who changed docs/designs of this project elsewhere in the last few minutes */
  activity(projectId: string, withinMs = 120_000): Activity[] {
    const since = new Date(Date.now() - withinMs).toISOString()
    return [...this.recent.values()].filter((a) => a.projectId === projectId && a.at >= since).map(({ doc, by, at }) => ({ doc, by, at }))
  }

  /** Mapping dissolved (leaving, signing out): forget this object's state; local docs and designs remain */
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

  /** base64url of an update (for the record) */
  static encode(u: Uint8Array): string {
    return b64(u)
  }
}
