// Einzeln geteilte Stücke im echten App-Kontext: Chat ohne Projekt in seine Hülle und zurück (moveLooseThread, mit
// Ordner-Prüfung), Hüllen nie als Verschieben-Ziel oder Projekt-Treffer, Docs/Artefakte nur als Stück in eine Hülle.
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { INBOX_PROJECT_ID } from '@shared/types'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { createDoc, moveDoc } from '../src/main/hub/docs'
import { downloadToProjectFolder } from '../src/main/hub/download'
import { moveArtifact } from '../src/main/hub/library-browse'
import { searchAll } from '../src/main/ipc/search-query'
import { artifactOfProject, exportArtifactForTool, listArtifactsText, publishArtifact, updateArtifactForTool } from '../src/main/mcp/tools'
import { moveLooseThread, moveTargets } from '../src/main/projects/move-thread'
import { belongsTo, createHull, hullIds, isHull, piecesShownIn, releaseStale } from '../src/main/sync/pieces'
import { ensureInbox, isInbox, scratchDir } from '../src/main/threads/inbox'

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p))
const now = () => new Date().toISOString()

beforeEach(() => {
  initContext({ dataDir: tmp('pieces-local-'), deviceName: 'test' })
  ensureInbox()
})

function looseChat(title = 'Notiz') {
  const repo = getRepo()
  const t = repo.createThread({ projectId: INBOX_PROJECT_ID, title, harness: 'claude-code', status: 'review' })
  const dir = scratchDir(t.id)
  mkdirSync(dir, { recursive: true })
  repo.updateThread(t.id, { worktreePath: dir })
  return repo.getThread(t.id)!
}

describe('Chat ohne Projekt einzeln teilen (moveLooseThread)', () => {
  it('zieht in die eigene, noch leere Hülle und zurück; bleibt dabei „ohne Projekt“', () => {
    const repo = getRepo()
    const t = looseChat()
    repo.addMessage({ projectId: INBOX_PROJECT_ID, threadId: t.id, role: 'user', kind: 'text', content: 'hallo' })
    const hull = createHull(repo, getCtx().dataDir, 'thread', t.id, INBOX_PROJECT_ID, t.title)
    expect(isInbox(hull)).toBe(false) // leer zählt sie noch nicht
    moveLooseThread(t.id, hull)
    expect(repo.getThread(t.id)!.projectId).toBe(hull)
    expect(isInbox(hull)).toBe(true)
    expect(repo.db.prepare('SELECT DISTINCT project_id FROM messages WHERE thread_id = ?').all(t.id)).toEqual([{ project_id: hull }])
    moveLooseThread(t.id, INBOX_PROJECT_ID)
    expect(repo.getThread(t.id)!.projectId).toBe(INBOX_PROJECT_ID)
  })

  it('nicht in fremde Hüllen, nicht in Projekte, nicht mit Ordner außerhalb des Chat-Ordners', () => {
    const repo = getRepo()
    const t = looseChat()
    const other = looseChat('Andere')
    const otherHull = createHull(repo, getCtx().dataDir, 'thread', other.id, INBOX_PROJECT_ID, other.title)
    expect(() => moveLooseThread(t.id, otherHull)).toThrow(/ohne Projekt/)
    const p = repo.createProject({ name: 'Kunde', path: tmp('pieces-p-') })
    expect(() => moveLooseThread(t.id, p.id)).toThrow(/ohne Projekt/)
    const own = createHull(repo, getCtx().dataDir, 'thread', t.id, INBOX_PROJECT_ID, t.title)
    repo.updateThread(t.id, { worktreePath: tmp('pieces-outside-') })
    expect(() => moveLooseThread(t.id, own)).toThrow(/außerhalb/)
    expect(repo.getThread(t.id)!.projectId).toBe(INBOX_PROJECT_ID)
  })
})

describe('Aufräumen beim Start (releaseStale)', () => {
  it('löst nur hier angelegte, nie geteilte Hüllen auf; geteilte und empfangene bleiben', () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Kunde', path: tmp('pieces-p-') })
    const d1 = createDoc(p.id, 'Liegen geblieben', 'x')
    const d2 = createDoc(p.id, 'Geteilt', 'x')
    const h1 = createHull(repo, getCtx().dataDir, 'doc', d1.id, p.id, d1.title)
    const h2 = createHull(repo, getCtx().dataDir, 'doc', d2.id, p.id, d2.title)
    const empty = createHull(repo, getCtx().dataDir, 'doc', 'dweg', p.id, 'Weg')
    for (const [id, h] of [[d1.id, h1], [d2.id, h2]]) moveDoc(id, h, { piece: true })
    // empfangen (local = 0), ohne Sync-Objekt, z. B. nach dem Abmelden
    repo.db.prepare("INSERT INTO projects (id, name, path, color, instructions, location, created_at, updated_at) VALUES ('prj_empf1', 'E', '/tmp/e', '#000', '', 'local', ?, ?)").run(now(), now())
    repo.db.prepare("INSERT INTO share_pieces (project_id, kind, item_id, origin_id, created_at, trusted, local) VALUES ('prj_empf1', 'doc', 'dempf1', ?, ?, 0, 0)").run(INBOX_PROJECT_ID, now())
    const moves = { artifact: () => undefined, doc: (id: string, pid: string) => void moveDoc(id, pid, { piece: true }), thread: () => undefined }
    const n = releaseStale({ repo, dataDir: getCtx().dataDir, moves, scope: async () => 'local', synced: (pid) => pid === h2, changed: () => undefined })
    expect(n).toBe(2)
    expect(repo.db.prepare('SELECT project_id FROM hub_docs WHERE id = ?').get(d1.id)).toEqual({ project_id: p.id })
    expect(repo.getProject(h1)).toBeNull()
    expect(repo.getProject(empty)).toBeNull()
    expect(isHull(repo, h2)).toBe(true)
    expect(isHull(repo, 'prj_empf1')).toBe(true)
  })
})

describe('Hüllen tauchen nicht als Projekt auf', () => {
  it('kein Verschieben-Ziel, kein Projekt-Treffer in der Suche, kein Ziel für Docs und Artefakte', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Kunde', path: tmp('pieces-p-') })
    const doc = createDoc(p.id, 'Hüllentest Angebot', 'x')
    const hull = createHull(repo, getCtx().dataDir, 'doc', doc.id, p.id, 'Hüllentest Angebot')
    expect(hullIds(repo).has(hull)).toBe(true)

    const t = repo.createThread({ projectId: p.id, title: 'Aufgabe', harness: 'claude-code', status: 'review' })
    expect((await moveTargets(t.id)).map((x) => x.projectId)).not.toContain(hull)
    expect(searchAll('Hüllentest').filter((h) => h.kind === 'project')).toEqual([])

    expect(() => moveDoc(doc.id, hull)).toThrow(/nicht gefunden/)
    moveDoc(doc.id, hull, { piece: true })
    expect(repo.db.prepare('SELECT project_id FROM hub_docs WHERE id = ?').get(doc.id)).toEqual({ project_id: hull })

    repo.db
      .prepare("INSERT INTO artifacts (id, project_id, thread_id, kind, title, path, created_at) VALUES ('art_hull1', ?, NULL, 'link', 'Link', 'https://example.invalid', ?)")
      .run(p.id, now())
    expect(() => moveArtifact('art_hull1', hull)).toThrow(/nicht gefunden/)
  })
})

describe('Agent tools see individually shared pieces at their old place', () => {
  const html = (s: string) => `<!doctype html><p>${s}</p>`
  const link = (id: string, projectId: string, threadId: string | null) =>
    getRepo()
      .db.prepare("INSERT INTO artifacts (id, project_id, thread_id, kind, title, path, created_at) VALUES (?, ?, ?, 'link', ?, 'https://example.invalid', ?)")
      .run(id, projectId, threadId, id, now())
  /** Piece shared by someone else: received wrapper, not trusted */
  function foreignPiece(origin: string) {
    const db = getRepo().db
    db.prepare("INSERT INTO projects (id, name, path, color, instructions, location, created_at, updated_at) VALUES ('prj_foreign1', 'F', '/tmp/f', '#000', '', 'local', ?, ?)").run(now(), now())
    link('art_foreign1', 'prj_foreign1', null)
    db.prepare("INSERT INTO share_pieces (project_id, kind, item_id, origin_id, created_at, trusted, local) VALUES ('prj_foreign1', 'artifact', 'art_foreign1', ?, ?, 0, 0)").run(origin, now())
  }

  it('own artifact in its wrapper: listed, updated as a new version and exported in the original project only', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Kunde', path: tmp('pieces-p-') })
    const other = repo.createProject({ name: 'Anderes', path: tmp('pieces-o-') })
    const scope = { projectId: p.id, threadId: null }
    const a = publishArtifact(scope, { title: 'Wrapped', html: html('1') })
    const hull = createHull(repo, getCtx().dataDir, 'artifact', a.id, p.id, 'Wrapped')
    moveArtifact(a.id, hull, { piece: true })
    expect(listArtifactsText(p.id)).toContain(a.id)
    expect(updateArtifactForTool(scope, a.id, { html: html('2') })).toMatchObject({ id: a.id, projectId: hull, version: 2 })
    expect(() => artifactOfProject(other.id, a.id)).toThrow(/does not exist in this project/)
    await exportArtifactForTool(p.id, a.id, 'html')
    expect(readdirSync(join(p.path!, 'Exporte'))).toHaveLength(1)
    expect(existsSync(join(repo.getProject(hull)!.path!, 'Exporte'))).toBe(false)
  })

  it('pieces shared by others: shown under "No project", not available to agents', () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Kunde', path: tmp('pieces-p-') })
    foreignPiece(p.id)
    expect(piecesShownIn(repo, INBOX_PROJECT_ID, 'artifact')).toEqual([{ hull: 'prj_foreign1', itemId: 'art_foreign1' }])
    for (const id of [INBOX_PROJECT_ID, p.id]) {
      expect(belongsTo(repo, 'artifact', repo.getArtifact('art_foreign1')!, id)).toBe(false)
      expect(listArtifactsText(id)).not.toContain('art_foreign1')
      expect(() => artifactOfProject(id, 'art_foreign1')).toThrow(/does not exist in this project/)
    }
  })

  it('my shared chat: its own artifacts are shown with it; those of other members stay hidden from other agents', () => {
    const repo = getRepo()
    const t = looseChat()
    const hull = createHull(repo, getCtx().dataDir, 'thread', t.id, INBOX_PROJECT_ID, t.title)
    moveLooseThread(t.id, hull)
    link('art_chat1', hull, t.id)
    link('art_member1', hull, null) // synced artifacts arrive without thread_id
    expect(piecesShownIn(repo, INBOX_PROJECT_ID, 'artifact').map((x) => x.itemId).sort()).toEqual(['art_chat1', 'art_member1'])
    expect(listArtifactsText(INBOX_PROJECT_ID)).toContain('art_chat1')
    expect(listArtifactsText(INBOX_PROJECT_ID)).not.toContain('art_member1')
    expect(() => artifactOfProject(INBOX_PROJECT_ID, 'art_member1')).toThrow(/does not exist in this project/)
    expect(() => artifactOfProject(hull, 'art_member1')).not.toThrow() // the chat itself sees everything in it
    const doc = createDoc(hull, 'Notizen', 'x')
    expect(piecesShownIn(repo, INBOX_PROJECT_ID, 'doc')).toEqual([{ hull, itemId: doc.id }])
    expect(belongsTo(repo, 'doc', doc, INBOX_PROJECT_ID)).toBe(false)
    expect(belongsTo(repo, 'doc', doc, hull)).toBe(true)
  })

  it('export of a piece shown under "No project" creates that project if needed', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Kunde', path: tmp('pieces-p-') })
    const a = publishArtifact({ projectId: p.id, threadId: null }, { title: 'Lose', html: html('1') })
    const hull = createHull(repo, getCtx().dataDir, 'artifact', a.id, INBOX_PROJECT_ID, 'Lose')
    moveArtifact(a.id, hull, { piece: true })
    repo.db.prepare('DELETE FROM projects WHERE id = ?').run(INBOX_PROJECT_ID)
    const dest = await downloadToProjectFolder(a.id, 'html')
    expect(dest).toBe(join(repo.getProject(INBOX_PROJECT_ID)!.path!, 'Exporte', 'Lose.html'))
    expect(existsSync(dest)).toBe(true)
  })
})
