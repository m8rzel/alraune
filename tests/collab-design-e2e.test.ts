// Ende-zu-Ende: Design-Editor und Whiteboard speichern auf einem Stand, der inzwischen durch den Abgleich überholt ist
// (die andere Person hat gleichzeitig geändert). Die eigene Änderung wird mit dem eingetroffenen Stand zusammengeführt
// (changeDesign mit baseVersion, Yjs-Regeln), nichts geht verloren, beide Seiten enden gleich. Echter Server aus
// server/dist/server.js (SQLite im Wegwerf-Ordner); Alice arbeitet über den App-Kontext wie im Editor, Bob über writeLocal.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readLocal, writeLocal, type DocKey } from '../src/main/sync/collab-local'
import type { DesignContent, DocContent } from '../src/main/sync/collab-model'
import { SyncEngine } from '../src/main/sync/engine'
import { OrgService } from '../src/main/sync/orgs'
import { ShareService } from '../src/main/sync/share'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { initContext } from '../src/main/context'
import { changeDesignFromApp, readDesign } from '../src/main/hub/design'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const PORT = 51000 + Math.floor(Math.random() * 1000)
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

const note = (id: string, text: string, x: number, y: number) => ({ id, kind: 'note' as const, text, x, y, width: 200, group: null })

describe.skipIf(!existsSync(SERVER))('Gleichzeitig im Design-Editor und im Whiteboard (echter Server)', () => {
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

  it('Editor und Whiteboard auf überholtem Stand: zusammengeführt, Konflikt gemeldet, beide Seiten gleich', async () => {
    // Alice ist „die App“ (globaler Kontext: Design-Editor über changeDesignFromApp), Bob ein zweites Gerät
    const ctx = initContext({ dataDir: join(root, 'alice-data'), deviceName: 'Gerät alice' })
    const a = person({ name: 'alice', home: join(root, 'alice-home'), dataDir: ctx.dataDir, repo: ctx.repo })
    const b = person(makeDevice(root, 'bob'))
    people.push(a, b)
    await setup(a, ALICE)
    await setup(b, BOB)

    const p = a.d.repo.createProject({ name: 'Gemeinsam', path: join(root, 'gemeinsam') })
    const DES: DocKey = 'design:art_entwurf2'
    const WB: DocKey = 'design:art_tafel2'
    edit(a, DES, p.id, {
      kind: 'design',
      title: 'App',
      mode: null,
      boards: [{ id: 'start', name: 'Start', group: null, width: 1440, height: 1024 }],
      notes: [note('n1', 'Notiz', 0, 0)],
      html: { start: '<!DOCTYPE html><html><body><h1>Willkommen</h1><p>Text</p></body></html>' }
    })
    edit(a, WB, p.id, { kind: 'design', title: 'Tafel', mode: 'whiteboard', boards: [], notes: [note('w1', 'Ziel', 0, 0), note('w2', 'Weg', 400, 0)], html: {} })
    await a.e.setProject(p.id, true)
    await a.share.add(p.id, BOB, 'editor')
    await settle(a, b)

    // Alice hat beide offen (Stand gemerkt), Bob ändert gleichzeitig und gleicht ab
    const desBase = readDesign('art_entwurf2').version
    const wbBase = readDesign('art_tafel2').version
    const bd = doc(b, DES, p.id) as DesignContent
    edit(b, DES, p.id, { ...bd, html: { start: '<!DOCTYPE html><html><body><h1>Willkommen</h1><p>Text von Bob</p></body></html>' }, notes: [note('n1', 'Notiz', 0, 500)] })
    const bw = doc(b, WB, p.id) as DesignContent
    edit(b, WB, p.id, { ...bw, notes: [note('w1', 'Ziel', 0, 0), note('w2', 'Weg', 400, 900), note('w3', 'Von Bob', 800, 0)] })
    await settle(b, a)
    expect(readDesign('art_entwurf2').version).toBeGreaterThan(desBase)
    expect(readDesign('art_tafel2').version).toBeGreaterThan(wbBase)
    // Anzeige „Gerade auch bearbeitet von …“: Quelle für beide Editoren
    expect(a.e.collabActivity(p.id).filter((x) => x.by === BOB).map((x) => x.doc).sort()).toEqual([DES, WB])

    // Design-Editor speichert auf dem alten Stand: Board-HTML zeichengenau, dieselbe Notiz → eigene Fassung + Hinweis
    const html = changeDesignFromApp('art_entwurf2', { setHtml: [{ id: 'start', html: '<!DOCTYPE html><html><body><h1>Willkommen bei Alice</h1><p>Text</p></body></html>' }], baseVersion: desBase, amend: true }, 'Board „Start“ bearbeitet', 'Du')
    expect(html.merge).toMatchObject({ from: desBase, mergedHtml: ['start'], rebased: ['start'] })
    const moved = changeDesignFromApp('art_entwurf2', { notes: [note('n1', 'Notiz', 700, 0)], baseVersion: desBase, amend: true }, 'Notizen geändert', 'Du')
    expect(moved.merge?.conflicts).toEqual([{ kind: 'note', id: 'n1', label: 'Notiz „Notiz“', kept: 'mine' }])

    // Whiteboard auf altem Stand: neue Notiz + Verbinder; Bobs neue Notiz und seine Verschiebung bleiben
    const wb = changeDesignFromApp(
      'art_tafel2',
      {
        notes: [note('w1', 'Ziel', 0, 0), note('w2', 'Weg', 400, 0), note('w4', 'Von Alice', 0, 600), { id: 'c1', kind: 'connector' as const, text: '', x: 0, y: 0, group: null, from: 'w1', to: 'w4' }],
        baseVersion: wbBase,
        amend: true
      },
      'Notizen geändert',
      'Du'
    )
    expect(wb.merge?.conflicts).toEqual([])
    expect(wb.manifest.notes?.map((n) => `${n.id}:${n.x}:${n.y}`).sort()).toEqual(['c1:0:0', 'w1:0:0', 'w2:400:900', 'w3:800:0', 'w4:0:600'])

    // Abgleich: beide Seiten gleich, alles drin
    await settle(a, b)
    const ra = doc(a, DES, p.id) as DesignContent
    expect(doc(b, DES, p.id)).toEqual(ra)
    expect(ra.html.start).toBe('<!DOCTYPE html><html><body><h1>Willkommen bei Alice</h1><p>Text von Bob</p></body></html>')
    expect(ra.notes.find((n) => n.id === 'n1')).toMatchObject({ x: 700, y: 0 })
    const rw = doc(a, WB, p.id) as DesignContent
    expect(doc(b, WB, p.id)).toEqual(rw)
    expect(rw.mode).toBe('whiteboard')
    expect(rw.notes.map((n) => n.id).sort()).toEqual(['c1', 'w1', 'w2', 'w3', 'w4'])
    expect(b.e.collabActivity(p.id).filter((x) => x.by === ALICE).map((x) => x.doc).sort()).toEqual([DES, WB])
  }, 120_000)
})
