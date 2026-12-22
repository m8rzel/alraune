// Individually shared pieces (sync/pieces.ts): hull per piece, field piece in the encrypted project record, display at
// the old location. First without network, then two people against the real server (skipped without a built server).
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, test } from 'vitest'
import type { PieceKind } from '@shared/api/share'
import { INBOX_PROJECT_ID } from '@shared/types'
import type { Repo } from '../src/main/db/repo'
import { SyncEngine } from '../src/main/sync/engine'
import { LinkService } from '../src/main/sync/links'
import { activeHulls, createHull, hullIds, isHull, listPieces, pieceOption, pieceRelease, pieceStart, type PieceDeps } from '../src/main/sync/pieces'
import { applyRecord, collectProject, localHash, recordHash } from '../src/main/sync/records'
import { ShareService } from '../src/main/sync/share'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

const now = () => new Date().toISOString()

function inbox(repo: Repo): void {
  if (!repo.getProject(INBOX_PROJECT_ID)) repo.createProject({ id: INBOX_PROJECT_ID, name: 'Ohne Projekt', path: '/tmp/scratch' })
}

function addDoc(repo: Repo, projectId: string, title: string, content: string): string {
  const id = 'd' + Math.random().toString(36).slice(2, 12)
  repo.db.prepare('INSERT INTO hub_docs (id, project_id, title, content, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)').run(id, projectId, title, content, now(), now())
  return id
}

/** Moving without hub context: only the rows (the real paths are tested by the hub/move-thread tests) */
function deps(d: Device, scope: PieceDeps['scope'] = async () => 'local', synced: PieceDeps['synced'] = () => false): PieceDeps {
  const sql = (table: string) => (id: string, pid: string) => void d.repo.db.prepare(`UPDATE ${table} SET project_id = ? WHERE id = ?`).run(pid, id)
  return {
    repo: d.repo,
    dataDir: d.dataDir,
    moves: {
      artifact: sql('artifacts'),
      doc: sql('hub_docs'),
      thread: (id, pid) => {
        sql('threads')(id, pid)
        d.repo.db.prepare('UPDATE messages SET project_id = ? WHERE thread_id = ?').run(pid, id)
      }
    },
    scope,
    synced,
    changed: () => undefined
  }
}

describe('individual pieces (without network)', () => {
  test('hull carries the piece, is in no list, record takes piece along, recipient shows it under "Ohne Projekt"', async () => {
    const root = tempRoot()
    const a = makeDevice(root, 'a')
    const b = makeDevice(root, 'b')
    inbox(a.repo)
    const doc = addDoc(a.repo, INBOX_PROJECT_ID, 'Angebot', '# Angebot\n')
    const { projectId: hull } = await pieceStart(deps(a), 'doc', doc)
    expect(isHull(a.repo, hull)).toBe(true)
    expect(hullIds(a.repo).has(hull)).toBe(true)
    // a second call returns the same hull
    expect((await pieceStart(deps(a), 'doc', doc)).projectId).toBe(hull)
    expect(listPieces(a.repo)).toMatchObject([{ projectId: hull, kind: 'doc', itemId: doc, shownIn: INBOX_PROJECT_ID, title: 'Angebot' }])
    // no default docs (goal/memory) in the hull
    expect(a.repo.db.prepare('SELECT COUNT(*) n FROM memory_docs WHERE project_id = ?').get(hull)).toEqual({ n: 0 })

    const recs = collectProject(a.repo, hull)
    const proj = recs.find((r) => r.t === 'project')!
    expect(proj.t === 'project' && proj.v.piece).toEqual({ kind: 'doc', id: doc, origin: INBOX_PROJECT_ID })
    // Checksum of the local version = the sent one (otherwise devices would endlessly send the hull back to each other)
    expect(localHash(a.repo, proj)).toBe(recordHash(proj))

    // Recipient: hull created, piece taken over; the piece comes via Yjs (by hand here), then it appears
    applyRecord(b.repo, b.dataDir, proj)
    expect(isHull(b.repo, hull)).toBe(true)
    expect(listPieces(b.repo)).toEqual([])
    b.repo.db.prepare('INSERT INTO hub_docs (id, project_id, title, content, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)').run(doc, hull, 'Angebot', '# Angebot\n', now(), now())
    expect(listPieces(b.repo)).toMatchObject([{ projectId: hull, kind: 'doc', itemId: doc, shownIn: INBOX_PROJECT_ID }])
    expect(localHash(b.repo, proj)).toBe(recordHash(proj))

    // Closed unshared: piece back, hull gone
    expect(pieceRelease(deps(a), hull)).toBe(true)
    expect(a.repo.db.prepare('SELECT project_id FROM hub_docs WHERE id = ?').get(doc)).toEqual({ project_id: INBOX_PROJECT_ID })
    expect(a.repo.getProject(hull)).toBeNull()
    // With a sync object the hull stays
    const again = (await pieceStart(deps(a), 'doc', doc)).projectId
    expect(pieceRelease(deps(a, undefined, () => true), again)).toBe(false)
    expect(isHull(a.repo, again)).toBe(true)
  })

  test('no hiding afterwards: piece only applies on creation and only in a fixed form', () => {
    const root = tempRoot()
    const a = makeDevice(root, 'a')
    const b = makeDevice(root, 'b')
    const p = a.repo.createProject({ name: 'Gemeinsam', path: join(root, 'g') })
    const doc = addDoc(a.repo, p.id, 'Plan', 'x')
    const proj = collectProject(a.repo, p.id).find((r) => r.t === 'project')!
    if (proj.t !== 'project') throw new Error()
    applyRecord(b.repo, b.dataDir, proj)
    // a later version with piece does not turn the project into a hull
    applyRecord(b.repo, b.dataDir, { t: 'project', v: { ...proj.v, name: 'Gemeinsam 2', piece: { kind: 'doc', id: doc, origin: INBOX_PROJECT_ID } } })
    expect(isHull(b.repo, p.id)).toBe(false)
    // Nonsensical forms are discarded on creation
    for (const piece of [{ kind: 'project', id: 'x', origin: INBOX_PROJECT_ID }, { kind: 'doc', id: '../x', origin: INBOX_PROJECT_ID }, { kind: 'thread', id: 'thr_1', origin: 'prj_anders' }]) {
      const id = 'prj_' + Math.random().toString(36).slice(2, 10)
      applyRecord(b.repo, b.dataDir, { t: 'project', v: { ...proj.v, id, piece } as never })
      expect(isHull(b.repo, id)).toBe(false)
    }
  })

  test('origin only applies from the own space: foreign pieces never appear in one of my projects', () => {
    const root = tempRoot()
    const a = makeDevice(root, 'a')
    const b = makeDevice(root, 'b')
    // A project that both have (e.g. shared jointly)
    const shared = a.repo.createProject({ name: 'Gemeinsam', path: join(root, 'g') })
    const sharedRec = collectProject(a.repo, shared.id).find((r) => r.t === 'project')!
    applyRecord(b.repo, b.dataDir, sharedRec)
    const piece = (id: string, item: string) => ({ ...sharedRec.v, id, name: 'Stück', piece: { kind: 'doc', id: item, origin: shared.id } }) as never
    const put = (hull: string, item: string) =>
      b.repo.db.prepare('INSERT INTO hub_docs (id, project_id, title, content, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)').run(item, hull, 'Stück', 'x', now(), now())
    // shared by someone else: under "Ohne Projekt", checksum still equal (origin stays verbatim)
    applyRecord(b.repo, b.dataDir, { t: 'project', v: piece('prj_fremd1', 'dfremd1') })
    put('prj_fremd1', 'dfremd1')
    expect(listPieces(b.repo)).toMatchObject([{ projectId: 'prj_fremd1', shownIn: INBOX_PROJECT_ID }])
    expect(localHash(b.repo, { t: 'project', v: piece('prj_fremd1', 'dfremd1') })).toBe(recordHash({ t: 'project', v: piece('prj_fremd1', 'dfremd1') }))
    // from the own space (own other device): at the old location
    applyRecord(b.repo, b.dataDir, { t: 'project', v: piece('prj_eigen1', 'deigen1') }, { ownSpace: true })
    put('prj_eigen1', 'deigen1')
    expect(listPieces(b.repo).find((x) => x.projectId === 'prj_eigen1')?.shownIn).toBe(shared.id)
  })

  test('"Only this piece" from a project: only as long as the project is not shared; chats only without project', async () => {
    const root = tempRoot()
    const a = makeDevice(root, 'a')
    const p = a.repo.createProject({ name: 'Kunde', path: join(root, 'k') })
    const doc = addDoc(a.repo, p.id, 'Konzept', 'x')
    const shared = deps(a, async () => 'shared')
    const o = await pieceOption(shared, 'doc', doc)
    expect(o.allowed).toBe(false)
    expect(o.reason).toMatch(/schon geteilt/)
    await expect(pieceStart(shared, 'doc', doc)).rejects.toThrow(/schon geteilt/)
    const t = a.repo.createThread({ projectId: p.id, title: 'Faden', harness: 'claude-code' })
    expect((await pieceOption(deps(a), 'thread', t.id)).reason).toMatch(/ganzen Projekt/)
    // Local project: works, it is still displayed in the project
    const { projectId: hull } = await pieceStart(deps(a), 'doc', doc)
    expect(listPieces(a.repo)[0]).toMatchObject({ projectId: hull, shownIn: p.id })
    // Emptied hull (piece moved elsewhere) stays hidden and shows nothing
    a.repo.db.prepare('UPDATE hub_docs SET project_id = ? WHERE id = ?').run(p.id, doc)
    expect(isHull(a.repo, hull)).toBe(true)
    expect(activeHulls(a.repo)).toEqual([])
    // and takes nothing along that is not in it
    expect(createHull(a.repo, a.dataDir, 'doc' as PieceKind, doc, p.id, 'x')).toMatch(/^prj_/)
  })
})

// ---------------------------------------------------------------- with server

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const PORT = 49000 + Math.floor(Math.random() * 1000)
const URL_ = `http://127.0.0.1:${PORT}`
const ALICE = 'alice@example.invalid'
const BOB = 'bob@example.invalid'

describe.skipIf(!existsSync(SERVER))('sharing individual pieces (real server)', () => {
  let proc: ChildProcess | null = null
  let log = ''
  const root = tempRoot()
  const engines: SyncEngine[] = []
  beforeAll(async () => {
    setVaultCipher(testVaultCipher)
    proc = spawn(process.execPath, [SERVER], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PORT: String(PORT), HOST: '127.0.0.1', SQLITE_PATH: join(root, 'server.db'), BLOB_DIR: join(root, 'blobs'), MAIL_MODE: 'log', RATE_LIMITS: 'false' },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    proc.stdout!.on('data', (b) => (log += b))
    proc.stderr!.on('data', (b) => (log += b))
    for (let i = 0; i < 100; i++) {
      if (await fetch(`${URL_}/v1/info`).then((r) => r.ok).catch(() => false)) return
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('Server startet nicht:\n' + log)
  })
  afterAll(() => {
    for (const e of engines) e.stop()
    proc?.kill()
  })

  async function codeFor(email: string, after: number): Promise<string> {
    for (let i = 0; i < 50; i++) {
      const m = [...log.slice(after).matchAll(new RegExp(`Sign-in code for ${email.replace(/\./g, '\\.')}: (\\d{6,10})`, 'g'))].pop()
      if (m) return m[1]
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('Kein Anmeldecode im Server-Log')
  }

  async function person(d: Device, email: string) {
    const e = new SyncEngine({ repo: d.repo, dataDir: d.dataDir, deviceName: `Gerät ${d.name}`, emitStatus: () => undefined, emitApplied: () => undefined })
    engines.push(e)
    const share = new ShareService(e, { repo: d.repo, emit: () => undefined })
    share.links = new LinkService(e, d.repo, () => undefined)
    await e.setStorage({ mode: 'server', url: URL_ })
    const at = log.length
    await e.requestCode(email)
    await e.verifyCode(await codeFor(email, at))
    const { words } = await e.createKey()
    await e.confirmKey({ 0: words[0], 5: words[5], 9: words[9] })
    return { d, e, share }
  }

  it('share doc and chat without project directly with a person; they only see the piece, remove with key rotation', async () => {
    const a = await person(makeDevice(root, 'alice'), ALICE)
    const b = await person(makeDevice(root, 'bob'), BOB)
    const settle = async () => {
      for (let i = 0; i < 3; i++)
        for (const p of [a, b]) {
          await p.e.syncNow()
          await p.share.maintain(true)
        }
    }
    inbox(a.d.repo)
    const doc = addDoc(a.d.repo, INBOX_PROJECT_ID, 'Angebot Müller', '# Angebot\n\nGeheimer Preis 4711\n')
    const other = addDoc(a.d.repo, INBOX_PROJECT_ID, 'Privat', 'nur für mich')
    const t = a.d.repo.createThread({ projectId: INBOX_PROJECT_ID, title: 'Chat Nebenbei', harness: 'claude-code' })
    a.d.repo.addMessage({ projectId: INBOX_PROJECT_ID, threadId: t.id, role: 'user', content: 'Hallo aus dem Chat' })

    const scope = async (pid: string) => (await a.share.get(pid)).scope
    const dA = deps(a.d, scope, (pid) => !!a.e.objectRow(pid))
    const { projectId: docHull } = await pieceStart(dA, 'doc', doc)
    const { projectId: chatHull } = await pieceStart(dA, 'thread', t.id)
    expect(docHull).not.toBe(chatHull)
    await a.share.add(docHull, BOB, 'editor')
    await a.share.add(chatHull, BOB, 'viewer')
    // shared: is no longer dissolved on close
    expect(pieceRelease(dA, docHull)).toBe(false)
    // shared = never silently cleaned up again, even if the sync object is missing later
    expect(a.d.repo.db.prepare('SELECT local FROM share_pieces WHERE project_id = ?').get(docHull)).toEqual({ local: 0 })
    await settle()

    const withMe = await b.share.withMe()
    expect(withMe.map((w) => ({ name: w.name, piece: w.piece?.kind }))).toEqual(expect.arrayContaining([{ name: 'Angebot Müller', piece: 'doc' }, { name: 'Chat Nebenbei', piece: 'thread' }]))
    const pieces = listPieces(b.d.repo)
    expect(pieces.map((x) => [x.kind, x.itemId, x.shownIn]).sort()).toEqual([['doc', doc, INBOX_PROJECT_ID], ['thread', t.id, INBOX_PROJECT_ID]].sort())
    expect((b.d.repo.db.prepare('SELECT content FROM hub_docs WHERE id = ?').get(doc) as { content: string }).content).toContain('4711')
    expect(b.d.repo.db.prepare("SELECT content FROM messages WHERE thread_id = ? AND role = 'user'").get(t.id)).toEqual({ content: 'Hallo aus dem Chat' })
    // only the piece: the other doc without project does not come along
    expect(b.d.repo.db.prepare('SELECT 1 FROM hub_docs WHERE id = ?').get(other)).toBeUndefined()
    // Hulls are in no project list
    expect(hullIds(b.d.repo)).toEqual(new Set([docHull, chatHull]))

    // Bob edits the doc (role edit) → arrives at Alice
    b.d.repo.db.prepare('UPDATE hub_docs SET content = ?, version = 2, updated_at = ? WHERE id = ?').run('# Angebot\n\nGeheimer Preis 4711\n\nBob war hier\n', now(), doc)
    b.e.touched(docHull)
    await settle()
    expect((a.d.repo.db.prepare('SELECT content FROM hub_docs WHERE id = ?').get(doc) as { content: string }).content).toContain('Bob war hier')

    // Remove with key rotation as with projects
    const bob = (await a.share.get(docHull)).members.find((m) => m.email === BOB)!
    const after = await a.share.remove(docHull, bob.account)
    expect(after.members.map((m) => m.email)).toEqual([ALICE])
    await settle()
    expect((await b.share.withMe()).map((w) => w.projectId)).not.toContain(docHull)
  })
})
