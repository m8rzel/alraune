// End-to-end: whiteboard comments and simple pages (Markdown, HTML, PDF) in sync. Alice shares a project with
// Bob. Pins on the whiteboard (canvas coordinates, element anchor) arrive with author; "Comment only" allows
// replies, but no editing; "Read only" holds comments back. Markdown, HTML page and PDF travel along with pins
// (same identifier design:<id>, same rights marker); changes to the page come back as a new version; "Read
// only" on a page holds Bob's change back. Pages never overwrite an artifact of a different kind.
// Real server from server/dist/server.js (SQLite in a throwaway folder).
// Mutation probes (in the report): without kind check in writePage (src.format !== c.format) → "does not overwrite a design" red;
// without "exactly one PDF" in writePage → "PDF reference with foreign file" red; pages not in listLocal → pages part red.
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { listLocal, readLocal, writeLocal, type DocKey } from '../src/main/sync/collab-local'
import type { DesignContent, PageContent } from '../src/main/sync/collab-model'
import { findComment } from '../src/main/sync/comments'
import { SyncEngine } from '../src/main/sync/engine'
import { OrgService } from '../src/main/sync/orgs'
import { ShareService } from '../src/main/sync/share'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'
import { noteRectLookup, whiteboardPinPosition } from '../src/shared/whiteboard'
import type { DesignNote } from '../src/shared/api/hub'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const PORT = 53000 + Math.floor(Math.random() * 1000)
const URL_ = `http://127.0.0.1:${PORT}`
const ALICE = 'alice@example.invalid'
const BOB = 'bob@example.invalid'

let proc: ChildProcess | null = null
let log = ''
const root = tempRoot()

async function codeFor(email: string, after: number): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const m = [...log.slice(after).matchAll(new RegExp(`Sign-in code for ${email.replace(/\./g, '\\.')}: (\\d{6,10})`, 'g'))].pop()
    if (m) return m[1]
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('Kein Anmeldecode im Server-Log')
}

interface Person { d: Device; e: SyncEngine; share: ShareService; orgs: OrgService }

function person(d: Device): Person {
  const e = new SyncEngine({ repo: d.repo, dataDir: d.dataDir, deviceName: `Gerät ${d.name}`, emitStatus: () => undefined, emitApplied: () => undefined })
  const share = new ShareService(e, { repo: d.repo, emit: () => undefined })
  const orgs = new OrgService(e, share, d.repo, () => undefined)
  return { d, e, share, orgs }
}

async function setup(p: Person, email: string): Promise<void> {
  await p.e.setStorage({ mode: 'server', url: URL_ })
  const at = log.length
  await p.e.requestCode(email)
  await p.e.verifyCode(await codeFor(email, at))
  const { words } = await p.e.createKey()
  await p.e.confirmKey({ 0: words[0], 5: words[5], 9: words[9] })
  expect(p.e.status().phase).toBe('ready')
}

async function settle(...ps: Person[]): Promise<void> {
  for (let i = 0; i < 3; i++)
    for (const p of ps) {
      await p.e.syncNow()
      expect(p.e.status().error).toBeNull()
      await p.share.maintain(true)
      await p.orgs.maintain(true)
    }
}

const now = () => new Date().toISOString()
const newId = (prefix: string) => `${prefix}_${randomBytes(6).toString('hex')}`
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
const get = (p: Person, id: string) => findComment(p.d.repo, id)
const read = (p: Person, key: DocKey, projectId: string) => readLocal(p.d.repo, p.d.dataDir, key, projectId)

/** Create a pin locally like library.ts/design.ts (without author: sync stamps it) */
function pin(p: Person, artId: string, body: string, at: { board: string; x: number; y: number; anchor?: string | null; target?: string | null } | null, parent: string | null = null): string {
  const id = newId('acm')
  p.d.repo.db
    .prepare(
      'INSERT INTO hub_artifact_comments (id, artifact_id, version, body, delivered_to, thread_id, error, created_at, board_id, anchor, target, x, y, draft, parent_id) VALUES (?, ?, 1, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, 0, ?)'
    )
    .run(id, artId, body, now(), at?.board ?? null, at?.anchor ?? null, at?.target ?? null, at?.x ?? null, at?.y ?? null, parent)
  return id
}

/** Store an artifact file like library.ts storeFile: <project>/<id>/v1/<name> */
function storeArtifact(p: Person, projectId: string, id: string, kind: 'markdown' | 'html' | 'file', title: string, files: Record<string, string | Buffer>, main: string): void {
  const rel = join(projectId, id, 'v1')
  mkdirSync(join(p.d.dataDir, 'artifacts', rel), { recursive: true })
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(p.d.dataDir, 'artifacts', rel, name, '..'), { recursive: true })
    writeFileSync(join(p.d.dataDir, 'artifacts', rel, name), body)
  }
  p.d.repo.addArtifact({ id, projectId, threadId: null, title, kind, path: join(rel, main) })
}

const whiteboard = (text: string): DesignContent => ({
  kind: 'design',
  title: 'Ideen',
  mode: 'whiteboard',
  boards: [],
  notes: [{ id: 'idee', kind: 'note', text, x: -200, y: 40, width: 240, group: null }],
  html: {}
})

// Smallest valid PDF file (one empty page) – content does not matter, it is about the bytes
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')

describe.skipIf(!existsSync(SERVER))('Syncing whiteboard comments and simple pages (real server)', () => {
  const people: Person[] = []
  let a: Person
  let b: Person
  let projectId: string
  let bobAcc: string
  let aliceAcc: string

  beforeAll(async () => {
    setVaultCipher(testVaultCipher)
    proc = spawn(process.execPath, [SERVER], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PORT: String(PORT), HOST: '127.0.0.1', SQLITE_PATH: join(root, 'server.db'), BLOB_DIR: join(root, 'blobs'), MAIL_MODE: 'log', RATE_LIMITS: 'false' },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    proc.stdout!.on('data', (x) => (log += x))
    proc.stderr!.on('data', (x) => (log += x))
    for (let i = 0; i < 100; i++) {
      if (await fetch(`${URL_}/v1/info`).then((r) => r.ok).catch(() => false)) break
      await new Promise((r) => setTimeout(r, 100))
    }
    a = person(makeDevice(root, 'alice'))
    b = person(makeDevice(root, 'bob'))
    people.push(a, b)
    await setup(a, ALICE)
    await setup(b, BOB)
    projectId = a.d.repo.createProject({ name: 'Gemeinsam', path: join(root, 'gemeinsam') }).id
    await a.e.setProject(projectId, true)
    await a.share.add(projectId, BOB, 'editor')
    await settle(a, b)
    aliceAcc = (await a.e.me()).account
    bobAcc = (await b.e.me()).account
  }, 120_000)
  afterAll(() => {
    for (const p of people) p.e.stop()
    proc?.kill()
  })

  it('whiteboard: pins with canvas position and element, reply, resolved, "Comment only" and "Read only"', async () => {
    const WB: DocKey = 'design:art_wb01'
    expect(writeLocal(a.d.repo, a.d.dataDir, WB, projectId, whiteboard('Erste Idee'), { author: 'Du' })).toBe(true)
    const c1 = pin(a, 'art_wb01', 'Genauer?', { board: '_wb', x: -150, y: 60, anchor: 'idee', target: 'Erste Idee' })
    await settle(a, b)
    expect(get(b, c1)).toMatchObject({ body: 'Genauer?', board_id: '_wb', x: -150, y: 60, anchor: 'idee', target: 'Erste Idee', author_account: aliceAcc, doc: WB })

    // Bob may only comment: reply and resolved arrive, the change to the whiteboard does not
    await a.share.setArtifactRight(projectId, WB, bobAcc, 'commenter')
    await settle(a, b)
    expect(b.e.lockedDocs(projectId).get(WB)).toBe('commenter')
    const r1 = pin(b, 'art_wb01', 'Mache ich', null, c1)
    b.d.repo.db.prepare('UPDATE hub_artifact_comments SET resolved_at = ?, resolution = ?, state_at = ? WHERE id = ?').run(now(), 'ergänzt', now(), c1)
    expect(writeLocal(b.d.repo, b.d.dataDir, WB, projectId, whiteboard('Von Bob'), { author: 'Du' })).toBe(true)
    await settle(b, a)
    expect(get(a, r1)).toMatchObject({ body: 'Mache ich', parent_id: c1, author_account: bobAcc })
    expect(get(a, c1)).toMatchObject({ resolution: 'ergänzt', state_by: bobAcc })
    expect((read(a, WB, projectId) as DesignContent).notes[0].text).toBe('Erste Idee')

    // "Read only": Bob's new pin does not go out
    await a.share.setArtifactRight(projectId, WB, bobAcc, 'viewer')
    await settle(a, b)
    const blocked = pin(b, 'art_wb01', 'Darf nicht hinaus', { board: '_wb', x: 0, y: 0 })
    await settle(b, a)
    expect(get(a, blocked)).toBeNull()
  }, 180_000)

  it('whiteboard: pin on an element moves along on both devices without a new comment record; older pins stay', async () => {
    const WB: DocKey = 'design:art_wb02'
    const board = (x: number, y: number, width: number, height: number): DesignContent => ({
      kind: 'design', title: 'Wandern', mode: 'whiteboard', boards: [], html: {},
      notes: [{ id: 'zettel', kind: 'note', text: 'Zettel', x, y, width, height, group: null }]
    })
    expect(writeLocal(a.d.repo, a.d.dataDir, WB, projectId, board(0, 0, 200, 100), { author: 'Du' })).toBe(true)
    const moving = pin(a, 'art_wb02', 'Wandert mit', { board: '_wb', x: 50, y: 25, anchor: 'zettel@2500,2500', target: 'Zettel' })
    const legacy = pin(a, 'art_wb02', 'Alter Pin', { board: '_wb', x: 10, y: 10, anchor: 'zettel', target: 'Zettel' })
    await settle(a, b)
    const onBob = get(b, moving)
    expect(onBob).toMatchObject({ anchor: 'zettel@2500,2500', x: 50, y: 25, author_account: aliceAcc })

    // Bob moves and enlarges the sticky note; at Alice only the whiteboard arrives anew, the comment stays the same
    expect(writeLocal(b.d.repo, b.d.dataDir, WB, projectId, board(400, -100, 400, 200), { author: 'Du' })).toBe(true)
    await settle(b, a)
    const notes = (read(a, WB, projectId) as DesignContent).notes
    expect(notes[0]).toMatchObject({ x: 400, y: -100, width: 400 })
    const onAlice = get(a, moving)!
    expect(onAlice).toMatchObject({ anchor: 'zettel@2500,2500', x: 50, y: 25, author_account: aliceAcc, edited_at: null })
    expect(whiteboardPinPosition({ x: onAlice.x, y: onAlice.y, anchor: onAlice.anchor }, noteRectLookup(notes as unknown as DesignNote[]))).toEqual({ x: 500, y: -50, state: 'attached' })
    const onBob2 = get(b, moving)!
    expect(whiteboardPinPosition({ x: onBob2.x, y: onBob2.y, anchor: onBob2.anchor }, noteRectLookup((read(b, WB, projectId) as DesignContent).notes as unknown as DesignNote[]))).toEqual({ x: 500, y: -50, state: 'attached' })
    // older pin (element ID only) stays where it was
    const old = get(a, legacy)!
    expect(whiteboardPinPosition({ x: old.x, y: old.y, anchor: old.anchor }, noteRectLookup(notes as unknown as DesignNote[]))).toEqual({ x: 10, y: 10, state: 'free' })
  }, 180_000)

  it('Markdown, HTML page and PDF travel along with pins; changes back; "Read only" holds back the change by Bob', async () => {
    storeArtifact(a, projectId, 'art_md01', 'markdown', 'Notizen', { 'notizen.md': '# Plan\n\nErster Absatz.\n', 'index.html': '<pre>Vorschau</pre>' }, 'index.html')
    storeArtifact(a, projectId, 'art_page01', 'html', 'Landingpage', { 'index.html': '<!doctype html><h1>Willkommen</h1>' }, 'index.html')
    storeArtifact(a, projectId, 'art_pdf01', 'file', 'Angebot', { 'angebot.pdf': PDF }, 'angebot.pdf')
    const MD: DocKey = 'design:art_md01'
    const PAGE: DocKey = 'design:art_page01'
    const PDFK: DocKey = 'design:art_pdf01'
    expect(listLocal(a.d.repo, a.d.dataDir, projectId).map((l) => l.key)).toEqual(expect.arrayContaining([MD, PAGE, PDFK]))
    const pMd = pin(a, 'art_md01', 'Kürzer', { board: '_page', x: 40, y: 80, anchor: 'md:1', target: 'Absatz „Erster Absatz.“' })
    const pPage = pin(a, 'art_page01', 'Größer', { board: '_page', x: 100, y: 30, target: 'h1' })
    const pPdf = pin(a, 'art_pdf01', 'Preis prüfen', { board: '_page', x: 50, y: 60, anchor: 'page:1' })
    // image file: does not travel along – so its pin also stays home (would otherwise wait forever at the receiver)
    storeArtifact(a, projectId, 'art_png01', 'file', 'Skizze', { 'skizze.png': Buffer.from([137, 80, 78, 71]) }, 'skizze.png')
    const pPng = pin(a, 'art_png01', 'Nicht teilen', { board: '_page', x: 10, y: 10 })
    await settle(a, b)
    await settle(a, b)

    // artifacts with content at the receiver
    const md = b.d.repo.getArtifact('art_md01')!
    expect(md).toMatchObject({ kind: 'markdown', title: 'Notizen', projectId })
    expect(read(b, MD, projectId)).toMatchObject({ kind: 'page', format: 'markdown', text: '# Plan\n\nErster Absatz.\n' })
    expect(b.d.repo.getArtifact('art_page01')).toMatchObject({ kind: 'html', title: 'Landingpage' })
    expect(readFileSync(join(b.d.dataDir, 'artifacts', b.d.repo.getArtifact('art_page01')!.path), 'utf8')).toBe('<!doctype html><h1>Willkommen</h1>')
    const pdfArt = b.d.repo.getArtifact('art_pdf01')!
    expect(pdfArt).toMatchObject({ kind: 'file', title: 'Angebot' })
    expect(pdfArt.path.endsWith('angebot.pdf')).toBe(true)
    expect(sha(readFileSync(join(b.d.dataDir, 'artifacts', pdfArt.path)))).toBe(sha(PDF))
    // pins with author
    expect(get(b, pMd)).toMatchObject({ body: 'Kürzer', board_id: '_page', anchor: 'md:1', author_account: aliceAcc, doc: MD })
    expect(get(b, pPage)).toMatchObject({ body: 'Größer', target: 'h1', author_account: aliceAcc })
    expect(get(b, pPdf)).toMatchObject({ body: 'Preis prüfen', anchor: 'page:1', author_account: aliceAcc })
    expect(get(b, pPng)).toBeNull()
    expect(b.d.repo.getSetting<unknown[]>('sync.pendingComments', [])).toEqual([])

    // Bob changes the Markdown text and replies: arrives at Alice as a new version
    const mine = read(b, MD, projectId) as PageContent
    expect(writeLocal(b.d.repo, b.d.dataDir, MD, projectId, { ...mine, text: '# Plan\n\nErster Absatz, gekürzt.\n' }, { author: 'Du' })).toBe(true)
    const reply = pin(b, 'art_md01', 'Gekürzt', null, pMd)
    await settle(b, a)
    expect((read(a, MD, projectId) as PageContent).text).toBe('# Plan\n\nErster Absatz, gekürzt.\n')
    expect(a.d.repo.getArtifact('art_md01')!.version).toBe(2)
    expect(get(a, reply)).toMatchObject({ parent_id: pMd, author_account: bobAcc })

    // "Read only" on the HTML page: Bob's change stays with him
    await a.share.setArtifactRight(projectId, PAGE, bobAcc, 'viewer')
    await settle(a, b)
    expect(b.e.lockedDocs(projectId).get(PAGE)).toBe('viewer')
    expect(writeLocal(b.d.repo, b.d.dataDir, PAGE, projectId, { kind: 'page', title: 'Landingpage', format: 'html', text: '<h1>Von Bob</h1>' }, { author: 'Du' })).toBe(true)
    await settle(b, a)
    expect((read(a, PAGE, projectId) as PageContent).text).toBe('<!doctype html><h1>Willkommen</h1>')
  }, 240_000)

  it('HTML page: change from elsewhere keeps the side files of the previous version', () => {
    storeArtifact(a, projectId, 'art_side01', 'html', 'Mit CSS', { 'index.html': '<link rel="stylesheet" href="style.css"><h1>Alt</h1>', 'style.css': 'h1{color:red}', 'img/logo.svg': '<svg/>' }, 'index.html')
    const KEY: DocKey = 'design:art_side01'
    expect(writeLocal(a.d.repo, a.d.dataDir, KEY, projectId, { kind: 'page', title: 'Mit CSS', format: 'html', text: '<link rel="stylesheet" href="style.css"><h1>Neu</h1>' })).toBe(true)
    const art = a.d.repo.getArtifact('art_side01')!
    expect(art.version).toBe(2)
    const dir = join(a.d.dataDir, 'artifacts', art.path, '..')
    expect(readFileSync(join(dir, 'index.html'), 'utf8')).toContain('<h1>Neu</h1>')
    expect(readFileSync(join(dir, 'style.css'), 'utf8')).toBe('h1{color:red}')
    expect(readFileSync(join(dir, 'img', 'logo.svg'), 'utf8')).toBe('<svg/>')
  })

  it('HTML page without version folder (as published via MCP): change from elsewhere works', () => {
    const dir = join(a.d.dataDir, 'artifacts', projectId, 'art_flat01')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'index.html'), '<h1>Flach</h1>')
    a.d.repo.addArtifact({ id: 'art_flat01', projectId, threadId: null, title: 'Flach', kind: 'html', path: join(projectId, 'art_flat01', 'index.html') })
    expect(writeLocal(a.d.repo, a.d.dataDir, 'design:art_flat01', projectId, { kind: 'page', title: 'Flach', format: 'html', text: '<h1>Neu</h1>' })).toBe(true)
    const art = a.d.repo.getArtifact('art_flat01')!
    expect(art.version).toBe(2)
    expect(readFileSync(join(a.d.dataDir, 'artifacts', art.path), 'utf8')).toBe('<h1>Neu</h1>')
  })

  it('a page never overwrites an artifact of a different kind; PDF references only exactly one PDF', () => {
    const WB2: DocKey = 'design:art_wb02'
    expect(writeLocal(a.d.repo, a.d.dataDir, WB2, projectId, whiteboard('Bleibt'), { author: 'Du' })).toBe(true)
    // page under the identifier of a design: nothing happens
    expect(writeLocal(a.d.repo, a.d.dataDir, WB2, projectId, { kind: 'page', title: 'X', format: 'html', text: '<h1>Fremd</h1>' })).toBe(false)
    expect((read(a, WB2, projectId) as DesignContent).notes[0].text).toBe('Bleibt')
    // Markdown under the identifier of an HTML page: different format, nothing happens
    expect(writeLocal(a.d.repo, a.d.dataDir, 'design:art_page01', projectId, { kind: 'page', title: 'X', format: 'markdown', text: '# Fremd' })).toBe(false)
    expect(a.d.repo.getArtifact('art_page01')!.kind).toBe('html')
    // PDF with an additional (or different) file: rejected, no artifact is created
    const ref = { b: 'A'.repeat(22), k: 'B'.repeat(43), s: 10, h: 'c'.repeat(64), p: 4 * 1024 * 1024 }
    expect(writeLocal(a.d.repo, a.d.dataDir, 'design:art_pdf02', projectId, { kind: 'page', title: 'X', format: 'pdf', text: '', assets: { 'a.pdf': ref, 'skript.js': ref } })).toBe(false)
    expect(writeLocal(a.d.repo, a.d.dataDir, 'design:art_pdf03', projectId, { kind: 'page', title: 'X', format: 'pdf', text: '', assets: { 'skript.js': ref } })).toBe(false)
    expect(a.d.repo.getArtifact('art_pdf02')).toBeNull()
    expect(a.d.repo.getArtifact('art_pdf03')).toBeNull()
  })
})
