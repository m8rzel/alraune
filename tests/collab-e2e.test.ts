// Ende-zu-Ende für gleichzeitiges Bearbeiten (Yjs): zwei Personen bearbeiten dasselbe Doc und dasselbe Design zwischen
// zwei Abgleichen, beide sehen danach denselben Stand mit allen Änderungen. Dazu Verdichten (Momentaufnahme) und eine
// dritte Person, die erst danach dazukommt. Echter Server aus server/dist/server.js (SQLite im Wegwerf-Ordner).
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readLocal, writeLocal, type DocKey } from '../src/main/sync/collab-local'
import type { DesignContent, DocContent } from '../src/main/sync/collab-model'
import { SyncEngine } from '../src/main/sync/engine'
import { OrgService } from '../src/main/sync/orgs'
import { ShareService } from '../src/main/sync/share'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const PORT = 50000 + Math.floor(Math.random() * 1000)
const URL_ = `http://127.0.0.1:${PORT}`
const ALICE = 'alice@example.invalid'
const BOB = 'bob@example.invalid'
const CAROL = 'carol@example.invalid'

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

interface Person { d: Device; e: SyncEngine; share: ShareService; orgs: OrgService; applied: string[] }

function person(d: Device): Person {
  const applied: string[] = []
  const e = new SyncEngine({ repo: d.repo, dataDir: d.dataDir, deviceName: `Gerät ${d.name}`, emitStatus: () => undefined, emitApplied: (pid) => void applied.push(pid) })
  const share = new ShareService(e, { repo: d.repo, emit: () => undefined })
  const orgs = new OrgService(e, share, d.repo, () => undefined)
  return { d, e, share, orgs, applied }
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

const doc = (p: Person, key: DocKey, projectId: string) => readLocal(p.d.repo, p.d.dataDir, key, projectId)
/** Bearbeiten wie im Editor: neue Version des Docs/Designs */
const edit = (p: Person, key: DocKey, projectId: string, c: DocContent | DesignContent) => expect(writeLocal(p.d.repo, p.d.dataDir, key, projectId, c, { author: 'Du' })).toBe(true)

const baseDesign = (): DesignContent => ({
  kind: 'design',
  title: 'App-Entwurf',
  mode: null,
  boards: [
    { id: 'start', name: 'Start', group: null, width: 1440, height: 1024 },
    { id: 'login', name: 'Login', group: null, width: 1440, height: 1024 }
  ],
  notes: [{ id: 'n1', kind: 'note', text: 'Erste Notiz', x: 0, y: 0, width: 200, group: null }],
  html: { start: '<h1>Willkommen</h1>\n<p>Einleitung</p>\n', login: '<form>\n<input name="mail">\n</form>\n' }
})

describe.skipIf(!existsSync(SERVER))('Gleichzeitiges Bearbeiten (echter Server)', () => {
  const people: Person[] = []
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
    for (const p of people) p.e.stop()
    proc?.kill()
  })

  it('zwei Personen bearbeiten Doc und Design gleichzeitig – beide haben danach alle Änderungen; Verdichten; Neuzugang', async () => {
    const a = person(makeDevice(root, 'alice'))
    const b = person(makeDevice(root, 'bob'))
    people.push(a, b)
    await setup(a, ALICE)
    await setup(b, BOB)

    const p = a.d.repo.createProject({ name: 'Gemeinsam', path: join(root, 'gemeinsam') })
    const DOC: DocKey = 'doc:doc_spec1'
    const DES: DocKey = 'design:art_entwurf1'
    edit(a, DOC, p.id, { kind: 'doc', title: 'Spec Geheimtitel', text: 'Zeile A\nZeile B\nZeile C\n' })
    edit(a, DES, p.id, baseDesign())
    await a.e.setProject(p.id, true)
    await a.share.add(p.id, BOB, 'editor')
    await settle(a, b)
    expect(doc(b, DOC, p.id)).toEqual({ kind: 'doc', title: 'Spec Geheimtitel', text: 'Zeile A\nZeile B\nZeile C\n' })
    expect(doc(b, DES, p.id)).toEqual(baseDesign())
    expect(b.applied).toContain(p.id)

    // Beide ändern, ohne dazwischen abzugleichen
    edit(a, DOC, p.id, { kind: 'doc', title: 'Spec Geheimtitel', text: 'Zeile A von Alice\nZeile B\nZeile C\n' })
    edit(b, DOC, p.id, { kind: 'doc', title: 'Spec Geheimtitel', text: 'Zeile A\nZeile B\nZeile C von Bob\nZeile D von Bob\n' })
    const da = baseDesign()
    da.html.start = '<h1>Willkommen bei Alice</h1>\n<p>Einleitung</p>\n'
    da.notes = [{ ...da.notes[0], x: 480, text: 'Erste Notiz (verschoben)' }]
    edit(a, DES, p.id, da)
    const db = baseDesign()
    db.html.start = '<h1>Willkommen</h1>\n<p>Einleitung von Bob</p>\n'
    db.boards = [db.boards[0], { ...db.boards[1], name: 'Anmelden' }, { id: 'preise', name: 'Preise', group: null, width: 1440, height: 900 }]
    db.html.preise = '<h2>Preise</h2>\n'
    db.notes = [...db.notes, { id: 'n2', kind: 'note', text: 'Notiz von Bob', x: 10, y: 300, width: 200, group: null }]
    edit(b, DES, p.id, db)
    await settle(a, b)

    const wantDoc: DocContent = { kind: 'doc', title: 'Spec Geheimtitel', text: 'Zeile A von Alice\nZeile B\nZeile C von Bob\nZeile D von Bob\n' }
    expect(doc(a, DOC, p.id)).toEqual(wantDoc)
    expect(doc(b, DOC, p.id)).toEqual(wantDoc)
    const ra = doc(a, DES, p.id) as DesignContent
    expect(doc(b, DES, p.id)).toEqual(ra)
    expect(ra.html.start).toBe('<h1>Willkommen bei Alice</h1>\n<p>Einleitung von Bob</p>\n')
    expect(ra.boards.map((x) => `${x.id}:${x.name}`)).toEqual(['start:Start', 'login:Anmelden', 'preise:Preise'])
    expect(ra.html.preise).toBe('<h2>Preise</h2>\n')
    expect(ra.notes.map((n) => `${n.id}:${n.x}:${n.text}`)).toEqual(['n1:480:Erste Notiz (verschoben)', 'n2:10:Notiz von Bob'])
    // Jede eingetroffene Fassung ist eine eigene Version (Verlauf bleibt)
    expect((a.d.repo.db.prepare('SELECT COUNT(*) AS n FROM hub_doc_versions WHERE doc_id = ?').get('doc_spec1') as { n: number }).n).toBeGreaterThanOrEqual(3)
    expect(a.e.collabActivity(p.id).map((x) => x.by)).toContain(BOB)

    // Server sieht keinen Klartext
    const raw = readFileSync(join(root, 'server.db')).toString('latin1')
    for (const secret of ['Geheimtitel', 'Zeile A von Alice', 'Notiz von Bob', 'Willkommen']) expect(raw).not.toContain(secret)

    // Verdichten: viele kleine Änderungen, danach liegt für das Doc eine Momentaufnahme statt vieler Einträge auf dem Server
    const count = () => {
      const s = new Database(join(root, 'server.db'), { readonly: true })
      try {
        return (s.prepare("SELECT COUNT(*) AS n FROM log WHERE entry_id LIKE 'yjs-%'").get() as { n: number }).n
      } finally {
        s.close()
      }
    }
    a.e.collab.compactAfter = 6
    b.e.collab.compactAfter = 1_000_000
    let text = wantDoc.text
    for (let i = 1; i <= 8; i++) {
      text += `Nachtrag ${i}\n`
      edit(a, DOC, p.id, { ...wantDoc, text })
      await a.e.syncNow()
    }
    const before = count()
    a.e.collab.compactAfter = 3
    edit(a, DOC, p.id, { ...wantDoc, text: text + 'Schluss\n' })
    await a.e.syncNow()
    const after = count()
    expect(after).toBeLessThan(before)
    await settle(a, b)
    expect(doc(b, DOC, p.id)).toEqual({ ...wantDoc, text: text + 'Schluss\n' })

    // Bob ändert nach dem Verdichten weiter: kommt bei Alice an
    edit(b, DOC, p.id, { ...wantDoc, text: 'Bob vorne\n' + text + 'Schluss\n' })
    await settle(b, a)
    expect((doc(a, DOC, p.id) as DocContent).text).toBe('Bob vorne\n' + text + 'Schluss\n')

    // Neue Person nach dem Verdichten: bekommt den vollständigen Stand (Momentaufnahme + spätere Änderungen)
    const c = person(makeDevice(root, 'carol'))
    people.push(c)
    await setup(c, CAROL)
    await a.share.add(p.id, CAROL, 'viewer')
    await settle(a, c)
    expect(doc(c, DOC, p.id)).toEqual(doc(a, DOC, p.id))
    expect(doc(c, DES, p.id)).toEqual(ra)
  }, 120_000)
})
