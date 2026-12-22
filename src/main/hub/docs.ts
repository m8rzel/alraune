// Markdown-Docs je Projekt: Versionen, Kommentare an Textstellen (Anker = Zitat), Kommentar optional an einen Thread.
import type { HubDoc, HubDocComment, HubDocVersion } from '@shared/api/hub'
import { emitUi, internal } from '../bus'
import { mergeText } from '../sync/collab-model'
import { assertArtifactWritable, assertCanComment, commentAuthority, ownComment } from '../sync/artifact-guard'
import { deleteCommentLocal } from '../sync/comments'
import { getRepo } from '../context'
import { newId, nowIso } from '../db/db'
import { belongsTo, isHull, piecesShownIn } from '../sync/pieces'
import { getDispatcher } from './dispatch'
import { forgetLibraryKeys } from './library-prefs'
import { t } from '@shared/i18n'

type Row = Record<string, any>
const db = () => getRepo().db
const QUOTE_MAX = 600
/** Wie beim Abgleich (sync/comments.ts): längere Kommentare nähme ein anderes Gerät nicht an */
const BODY_MAX = 4000

const mapDoc = (r: Row): HubDoc => ({
  id: r.id,
  projectId: r.project_id,
  title: r.title,
  content: r.content,
  version: r.version,
  openComments: (r.open_comments as number | undefined) ?? 0,
  createdAt: r.created_at,
  updatedAt: r.updated_at
})
const mapVersion = (r: Row): HubDocVersion => ({
  id: r.id,
  docId: r.doc_id,
  version: r.version,
  title: r.title,
  content: r.content,
  author: r.author,
  createdAt: r.created_at
})
const mapComment = (r: Row, who: { me: string | null; moderator: boolean } = { me: null, moderator: true }): HubDocComment => {
  const own = ownComment(r.author_account, who.me)
  return {
    id: r.id,
    docId: r.doc_id,
    version: r.version,
    quote: r.quote,
    body: r.body,
    resolved: r.resolved === 1,
    threadId: r.thread_id ?? null,
    sentAt: r.sent_at ?? null,
    createdAt: r.created_at,
    parentId: r.parent_id ?? null,
    by: r.author_account ? { account: r.author_account, email: r.author_email ?? null } : null,
    own,
    canDelete: own || who.moderator,
    editedAt: r.edited_at ?? null
  }
}

const DOC_SELECT = `SELECT d.*, (SELECT COUNT(*) FROM hub_doc_comments c WHERE c.doc_id = d.id AND c.resolved = 0 AND c.parent_id IS NULL) AS open_comments FROM hub_docs d`

export function getDoc(docId: string): HubDoc {
  const r = db().prepare(`${DOC_SELECT} WHERE d.id = ?`).get(docId) as Row | undefined
  if (!r) throw new Error(t('Doc not found'))
  return mapDoc(r)
}

export function listDocs(projectId: string): HubDoc[] {
  const own = (db().prepare(`${DOC_SELECT} WHERE d.project_id = ? ORDER BY d.updated_at DESC`).all(projectId) as Row[]).map(mapDoc)
  // Dazu einzeln geteilte Docs, die aus diesem Projekt kamen (liegen in ihrer Hülle, sync/pieces.ts)
  const loose = piecesShownIn(getRepo(), projectId, 'doc').flatMap((x) => (db().prepare(`${DOC_SELECT} WHERE d.id = ? AND d.project_id = ?`).all(x.itemId, x.hull) as Row[]).map(mapDoc))
  return loose.length ? [...own, ...loose].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : own
}

function addVersion(docId: string, version: number, title: string, content: string, author: string): void {
  db()
    .prepare('INSERT INTO hub_doc_versions (id, doc_id, version, title, content, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(newId('dv'), docId, version, title, content, author, nowIso())
}

export function createDoc(projectId: string, title: string, content = ''): HubDoc {
  if (!getRepo().getProject(projectId)) throw new Error(t('Project not found'))
  const name = title.trim() || t('New doc')
  const id = newId('doc')
  const now = nowIso()
  db().transaction(() => {
    db().prepare('INSERT INTO hub_docs (id, project_id, title, content, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)').run(id, projectId, name, content, now, now)
    addVersion(id, 1, name, content, 'user')
  })()
  internal.emit('sync.touch', projectId)
  return getDoc(id)
}

/**
 * Speichert nur, wenn sich Titel oder Inhalt ändern; jede Änderung ist eine neue Version. Mit baseVersion älter als der
 * jetzige Stand (inzwischen kam eine Fassung von anderswo): Text dreifach zusammenführen, Titel nur, wenn hier geändert.
 */
export function saveDoc(docId: string, patch: { content?: string; title?: string; baseVersion?: number }, author = 'user'): HubDoc {
  const cur = getDoc(docId)
  assertArtifactWritable(cur.projectId, `doc:${docId}`)
  const base =
    patch.baseVersion !== undefined && patch.baseVersion < cur.version
      ? (db().prepare('SELECT title, content FROM hub_doc_versions WHERE doc_id = ? AND version = ?').get(docId, patch.baseVersion) as { title: string; content: string } | undefined)
      : undefined
  let title = patch.title !== undefined ? patch.title.trim() || cur.title : cur.title
  let content = patch.content ?? cur.content
  if (base) {
    if (patch.content !== undefined) content = mergeText(base.content, patch.content, cur.content)
    if (patch.title !== undefined && patch.title.trim() === base.title) title = cur.title
  }
  if (title === cur.title && content === cur.content) return cur
  const next = cur.version + 1
  db().transaction(() => {
    db().prepare('UPDATE hub_docs SET title = ?, content = ?, version = ?, updated_at = ? WHERE id = ?').run(title, content, next, nowIso(), docId)
    addVersion(docId, next, title, content, author)
  })()
  internal.emit('sync.touch', cur.projectId)
  return getDoc(docId)
}

/** Verschiebt ein Doc samt Versionen und Kommentaren in ein anderes Projekt. Kommentare behalten den Vermerk,
 *  an welchen Thread sie gingen (Verlauf); neue Kommentare gehen an Threads des Zielprojekts. */
/** piece: Umzug in die eigene Hülle eines einzeln geteilten Stücks und zurück – nur dann ist eine Hülle als Ziel erlaubt */
export function moveDoc(docId: string, projectId: string, opts: { piece?: boolean } = {}): HubDoc {
  const doc = getDoc(docId)
  const target = getRepo().getProject(projectId)
  if (!target) throw new Error(t('Project not found'))
  if (!opts.piece && isHull(getRepo(), projectId)) throw new Error(t('Project not found'))
  if (doc.projectId === projectId) return doc
  // Läuft ein Projekt gerade auf einem anderen Gerät, würde das Zurückholen die Verschiebung überschreiben
  for (const p of [getRepo().getProject(doc.projectId), target])
    if (p?.lockedByDevice) throw new Error(t('“{name}” is currently running on {device}. Bring it back first, then move it.', { name: p.name, device: p.lockedByDevice }))
  db().transaction(() => {
    db().prepare('UPDATE hub_docs SET project_id = ? WHERE id = ?').run(projectId, doc.id)
    getRepo().addEvent('doc.moved', { docId: doc.id, title: doc.title, from: doc.projectId, to: projectId }, projectId)
  })()
  emitUi({ type: 'project.updated', projectId: doc.projectId })
  emitUi({ type: 'project.updated', projectId })
  return getDoc(doc.id)
}

/** Löscht das Doc samt Versionen und Kommentaren; Pin und Ordner-Zuordnung werden vergessen. */
export function deleteDoc(docId: string): void {
  const doc = getDoc(docId)
  db().transaction(() => {
    db().prepare('DELETE FROM hub_doc_comments WHERE doc_id = ?').run(doc.id)
    db().prepare('DELETE FROM hub_doc_versions WHERE doc_id = ?').run(doc.id)
    db().prepare('DELETE FROM hub_docs WHERE id = ?').run(doc.id)
    getRepo().addEvent('doc.deleted', { docId: doc.id, title: doc.title }, doc.projectId)
  })()
  forgetLibraryKeys(`doc:${doc.id}`)
  emitUi({ type: 'project.updated', projectId: doc.projectId })
}

export function listDocVersions(docId: string): HubDocVersion[] {
  return (db().prepare('SELECT * FROM hub_doc_versions WHERE doc_id = ? ORDER BY version DESC').all(docId) as Row[]).map(mapVersion)
}

export function restoreDoc(docId: string, version: number): HubDoc {
  const r = db().prepare('SELECT * FROM hub_doc_versions WHERE doc_id = ? AND version = ?').get(docId, version) as Row | undefined
  if (!r) throw new Error(t('Version {version} does not exist', { version }))
  return saveDoc(docId, { content: r.content, title: r.title }, `restore:v${version}`)
}

// ---------- Kommentare ----------

export function listDocComments(docId: string): HubDocComment[] {
  const who = commentAuthority(getDoc(docId).projectId)
  return (db().prepare('SELECT * FROM hub_doc_comments WHERE doc_id = ? ORDER BY created_at ASC').all(docId) as Row[]).map((r) => mapComment(r, who))
}

function getComment(id: string): HubDocComment {
  const r = db().prepare('SELECT * FROM hub_doc_comments WHERE id = ?').get(id) as Row | undefined
  if (!r) throw new Error(t('Comment not found'))
  return mapComment(r, commentAuthority(getDoc(r.doc_id).projectId))
}

/** Lokale Änderung an Kommentaren: bald abgleichen (geteilte Projekte) */
const touch = (docId: string): void => {
  internal.emit('sync.touch', getDoc(docId).projectId)
}

/** Steht die zitierte Stelle noch im Doc? (Leerraum wird großzügig verglichen.) */
export function anchorFound(content: string, quote: string): boolean {
  if (!quote.trim()) return true
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
  return norm(content).includes(norm(quote))
}

export function docCommentText(doc: Pick<HubDoc, 'title' | 'version'>, c: Pick<HubDocComment, 'quote' | 'body' | 'version'>): string {
  const q = c.quote.trim().replace(/\s+/g, ' ')
  const short = q.length > 300 ? q.slice(0, 299) + '…' : q
  return short
    ? t('Comment on doc “{title}” v{version} on the passage “{quote}”: {body}', { title: doc.title, version: c.version, quote: short, body: c.body.trim() })
    : t('Comment on doc “{title}” v{version}: {body}', { title: doc.title, version: c.version, body: c.body.trim() })
}

export async function addDocComment(input: { docId: string; quote: string; body: string; threadId?: string | null }): Promise<HubDocComment> {
  const doc = getDoc(input.docId)
  assertCanComment(doc.projectId, `doc:${doc.id}`)
  const body = input.body.trim()
  if (!body) throw new Error(t('Comment is empty'))
  if (body.length > BODY_MAX) throw new Error(t('Comment is too long (at most {max} characters)', { max: BODY_MAX }))
  const quote = (input.quote ?? '').trim().slice(0, QUOTE_MAX)
  const id = newId('dcm')
  db()
    .prepare('INSERT INTO hub_doc_comments (id, doc_id, version, quote, body, resolved, thread_id, sent_at, created_at) VALUES (?, ?, ?, ?, ?, 0, NULL, NULL, ?)')
    .run(id, doc.id, doc.version, quote, body, nowIso())
  touch(doc.id)
  if (input.threadId) return sendDocComment(id, input.threadId)
  return getComment(id)
}

/** Antwort auf einen Kommentar (bleibt am Doc; öffnet einen erledigten wieder) */
export function replyDocComment(commentId: string, body: string): HubDocComment {
  const root = getComment(commentId)
  if (root.parentId) throw new Error(t('Please reply to the comment itself, not to a reply'))
  const doc = getDoc(root.docId)
  assertCanComment(doc.projectId, `doc:${doc.id}`)
  const text = body.trim()
  if (!text) throw new Error(t('Reply is empty'))
  if (text.length > BODY_MAX) throw new Error(t('Reply is too long (at most {max} characters)', { max: BODY_MAX }))
  const id = newId('dcm')
  db()
    .prepare('INSERT INTO hub_doc_comments (id, doc_id, version, quote, body, resolved, thread_id, sent_at, created_at, parent_id) VALUES (?, ?, ?, \'\', ?, 0, NULL, NULL, ?, ?)')
    .run(id, doc.id, doc.version, text, nowIso(), root.id)
  if (root.resolved) setResolved(root.id, false)
  touch(doc.id)
  return getComment(id)
}

/** Erledigt-Status lokal setzen; wer ihn gesetzt hat, stempelt der Abgleich (sync/comments.ts) */
function setResolved(commentId: string, resolved: boolean): void {
  db().prepare('UPDATE hub_doc_comments SET resolved = ?, state_at = ?, state_by = NULL, state_sig = NULL WHERE id = ?').run(resolved ? 1 : 0, nowIso(), commentId)
}

export function resolveDocComment(commentId: string, resolved: boolean): HubDocComment {
  const c = getComment(commentId)
  assertCanComment(getDoc(c.docId).projectId, `doc:${c.docId}`)
  setResolved(commentId, resolved)
  touch(c.docId)
  return getComment(commentId)
}

/** Eigenen Kommentar ändern; die Signatur erneuert der Abgleich */
export function editDocComment(commentId: string, body: string): HubDocComment {
  const c = getComment(commentId)
  assertCanComment(getDoc(c.docId).projectId, `doc:${c.docId}`)
  if (!c.own) throw new Error(t('Only the author can edit a comment'))
  const text = body.trim()
  if (!text) throw new Error(t('Comment is empty'))
  if (text.length > BODY_MAX) throw new Error(t('Comment is too long (at most {max} characters)', { max: BODY_MAX }))
  db().prepare('UPDATE hub_doc_comments SET body = ?, edited_at = ?, author_sig = NULL WHERE id = ?').run(text, nowIso(), commentId)
  touch(c.docId)
  return getComment(commentId)
}

/** Kommentar samt Antworten löschen: Autor, in geteilten Projekten auch Besitzer/Admin */
export function deleteDocComment(commentId: string): void {
  const c = getComment(commentId)
  assertCanComment(getDoc(c.docId).projectId, `doc:${c.docId}`)
  if (!c.canDelete) throw new Error(t("Only the project's owners and admins can delete other people's comments"))
  deleteCommentLocal(getRepo(), commentId)
  touch(c.docId)
}

/** Kommentar an einen Thread desselben Projekts schicken. */
export async function sendDocComment(commentId: string, threadId: string): Promise<HubDocComment> {
  const c = getComment(commentId)
  const doc = getDoc(c.docId)
  const thread = getRepo().getThread(threadId)
  if (!thread || !belongsTo(getRepo(), 'doc', doc, thread.projectId)) throw new Error(t('Thread not found or from another project'))
  await getDispatcher().sendToThread(threadId, docCommentText(doc, c))
  db().prepare('UPDATE hub_doc_comments SET thread_id = ?, sent_at = ? WHERE id = ?').run(threadId, nowIso(), commentId)
  return getComment(commentId)
}
