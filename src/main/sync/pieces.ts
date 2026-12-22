// Individually shared pieces (artifact, doc, chat) – without a project or "Only this piece" from a project.
//
// Technically, Alraune always shares a sync object with its own content key. For that, a single piece gets
// a hidden wrapper project: the piece moves into it, the wrapper goes through the same path as any project
// (private space → own shared space or organization/team, share with security code, roles, read links,
// removal with key change). The server sees one more object, nothing else – end-to-end stays unchanged.
//
// The wrapper is in no project list. The piece is shown at its old place (shownIn): in the project
// it came from, otherwise under "No project" (also for recipients who do not have the project). Which piece a wrapper
// carries and where it came from is in the encrypted project record (records.ts, field piece) – own devices and
// recipients thus show it the same way. It is shown only as long as the piece really lives in the wrapper; if the
// piece is not (or no longer) in it, the wrapper shows nothing (it stays invisible). Technique: docs/CRYPTO.md "Individual pieces".
import { mkdirSync } from 'node:fs'
import type { PieceKind, PieceOption, ProjectShare, SharePiece } from '@shared/api/share'
import { INBOX_PROJECT_ID } from '@shared/types'
import { newId, nowIso } from '../db/db'
import type { Repo } from '../db/repo'
import { syncedProjectDir } from './records'
import { t } from '@shared/i18n'

export const PIECE_KINDS: readonly PieceKind[] = ['artifact', 'doc', 'thread']
const TABLE: Record<PieceKind, string> = { artifact: 'artifacts', doc: 'hub_docs', thread: 'threads' }
const LABEL: Record<PieceKind, string> = { artifact: 'Artifact', doc: 'Doc', thread: 'Chat' }

export function isPieceKind(v: unknown): v is PieceKind {
  return typeof v === 'string' && (PIECE_KINDS as readonly string[]).includes(v)
}

interface HullRow { project_id: string; kind: PieceKind; item_id: string; origin_id: string; trusted: number; title: string }

/** Where a piece currently lives (project ID) and what it is called; null = does not exist */
export function itemOf(repo: Repo, kind: PieceKind, itemId: string): { projectId: string; title: string } | null {
  const r = repo.db.prepare(`SELECT project_id, title FROM ${TABLE[kind]} WHERE id = ?`).get(itemId) as { project_id: string | null; title: string } | undefined
  return r?.project_id ? { projectId: r.project_id, title: r.title } : null
}

/** All valid wrappers: row in share_pieces and the piece really lives in it */
export function activeHulls(repo: Repo): HullRow[] {
  const out: HullRow[] = []
  for (const kind of PIECE_KINDS) {
    const rows = repo.db
      .prepare(`SELECT s.project_id, s.kind, s.item_id, s.origin_id, s.trusted, x.title FROM share_pieces s JOIN ${TABLE[kind]} x ON x.id = s.item_id AND x.project_id = s.project_id WHERE s.kind = ?`)
      .all(kind) as HullRow[]
    out.push(...rows)
  }
  return out
}

export function hullRow(repo: Repo, projectId: string): HullRow | null {
  const s = repo.db.prepare('SELECT project_id, kind, item_id, origin_id, trusted FROM share_pieces WHERE project_id = ?').get(projectId) as Omit<HullRow, 'title'> | undefined
  if (!s || !isPieceKind(s.kind)) return null
  const it = itemOf(repo, s.kind, s.item_id)
  return it && it.projectId === projectId ? { ...s, title: it.title } : null
}

/**
 * Wrapper (also an emptied one, e.g. after the chat was moved into a project): never appears as a project in lists.
 * A project becomes a wrapper only on creation – here or with the first record (records.ts) –, never afterwards.
 */
export function isHull(repo: Repo, projectId: string | null | undefined): boolean {
  return !!projectId && !!repo.db.prepare('SELECT 1 FROM share_pieces WHERE project_id = ?').get(projectId)
}

/** Set of wrapper IDs (for lists that filter many projects) */
export function hullIds(repo: Repo): Set<string> {
  return new Set((repo.db.prepare('SELECT project_id FROM share_pieces').all() as { project_id: string }[]).map((r) => r.project_id))
}

/**
 * Where the piece is shown: the origin project, if the wrapper comes from me and there is an ordinary one here,
 * otherwise "No project". Pieces shared by others never land in one of my projects (the sender chooses the origin).
 */
export function shownIn(repo: Repo, h: { origin_id: string; trusted: number }): string {
  const originId = h.origin_id
  if (originId === INBOX_PROJECT_ID || !h.trusted) return INBOX_PROJECT_ID
  const p = repo.db.prepare('SELECT 1 FROM projects WHERE id = ?').get(originId)
  return p && !isHull(repo, originId) ? originId : INBOX_PROJECT_ID
}

export function listPieces(repo: Repo): SharePiece[] {
  const out: SharePiece[] = []
  for (const h of activeHulls(repo)) {
    const project = repo.getProject(h.project_id)
    if (!project) continue
    out.push({ projectId: h.project_id, kind: h.kind, itemId: h.item_id, shownIn: shownIn(repo, h), title: h.title, project })
  }
  return out
}

/** Wrapper in which this piece currently lives (null = not individually shared) */
export function hullOf(repo: Repo, kind: PieceKind, itemId: string): string | null {
  const it = itemOf(repo, kind, itemId)
  if (!it) return null
  const h = hullRow(repo, it.projectId)
  return h && h.kind === kind && h.item_id === itemId ? h.project_id : null
}

/** New, empty wrapper (without default docs like target picture/memory – only the piece goes along) */
export function createHull(repo: Repo, dataDir: string, kind: PieceKind, itemId: string, originId: string, title: string): string {
  const id = newId('prj')
  const dir = syncedProjectDir(dataDir, id)
  mkdirSync(dir, { recursive: true })
  const color = (repo.db.prepare('SELECT color FROM projects WHERE id = ?').get(originId) as { color: string } | undefined)?.color ?? '#8a8f98'
  const now = nowIso()
  repo.db.transaction(() => {
    repo.db
      .prepare("INSERT INTO projects (id, name, path, color, instructions, location, created_at, updated_at) VALUES (?, ?, ?, ?, '', 'local', ?, ?)")
      .run(id, (title || t(LABEL[kind], undefined, 'piece')).slice(0, 200), dir, color, now, now)
    repo.db.prepare('INSERT INTO share_pieces (project_id, kind, item_id, origin_id, created_at, local) VALUES (?, ?, ?, ?, ?, 1)').run(id, kind, itemId, originId, now)
  })()
  return id
}

/** Remove an empty wrapper; if something still lives in it, it stays (never silently delete contents along with it) */
export function dropHull(repo: Repo, projectId: string): boolean {
  if (!repo.db.prepare('SELECT 1 FROM share_pieces WHERE project_id = ?').get(projectId)) return false
  for (const t of ['artifacts', 'hub_docs', 'threads', 'messages']) if (repo.db.prepare(`SELECT 1 FROM ${t} WHERE project_id = ? LIMIT 1`).get(projectId)) return false
  repo.db.prepare('DELETE FROM projects WHERE id = ?').run(projectId)
  return true
}

// ---------------------------------------------------------------- Flow (with moving)

export interface PieceMoves {
  artifact(itemId: string, projectId: string): void
  doc(itemId: string, projectId: string): void
  /** Chat without project into the wrapper and back; throws with reason if it cannot move right now */
  thread(itemId: string, projectId: string): void
}

export interface PieceDeps {
  repo: Repo
  dataDir: string
  moves: PieceMoves
  /** Sharing state of a project (local, private, shared, organization) */
  scope(projectId: string): Promise<ProjectShare['scope']>
  /** Does the wrapper already have a sync object? Then it is never silently dissolved anymore. */
  synced(projectId: string): boolean
  changed(): void
}

export async function pieceOption(d: PieceDeps, kind: PieceKind, itemId: string): Promise<PieceOption> {
  const it = itemOf(d.repo, kind, itemId)
  if (!it) throw new Error({ artifact: t('Artifact not found'), doc: t('Doc not found'), thread: t('Chat not found') }[kind])
  const hull = hullOf(d.repo, kind, itemId)
  if (hull) return { allowed: true, reason: null, projectId: hull }
  const no = (reason: string): PieceOption => ({ allowed: false, reason, projectId: null })
  if (it.projectId === INBOX_PROJECT_ID) return { allowed: true, reason: null, projectId: null }
  const p = d.repo.getProject(it.projectId)
  if (!p) return no(t('Its project no longer exists.'))
  if (kind === 'thread') return no(t('Chats in a project are shared with the whole project – or as a copy via link.'))
  if (p.lockedByDevice) return no(t('“{name}” is currently running on {device}. Bring it back first, then share it on its own.', { name: p.name, device: p.lockedByDevice }))
  const scope = await d.scope(p.id)
  if (scope === 'shared' || scope === 'org')
    return no(
      kind === 'doc'
        ? t('“{name}” is already shared: everyone in it can already see this doc. Sharing it on its own would take it out of the project and it would be gone for them. Share the whole project or create a read link.', { name: p.name })
        : t('“{name}” is already shared: everyone in it can already see this artifact. Sharing it on its own would take it out of the project and it would be gone for them. Share the whole project or create a read link.', { name: p.name })
    )
  return { allowed: true, reason: null, projectId: null }
}

/** Put a piece into its own wrapper (or return the existing one) */
export async function pieceStart(d: PieceDeps, kind: PieceKind, itemId: string): Promise<{ projectId: string }> {
  const opt = await pieceOption(d, kind, itemId)
  if (opt.projectId) return { projectId: opt.projectId }
  if (!opt.allowed) throw new Error(opt.reason ?? t('This can\'t be shared on its own'))
  const it = itemOf(d.repo, kind, itemId)!
  const hull = createHull(d.repo, d.dataDir, kind, itemId, it.projectId, it.title)
  try {
    d.moves[kind](itemId, hull)
  } catch (err) {
    dropHull(d.repo, hull)
    throw err
  }
  d.changed()
  return { projectId: hull }
}

/**
 * Dissolve a wrapper as long as it was never synced (dialog opened and closed without sharing): piece back to
 * its place, wrapper gone. With a sync object it stays – other devices or people could already have it.
 */
export function pieceRelease(d: PieceDeps, projectId: string): boolean {
  const h = hullRow(d.repo, projectId)
  if (!h || d.synced(projectId)) return false
  d.moves[h.kind](h.item_id, shownIn(d.repo, h))
  const ok = dropHull(d.repo, projectId)
  d.changed()
  return ok
}

/**
 * At startup (only with sync set up – after signing out all sync objects are missing): wrappers created here without
 * a sync object have never been shared (dialog crashed or disappeared during creation). Piece back to its
 * place, wrapper gone; an empty wrapper simply disappears. Received wrappers always stay.
 */
export function releaseStale(d: PieceDeps): number {
  let n = 0
  for (const { project_id } of d.repo.db.prepare('SELECT project_id FROM share_pieces WHERE local = 1').all() as { project_id: string }[]) {
    if (d.synced(project_id)) continue
    try {
      if (hullRow(d.repo, project_id) ? pieceRelease(d, project_id) : dropHull(d.repo, project_id)) n++
    } catch (err) {
      console.warn('[pieces] Wrapper project not removed:', err instanceof Error ? err.message : err)
    }
  }
  return n
}

/**
 * Individually shared pieces of one kind that are shown at this place (project or "No project"). This includes artifacts
 * and docs that live in the wrapper of an individually shared chat: they are shown where the chat is shown.
 * ownOnly (for agents, see belongsTo): only wrappers that are provably mine, and from a shared chat only artifacts the chat
 * itself created here. Synced ones arrive without thread_id and may come from other members; docs don't record the chat that created them.
 */
export function piecesShownIn(repo: Repo, projectId: string, kind: PieceKind, opts: { ownOnly?: boolean } = {}): { hull: string; itemId: string }[] {
  const out: { hull: string; itemId: string }[] = []
  for (const h of activeHulls(repo)) {
    if (shownIn(repo, h) !== projectId || (opts.ownOnly && !h.trusted)) continue
    if (h.kind === kind) out.push({ hull: h.project_id, itemId: h.item_id })
    else if (h.kind === 'thread' && kind !== 'thread') {
      if (opts.ownOnly && kind !== 'artifact') continue
      const rows = opts.ownOnly
        ? repo.db.prepare('SELECT id FROM artifacts WHERE project_id = ? AND thread_id = ?').all(h.project_id, h.item_id)
        : repo.db.prepare(`SELECT id FROM ${TABLE[kind]} WHERE project_id = ?`).all(h.project_id)
      for (const r of rows as { id: string }[]) out.push({ hull: h.project_id, itemId: r.id })
    }
  }
  return out
}

/**
 * Does the piece belong to this project for tools and comments? Yes if it lives there or is shown there as an individually
 * shared piece of mine – sharing must not move an artifact away from the thread it came from.
 * Pieces shared by others don't count: their content must not end up in an agent's context by itself. Locally, only a
 * wrapper created on this device or received from my private space is certain to be mine (trusted). The role "owner" is not
 * enough: it comes from the server and others can assign it. When in doubt the answer is no – also for my own pieces that
 * another device of mine only fetched after they were shared.
 */
export function belongsTo(repo: Repo, kind: PieceKind, item: { id: string; projectId: string }, projectId: string): boolean {
  if (item.projectId === projectId) return true
  return piecesShownIn(repo, projectId, kind, { ownOnly: true }).some((x) => x.hull === item.projectId && x.itemId === item.id)
}
