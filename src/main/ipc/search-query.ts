// Global search (⌘K): projects, thread titles, docs (title and content), artifact titles across all active projects.
// Without Electron, so it is testable. Read-only; SQL pre-filters ASCII terms, the exact check (case, umlauts) runs in JS.
import type { SearchHit, SearchHitKind } from '@shared/api/search'
import { INBOX_PROJECT_ID } from '@shared/types'
import { t } from '@shared/i18n'
import { hullIds, listPieces } from '../sync/pieces'
import { getRepo } from '../context'
import { displayTitle } from '@shared/notice-text'

const KIND_ORDER: Record<SearchHitKind, number> = { project: 0, thread: 1, doc: 2, artifact: 3 }
const MAX_LIMIT = 200

/** Suchbegriffe: klein, getrennt an Leerraum, leere entfernt. */
export function searchTerms(query: string): string[] {
  return query
    .toLocaleLowerCase('de-DE')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
}

/** Points for a title: 0 = does not match. All terms must occur. */
export function scoreTitle(title: string, terms: string[]): number {
  if (!terms.length) return 1
  const t = title.toLocaleLowerCase('de-DE')
  let score = 0
  for (const term of terms) {
    const i = t.indexOf(term)
    if (i === -1) return 0
    if (i === 0) score += 3
    else if (/[\s\-_./:·(]/.test(t[i - 1])) score += 2
    else score += 1
  }
  return score
}

/** Excerpt around the first term in the content, null = no term in the content. */
export function snippetFor(content: string, terms: string[], radius = 48): string | null {
  if (!terms.length) return null
  const lower = content.toLocaleLowerCase('de-DE')
  if (!terms.every((term) => lower.includes(term))) return null
  const i = lower.indexOf(terms[0])
  let start = Math.max(0, i - radius)
  // Do not start in the middle of a word
  if (start > 0 && !/\s/.test(content[start - 1])) {
    const sp = content.slice(start, i).search(/\s/)
    if (sp !== -1) start += sp + 1
  }
  const end = Math.min(content.length, i + terms[0].length + radius)
  const text = content.slice(start, end).replace(/\s+/g, ' ').trim()
  return (start > 0 ? '…' : '') + text + (end < content.length ? '…' : '')
}

interface Row {
  id: string
  project_id: string
  title: string
  updated_at: string
}

export function searchAll(query: string, opts?: { limit?: number }): SearchHit[] {
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(opts?.limit ?? 60)))
  const terms = searchTerms(String(query ?? ''))
  const repo = getRepo()
  const hulls = new Map(listPieces(repo).map((x) => [x.projectId, x.shownIn]))
  // also emptied shells (piece pulled out again): never a project hit
  const allHulls = hullIds(repo)
  const projects = repo.listProjects()
  const inboxName = t('No project')
  const names = new Map(projects.map((p) => [p.id, p.id === INBOX_PROJECT_ID ? inboxName : p.name]))
  // Individually shared pieces: under the name of their place (project or 'Ohne Projekt'), the shell itself is not a hit
  for (const [hull, at] of hulls) if (names.has(hull)) names.set(hull, at === INBOX_PROJECT_ID ? inboxName : (names.get(at) ?? inboxName))
  const live = (pid: string) => names.has(pid)
  const scored: { hit: SearchHit; score: number }[] = []
  const push = (kind: SearchHitKind, r: Row, score: number, snippet: string | null = null) => {
    if (score <= 0 || !live(r.project_id)) return
    scored.push({ hit: { kind, id: r.id, projectId: r.project_id, projectName: names.get(r.project_id) ?? '', title: r.title, snippet, updatedAt: r.updated_at }, score })
  }

  // 'Ohne Projekt' is not a project to open; its chats remain findable as thread hits
  for (const p of projects) if (p.id !== INBOX_PROJECT_ID && !allHulls.has(p.id)) push('project', { id: p.id, project_id: p.id, title: p.name, updated_at: p.updatedAt }, scoreTitle(p.name, terms))
  // Empty query: the palette then only shows projects – do not even load threads, docs and artifacts
  if (!terms.length) return finish(scored, terms, limit)

  // Only active projects; narrow down ASCII terms already in SQL (lower() in SQLite only knows ASCII,
  // JS then checks umlauts exactly). Synchronous better-sqlite3 should not read all doc contents.
  const ascii = terms.filter((t) => /^[\x00-\x7f]+$/.test(t))
  const docFilter = ascii.map(() => " AND instr(lower(d.title || ' ' || d.content), ?) > 0").join('')
  const threads = repo.db.prepare('SELECT t.id, t.project_id, t.title, t.updated_at FROM threads t JOIN projects p ON p.id = t.project_id AND p.archived = 0').all() as Row[]
  for (const t of threads) push('thread', { ...t, title: displayTitle(String(t.title)) }, scoreTitle(t.title, terms))

  const docs = repo.db
    .prepare(`SELECT d.id, d.project_id, d.title, d.content, d.updated_at FROM hub_docs d JOIN projects p ON p.id = d.project_id AND p.archived = 0 WHERE 1 = 1${docFilter}`)
    .all(...ascii) as (Row & { content: string })[]
  for (const d of docs) {
    const byTitle = scoreTitle(d.title, terms)
    if (byTitle > 0) push('doc', d, byTitle + 0.5)
    else {
      // Content hits count less than title hits
      const snip = snippetFor(d.content, terms)
      if (snip) push('doc', d, 0.5, snip)
    }
  }

  const arts = repo.db.prepare('SELECT a.id, a.project_id, a.title, a.created_at AS updated_at FROM artifacts a JOIN projects p ON p.id = a.project_id AND p.archived = 0').all() as Row[]
  for (const a of arts) push('artifact', a, scoreTitle(a.title, terms))
  return finish(scored, terms, limit)
}

function finish(scored: { hit: SearchHit; score: number }[], terms: string[], limit: number): SearchHit[] {
  scored.sort((a, b) => {
    if (terms.length && b.score !== a.score) return b.score - a.score
    if (!terms.length && a.hit.kind !== b.hit.kind) return KIND_ORDER[a.hit.kind] - KIND_ORDER[b.hit.kind]
    return b.hit.updatedAt.localeCompare(a.hit.updatedAt)
  })
  return scored.slice(0, limit).map((x) => x.hit)
}
