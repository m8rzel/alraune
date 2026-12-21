// Einzeln geteilte Stücke im echten App-Kontext: Chat ohne Projekt in seine Hülle und zurück (moveLooseThread, mit
// Ordner-Prüfung), Hüllen nie als Verschieben-Ziel oder Projekt-Treffer, Docs/Artefakte nur als Stück in eine Hülle.
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { INBOX_PROJECT_ID } from '@shared/types'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { createDoc, moveDoc } from '../src/main/hub/docs'
import { moveArtifact } from '../src/main/hub/library-browse'
import { searchAll } from '../src/main/ipc/search-query'
import { moveLooseThread, moveTargets } from '../src/main/projects/move-thread'
import { createHull, hullIds, isHull, releaseStale } from '../src/main/sync/pieces'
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
