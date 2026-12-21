// Kommentare an Docs, Designs, Whiteboards und einfachen Seiten (HTML, Markdown, PDF) im Abgleich: lokale Kommentare (hub_doc_comments, hub_artifact_comments)
// als Datensätze einsammeln, Autor stempeln und signieren, eingetroffene prüfen und übernehmen. Reine Datenbank-Logik ohne
// Netz; Kennung, Marke und Server-Regeln: packages/protocol/src/wire-share.ts (COMMENT_ENTRY_PREFIX), Format docs/CRYPTO.md.
//
// Drei Arten, jede mit eigener Kennung im Log (recordId = `<t>:<kommentar-id>`):
//   comment        – Text, Stelle, Antwort-auf, Autor; ändern darf nur der Autor (Signatur des Autors)
//   comment-state  – erledigt/offen samt Notiz; setzen darf jeder, der kommentieren darf (signiert von dem, der es setzt)
//   comment-del    – Löschvermerk; vom Autor oder einem Besitzer/Admin des Bereichs (signiert)
// In geteilten Bereichen gilt ein Eintrag nur mit gültiger Signatur eines bekannten Mitglieds; im privaten Bereich (eigene
// Geräte) gibt es keinen Autor. Gesammelte, noch nicht gesendete Kommentare (draft) gehen nicht mit.
import type { Sodium } from '@protocol'
import { b64, unb64, utf8 } from '@protocol'
import type { Repo } from '../db/repo'
import { DOC_KEY_RE, type DocKey } from './collab-local'
import { t } from '@shared/i18n'

export interface CommentPinRecord { board: string; x: number; y: number; anchor: string | null; target: string | null }

export interface CommentRecordV {
  id: string
  project_id: string
  doc: DocKey
  parent_id: string | null
  /** Antwort der Harness (über design_reply_comment) auf dem Gerät des Autors */
  kind: 'user' | 'harness'
  body: string
  version: number
  /** Docs: zitierte Textstelle */
  quote: string
  /** Designs: Stelle im Board */
  pin: CommentPinRecord | null
  created_at: string
  edited_at: string | null
  author: string
  author_email: string
  sig: string
}
export interface CommentStateV { id: string; project_id: string; doc: DocKey; resolved: boolean; resolution: string | null; by: string; sig: string }
export interface CommentDelV { id: string; project_id: string; doc: DocKey; deleted_at: string; by: string; sig: string }

export type CommentSyncRecord = ({ t: 'comment'; v: CommentRecordV } | { t: 'comment-state'; v: CommentStateV } | { t: 'comment-del'; v: CommentDelV }) & { at?: string }

export const COMMENT_TYPES = new Set(['comment', 'comment-state', 'comment-del'])
export const isCommentType = (t: unknown): t is CommentSyncRecord['t'] => typeof t === 'string' && COMMENT_TYPES.has(t)

const MAX_BODY = 4000
const MAX_QUOTE = 2000
const MAX_RESOLUTION = 2000
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/
const ACCOUNT_RE = /^[A-Za-z0-9_:-]{1,160}$/
const SIG_PREFIX = 'alraune-comment-v1\n'

type Row = Record<string, any>

// ---------- Kanonische Form und Signatur ----------

/** Feste Feldreihenfolge, nur bekannte Felder – Grundlage für Prüfsumme und Signatur (Fremdfelder fallen weg) */
export function canonical(r: CommentSyncRecord): CommentSyncRecord {
  const at = r.at !== undefined ? { at: r.at } : {}
  if (r.t === 'comment') {
    const v = r.v
    const pin = v.pin ? { board: String(v.pin.board), x: Number(v.pin.x), y: Number(v.pin.y), anchor: v.pin.anchor ?? null, target: v.pin.target ?? null } : null
    return {
      t: 'comment',
      v: {
        id: v.id, project_id: v.project_id, doc: v.doc, parent_id: v.parent_id ?? null, kind: v.kind === 'harness' ? 'harness' : 'user', body: v.body,
        version: v.version, quote: v.quote ?? '', pin, created_at: v.created_at, edited_at: v.edited_at ?? null, author: v.author ?? '', author_email: v.author_email ?? '', sig: v.sig ?? ''
      },
      ...at
    }
  }
  if (r.t === 'comment-state') {
    const v = r.v
    return { t: 'comment-state', v: { id: v.id, project_id: v.project_id, doc: v.doc, resolved: v.resolved === true, resolution: v.resolution ?? null, by: v.by ?? '', sig: v.sig ?? '' }, ...at }
  }
  const v = r.v
  return { t: 'comment-del', v: { id: v.id, project_id: v.project_id, doc: v.doc, deleted_at: v.deleted_at, by: v.by ?? '', sig: v.sig ?? '' }, ...at }
}

/** Wer signiert: Autor (comment) bzw. wer den Status/Löschvermerk gesetzt hat */
export const signerOf = (r: CommentSyncRecord): string => (r.t === 'comment' ? r.v.author : r.v.by)

/** Signierte Bytes: Präfix, Art, Signierer, BLAKE2b-256 über die kanonische Fassung ohne Signatur */
export function commentSigBytes(s: Sodium, r: CommentSyncRecord): Uint8Array {
  const c = canonical(r)
  const { sig: _sig, ...rest } = c.v as unknown as Record<string, unknown>
  void _sig
  const head = utf8(`${SIG_PREFIX}${c.t}\n${signerOf(c)}\n`)
  const hash = s.crypto_generichash(32, utf8(JSON.stringify(rest)), null)
  const out = new Uint8Array(head.length + hash.length)
  out.set(head, 0)
  out.set(hash, head.length)
  return out
}

export interface CommentSigner {
  account: string
  email: string
  sign(r: CommentSyncRecord): string
}

export function commentSigner(s: Sodium, account: string, email: string, signSecret: Uint8Array): CommentSigner {
  return { account, email, sign: (r) => b64(s.crypto_sign_detached(commentSigBytes(s, r), signSecret)) }
}

export function verifyCommentSig(s: Sodium, signPublic: Uint8Array, r: CommentSyncRecord): boolean {
  const sig = r.v.sig
  if (typeof sig !== 'string' || !sig) return false
  try {
    return s.crypto_sign_verify_detached(unb64(sig), commentSigBytes(s, r), signPublic)
  } catch {
    return false
  }
}

// ---------- Form prüfen ----------

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const optStr = (v: unknown, max: number): boolean => v === null || v === undefined || str(v, max)

/** Formprüfung eines eingetroffenen Datensatzes (Inhalt ist verschlüsselt geprüft, aber von einem Mitglied frei wählbar) */
export function wellFormed(r: unknown): r is CommentSyncRecord {
  const x = r as CommentSyncRecord
  if (!x || typeof x !== 'object' || !isCommentType(x.t) || !x.v || typeof x.v !== 'object') return false
  const v = x.v as unknown as Row
  if (!str(v.id, 80) || !ID_RE.test(v.id) || !str(v.project_id, 80) || !str(v.doc, 90) || !DOC_KEY_RE.test(v.doc) || !/^(doc|design):/.test(v.doc)) return false // Kommentare nur an Docs/Designs, nie am Speicher einer Seite
  if (x.t === 'comment') {
    if (!str(v.body, MAX_BODY) || !v.body.trim() || !Number.isSafeInteger(v.version) || !str(v.created_at, 40) || !optStr(v.edited_at, 40)) return false
    if (v.parent_id !== null && v.parent_id !== undefined && (!str(v.parent_id, 80) || !ID_RE.test(v.parent_id))) return false
    if (!optStr(v.quote, MAX_QUOTE) || !optStr(v.author, 160) || !optStr(v.author_email, 320) || !optStr(v.sig, 200)) return false
    if (v.pin !== null && v.pin !== undefined) {
      const p = v.pin as Row
      if (!p || typeof p !== 'object' || !str(p.board, 80) || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !optStr(p.anchor, 160) || !optStr(p.target, 200)) return false
    }
    return true
  }
  if (x.t === 'comment-state') return typeof v.resolved === 'boolean' && optStr(v.resolution, MAX_RESOLUTION) && optStr(v.by, 160) && optStr(v.sig, 200)
  return str(v.deleted_at, 40) && optStr(v.by, 160) && optStr(v.sig, 200)
}

// ---------- Lokale Tabellen ----------

interface Target { table: 'hub_doc_comments' | 'hub_artifact_comments'; parentCol: 'doc_id' | 'artifact_id' }
const targetOf = (doc: DocKey): Target => (doc.startsWith('doc:') ? { table: 'hub_doc_comments', parentCol: 'doc_id' } : { table: 'hub_artifact_comments', parentCol: 'artifact_id' })
const idOf = (doc: DocKey): string => doc.slice(doc.indexOf(':') + 1)

/**
 * Artefakte, deren Kommentare mitgehen: HTML, Markdown und von den Dateien nur PDFs (nur die gleicht pageSource ab –
 * Kommentare an Bildern o. ä. warteten beim Empfänger sonst ewig auf ein Artefakt, das nie kommt)
 */
const SYNCED_KINDS = "(kind IN ('html', 'markdown') OR (kind = 'file' AND lower(path) LIKE '%.pdf'))"

/** Gibt es das Doc/Design/die Seite in diesem Projekt (sonst kommt es noch – Kommentar wartet) */
export function docExists(repo: Repo, projectId: string, doc: DocKey): boolean {
  const id = idOf(doc)
  if (doc.startsWith('doc:')) return !!repo.db.prepare('SELECT 1 FROM hub_docs WHERE id = ? AND project_id = ?').get(id, projectId)
  // Designs, Whiteboards und einfache Seiten (HTML, Markdown, PDF) – alle unter design:<artefakt-id>
  return !!repo.db.prepare(`SELECT 1 FROM artifacts WHERE id = ? AND project_id = ? AND ${SYNCED_KINDS}`).get(id, projectId)
}

/** Kommentar suchen (beide Tabellen); doc = zugehöriges Doc/Design */
export function findComment(repo: Repo, id: string): (Row & { doc: DocKey; project_id: string; table: Target['table'] }) | null {
  const d = repo.db.prepare('SELECT c.*, d.project_id AS project_id FROM hub_doc_comments c JOIN hub_docs d ON d.id = c.doc_id WHERE c.id = ?').get(id) as Row | undefined
  if (d) return { ...d, project_id: String(d.project_id), doc: `doc:${d.doc_id}` as DocKey, table: 'hub_doc_comments' }
  const a = repo.db.prepare('SELECT c.*, a.project_id AS project_id FROM hub_artifact_comments c JOIN artifacts a ON a.id = c.artifact_id WHERE c.id = ?').get(id) as Row | undefined
  if (a) return { ...a, project_id: String(a.project_id), doc: `design:${a.artifact_id}` as DocKey, table: 'hub_artifact_comments' }
  return null
}

const pinOf = (r: Row): CommentPinRecord | null =>
  r.board_id ? { board: String(r.board_id), x: Number(r.x ?? 0), y: Number(r.y ?? 0), anchor: r.anchor ?? null, target: r.target ?? null } : null

function commentFromRow(r: Row, projectId: string, doc: DocKey): CommentSyncRecord {
  return canonical({
    t: 'comment',
    v: {
      id: r.id, project_id: projectId, doc, parent_id: r.parent_id ?? null, kind: r.author === 'harness' ? 'harness' : 'user', body: r.body, version: r.version,
      quote: r.quote ?? '', pin: doc.startsWith('design:') ? pinOf(r) : null, created_at: r.created_at, edited_at: r.edited_at ?? null,
      author: r.author_account ?? '', author_email: r.author_email ?? '', sig: r.author_sig ?? ''
    }
  })
}

function stateFromRow(r: Row, projectId: string, doc: DocKey): CommentSyncRecord {
  const resolved = doc.startsWith('doc:') ? !!r.resolved : !!r.resolved_at
  return canonical({ t: 'comment-state', v: { id: r.id, project_id: projectId, doc, resolved, resolution: doc.startsWith('doc:') ? null : (r.resolution ?? null), by: r.state_by ?? '', sig: r.state_sig ?? '' } })
}

function delFromRow(r: Row): CommentSyncRecord {
  return canonical({ t: 'comment-del', v: { id: r.id, project_id: r.project_id, doc: r.doc_key, deleted_at: r.deleted_at, by: r.by_account ?? '', sig: r.sig ?? '' } })
}

/** Lokale Zeilen aller Kommentare eines Projekts (ohne gesammelte Entwürfe), mit Doc-Schlüssel */
function rowsOf(repo: Repo, projectId: string): { r: Row; doc: DocKey }[] {
  const out: { r: Row; doc: DocKey }[] = []
  const docs = repo.db.prepare('SELECT c.* FROM hub_doc_comments c JOIN hub_docs d ON d.id = c.doc_id WHERE d.project_id = ? ORDER BY c.created_at, c.id').all(projectId) as Row[]
  for (const r of docs) if (DOC_KEY_RE.test(`doc:${r.doc_id}`)) out.push({ r, doc: `doc:${r.doc_id}` as DocKey })
  const arts = repo.db
    .prepare(`SELECT c.* FROM hub_artifact_comments c JOIN artifacts a ON a.id = c.artifact_id WHERE a.project_id = ? AND ${SYNCED_KINDS.replace(/\b(kind|path)\b/g, 'a.$1')} AND c.draft = 0 ORDER BY c.created_at, c.id`)
    .all(projectId) as Row[]
  for (const r of arts) if (DOC_KEY_RE.test(`design:${r.artifact_id}`)) out.push({ r, doc: `design:${r.artifact_id}` as DocKey })
  return out
}

/**
 * Alle Kommentar-Datensätze eines Projekts in ihrer jetzigen Fassung. isSynced: nur Docs/Designs, die auch abgeglichen
 * werden (Designs: nur echte Designs mit design.json – der Aufrufer filtert über die Liste der Docs).
 */
export function collectComments(repo: Repo, projectId: string, docs?: Set<DocKey>): CommentSyncRecord[] {
  const out: CommentSyncRecord[] = []
  const states: CommentSyncRecord[] = []
  for (const { r, doc } of rowsOf(repo, projectId)) {
    if (docs && !docs.has(doc)) continue
    out.push(commentFromRow(r, projectId, doc))
    if (r.state_at) states.push(stateFromRow(r, projectId, doc))
  }
  out.push(...states)
  for (const t of repo.db.prepare('SELECT * FROM hub_comment_tombstones WHERE project_id = ? ORDER BY deleted_at').all(projectId) as Row[]) {
    if (!DOC_KEY_RE.test(t.doc_key) || (docs && !docs.has(t.doc_key as DocKey))) continue
    out.push(delFromRow(t))
  }
  return out
}

/** Jetzige lokale Fassung desselben Datensatzes (null: gibt es hier nicht) */
export function localComment(repo: Repo, r: CommentSyncRecord): CommentSyncRecord | null {
  if (r.t === 'comment-del') {
    const t = repo.db.prepare('SELECT * FROM hub_comment_tombstones WHERE id = ?').get(r.v.id) as Row | undefined
    return t ? delFromRow(t) : null
  }
  const c = findComment(repo, r.v.id)
  if (!c || c.draft === 1) return null
  if (r.t === 'comment') return commentFromRow(c, c.project_id, c.doc)
  return c.state_at ? stateFromRow(c, c.project_id, c.doc) : null
}

/**
 * Geteilte Bereiche: eigene Kommentare tragen Konto, E-Mail und Signatur. Ohne Autor = hier entstanden (oder von eigenen
 * Geräten im privaten Bereich) → eigenes Konto. Eigene mit fehlender Signatur (lokal bearbeitet) werden neu signiert.
 * Status und Löschvermerke ohne Signatur (lokal gesetzt) signiert, wer sie gesetzt hat – dieses Konto.
 * Fremde Kommentare werden nie neu signiert.
 */
export function stampComments(repo: Repo, projectId: string, signer: CommentSigner): number {
  let n = 0
  for (const { r, doc } of rowsOf(repo, projectId)) {
    const { table } = targetOf(doc)
    const mine = !r.author_account || r.author_account === signer.account
    if (mine && (!r.author_account || !r.author_sig)) {
      const rec = commentFromRow({ ...r, author_account: signer.account, author_email: r.author_account ? (r.author_email ?? signer.email) : signer.email, author_sig: '' }, projectId, doc)
      repo.db.prepare(`UPDATE ${table} SET author_account = ?, author_email = ?, author_sig = ? WHERE id = ?`).run(signer.account, (rec.v as CommentRecordV).author_email, signer.sign(rec), r.id)
      n++
    }
    if (r.state_at && !r.state_sig) {
      const rec = stateFromRow({ ...r, state_by: signer.account, state_sig: '' }, projectId, doc)
      repo.db.prepare(`UPDATE ${table} SET state_by = ?, state_sig = ? WHERE id = ?`).run(signer.account, signer.sign(rec), r.id)
      n++
    }
  }
  for (const t of repo.db.prepare('SELECT * FROM hub_comment_tombstones WHERE project_id = ? AND (sig IS NULL OR sig = \'\')').all(projectId) as Row[]) {
    const rec = delFromRow({ ...t, by_account: signer.account, sig: '' })
    repo.db.prepare('UPDATE hub_comment_tombstones SET by_account = ?, sig = ? WHERE id = ?').run(signer.account, signer.sign(rec), t.id)
    n++
  }
  return n
}

// ---------- Übernehmen ----------

export interface CommentApplyCtx {
  /** Geteilter Bereich: Autor und Signatur prüfen (privat: eigene Geräte, kein Autor) */
  shared: boolean
  /** Signaturschlüssel eines Mitglieds (null: unbekannt → Eintrag gilt nicht) */
  keyOf(account: string): Uint8Array | null
  /** Besitzer/Admin des Bereichs (darf fremde Kommentare löschen) */
  isModerator(account: string): boolean
  verify(key: Uint8Array, r: CommentSyncRecord): boolean
}

/** unknownSigner: geparkt, weil der Signierer (noch) unbekannt ist – getrennt und knapper begrenzt aufheben */
export type CommentApplyResult = { changed: boolean; orphan?: true; unknownSigner?: true; rejected?: string }

const reject = (why: string): CommentApplyResult => ({ changed: false, rejected: why })

/**
 * Signatur eines geteilten Eintrags prüfen. 'unknown': Schlüssel des Signierers hier (noch) nicht bekannt – etwa Mitgliederliste
 * nicht erreichbar oder als Gast nicht vollständig: nicht verwerfen, sondern später erneut versuchen.
 */
function signedOk(ctx: CommentApplyCtx, r: CommentSyncRecord): boolean | 'unknown' {
  if (!ctx.shared) return true
  const who = signerOf(r)
  if (!who || !ACCOUNT_RE.test(who)) return false
  const key = ctx.keyOf(who)
  if (!key) return 'unknown'
  return ctx.verify(key, r)
}

/**
 * Eingetroffenen Kommentar-Datensatz übernehmen. Die Marke der Eintrags-Kennung prüft der Aufrufer (muss zu r.v.doc
 * passen). orphan: Doc/Design oder Kommentar ist hier noch nicht da – später noch einmal versuchen.
 */
export function applyComment(repo: Repo, projectId: string, raw: CommentSyncRecord, ctx: CommentApplyCtx): CommentApplyResult {
  if (!wellFormed(raw)) return reject('malformed')
  const r = canonical(raw)
  if (r.v.project_id !== projectId) return reject('project')
  const signed = signedOk(ctx, r)
  if (signed === 'unknown') return { changed: false, orphan: true, unknownSigner: true }
  if (!signed) return reject('signature')
  const db = repo.db
  const { table, parentCol } = targetOf(r.v.doc)
  const targetId = idOf(r.v.doc)
  const tomb = db.prepare('SELECT * FROM hub_comment_tombstones WHERE id = ?').get(r.v.id) as Row | undefined
  const cur = findComment(repo, r.v.id)
  if (cur && (cur.doc !== r.v.doc || cur.project_id !== projectId)) return reject('id belongs to another artifact')
  if (tomb && tomb.doc_key !== r.v.doc) return reject('id belongs to another artifact')

  if (r.t === 'comment-del') {
    if (tomb) return { changed: false }
    if (ctx.shared) {
      const author = cur ? (cur.author_account ?? '') : null
      // Unbekannter Kommentar: nur Besitzer/Admin (sonst warten, bis der Kommentar selbst da ist)
      if (author === null && !ctx.isModerator(r.v.by)) return { changed: false, orphan: true }
      if (author !== null && author !== r.v.by && !ctx.isModerator(r.v.by)) return reject('only the author or an owner/admin may delete')
      if (author === '') return reject('own comment, not yet synced')
    }
    db.transaction(() => {
      db.prepare('INSERT OR IGNORE INTO hub_comment_tombstones (id, project_id, doc_key, deleted_at, by_account, sig) VALUES (?, ?, ?, ?, ?, ?)').run(r.v.id, projectId, r.v.doc, r.v.deleted_at, r.v.by || null, r.v.sig || null)
      deleteWithReplies(repo, table, r.v.id)
    })()
    return { changed: !!cur }
  }

  if (tomb) return { changed: false }

  if (r.t === 'comment-state') {
    if (!cur) return { changed: false, orphan: true }
    if (cur.draft === 1) return reject('draft')
    const v = r.v
    if (table === 'hub_doc_comments') {
      if (!!cur.resolved === v.resolved && cur.state_by === (v.by || null) && cur.state_sig === (v.sig || null) && cur.state_at) return { changed: false }
      db.prepare('UPDATE hub_doc_comments SET resolved = ?, state_by = ?, state_sig = ?, state_at = COALESCE(state_at, ?) WHERE id = ?').run(v.resolved ? 1 : 0, v.by || null, v.sig || null, new Date().toISOString(), v.id)
    } else {
      const resolvedAt = v.resolved ? (cur.resolved_at ?? new Date().toISOString()) : null
      if (!!cur.resolved_at === v.resolved && (cur.resolution ?? null) === v.resolution && cur.state_by === (v.by || null) && cur.state_sig === (v.sig || null) && cur.state_at) return { changed: false }
      db.prepare('UPDATE hub_artifact_comments SET resolved_at = ?, resolution = ?, state_by = ?, state_sig = ?, state_at = COALESCE(state_at, ?) WHERE id = ?').run(
        resolvedAt, v.resolved ? v.resolution : null, v.by || null, v.sig || null, new Date().toISOString(), v.id
      )
    }
    return { changed: true }
  }

  // comment
  const v = r.v
  if (!docExists(repo, projectId, v.doc)) return { changed: false, orphan: true }
  if (ctx.shared) {
    // Autor ist fest: niemand übernimmt einen fremden oder eigenen, noch nicht abgeglichenen Kommentar
    if (cur && (cur.author_account ?? '') !== v.author) return reject('different author')
  }
  if (v.parent_id) {
    if (v.parent_id === v.id) return reject('reply to itself')
    const ptomb = db.prepare('SELECT doc_key FROM hub_comment_tombstones WHERE id = ?').get(v.parent_id) as { doc_key: string } | undefined
    if (ptomb) return ptomb.doc_key === v.doc ? { changed: false } : reject('reply on another artifact')
    const parent = findComment(repo, v.parent_id)
    if (parent && (parent.doc !== v.doc || parent.parent_id)) return reject('reply on another artifact')
  }
  const author = v.author || null
  const email = v.author_email || null
  const sig = v.sig || null
  if (cur) {
    if (cur.draft === 1) return reject('draft')
    const now = commentFromRow(cur, projectId, v.doc)
    if (JSON.stringify(now.v) === JSON.stringify(v)) return { changed: false }
    const pinCols = table === 'hub_artifact_comments' ? ', board_id = ?, x = ?, y = ?, anchor = ?, target = ?' : ', quote = ?'
    const pinVals = table === 'hub_artifact_comments' ? [v.pin?.board ?? null, v.pin?.x ?? null, v.pin?.y ?? null, v.pin?.anchor ?? null, v.pin?.target ?? null] : [v.quote]
    db.prepare(`UPDATE ${table} SET body = ?, version = ?, parent_id = ?, edited_at = ?, author_account = ?, author_email = ?, author_sig = ?${pinCols} WHERE id = ?`).run(
      v.body, v.version, v.parent_id, v.edited_at, author, email, sig, ...pinVals, v.id
    )
    return { changed: true }
  }
  if (table === 'hub_doc_comments') {
    db.prepare(
      'INSERT INTO hub_doc_comments (id, doc_id, version, quote, body, resolved, thread_id, sent_at, created_at, parent_id, author_account, author_email, author_sig, edited_at) VALUES (?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?, ?, ?, ?, ?)'
    ).run(v.id, targetId, v.version, v.quote, v.body, v.created_at, v.parent_id, author, email, sig, v.edited_at)
  } else {
    db.prepare(
      `INSERT INTO hub_artifact_comments (id, ${parentCol}, version, body, delivered_to, thread_id, error, created_at, board_id, anchor, target, x, y, draft, parent_id, author, author_account, author_email, author_sig, edited_at)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`
    ).run(v.id, targetId, v.version, v.body, v.created_at, v.pin?.board ?? null, v.pin?.anchor ?? null, v.pin?.target ?? null, v.pin?.x ?? null, v.pin?.y ?? null, v.parent_id, v.kind, author, email, sig, v.edited_at)
  }
  return { changed: true }
}

function deleteWithReplies(repo: Repo, table: Target['table'], id: string): void {
  repo.db.prepare(`DELETE FROM ${table} WHERE parent_id = ?`).run(id)
  repo.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id)
}

// ---------- Lokal: Autor, Rechte, Löschen ----------

/** Kommentar lokal löschen (samt Antworten) und einen Löschvermerk für den Abgleich hinterlegen */
export function deleteCommentLocal(repo: Repo, id: string): void {
  const c = findComment(repo, id)
  if (!c) throw new Error(t('This comment no longer exists'))
  repo.db.transaction(() => {
    // Nur für Kommentare, die schon abgeglichen sind (gesendet oder empfangen) – sonst bliebe der Vermerk bei anderen
    // ohne passenden Kommentar dauerhaft liegen. Entwürfe gingen ohnehin nie hinaus.
    const synced = repo.db.prepare('SELECT 1 FROM sync_pushed WHERE record_id = ? LIMIT 1').get(`comment:${c.id}`)
    if (c.draft !== 1 && synced) repo.db.prepare('INSERT OR REPLACE INTO hub_comment_tombstones (id, project_id, doc_key, deleted_at, by_account, sig) VALUES (?, ?, ?, ?, NULL, NULL)').run(c.id, c.project_id, c.doc, new Date().toISOString())
    deleteWithReplies(repo, c.table, c.id)
  })()
}
