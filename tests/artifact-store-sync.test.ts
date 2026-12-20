// Speicher der Live-Seiten über den Abgleich (echter Server aus server/dist/server.js): Alice und Bob ändern verschiedene
// Einträge desselben Speichers zwischen zwei Abgleichen – danach haben beide alles, Gelöschtes bleibt gelöscht; der
// Admin-Bereich (storeadmin:) läuft als eigenes Dokument mit.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readLocal, writeLocal, type DocKey } from '../src/main/sync/collab-local'
import type { DesignContent, StoreContent } from '../src/main/sync/collab-model'
import { SyncEngine } from '../src/main/sync/engine'
import { OrgService } from '../src/main/sync/orgs'
import { ShareService } from '../src/main/sync/share'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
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
    const m = [...log.slice(after).matchAll(new RegExp(`Anmeldecode für ${email.replace(/\./g, '\\.')}: (\\d{6,10})`, 'g'))].pop()
    if (m) return m[1]
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('Kein Anmeldecode im Server-Log')
}

interface Person { d: Device; e: SyncEngine; share: ShareService; orgs: OrgService }

function person(d: Device): Person {
  const e = new SyncEngine({ repo: d.repo, dataDir: d.dataDir, deviceName: `Gerät ${d.name}`, emitStatus: () => undefined, emitApplied: () => undefined })
  const share = new ShareService(e, { repo: d.repo, emit: () => undefined })
  return { d, e, share, orgs: new OrgService(e, share, d.repo, () => undefined) }
}

async function setup(p: Person, email: string): Promise<void> {
  await p.e.setStorage({ mode: 'server', url: URL_ })
  const at = log.length
  await p.e.requestCode(email)
  await p.e.verifyCode(await codeFor(email, at))
  const { words } = await p.e.createKey()
  await p.e.confirmKey({ 0: words[0], 5: words[5], 9: words[9] })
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

const ART = 'art_live1'
const page: DesignContent = { kind: 'design', title: 'Board', mode: null, boards: [{ id: 'start', name: 'Start', group: null, width: 800, height: 600 }], notes: [], html: { start: '<p>Board</p>\n' } }
const rec = (text: string, owner: string) => JSON.stringify({ data: { text }, owner, by: owner, at: new Date().toISOString() })
function put(p: Person, path: string, value: string, scope = 'store'): void {
  p.d.repo.db
    .prepare('INSERT INTO artifact_store (artifact_id, path, scope, value, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(artifact_id, path) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(ART, path, scope, value, new Date().toISOString())
}
const store = (p: Person, key: DocKey, projectId: string) => (readLocal(p.d.repo, p.d.dataDir, key, projectId) as StoreContent | null)?.records ?? {}

describe.skipIf(!existsSync(SERVER))('Speicher der Live-Seiten im Abgleich (echter Server)', () => {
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

  it('Einträge beider Seiten kommen zusammen, Löschen gilt, Admin-Bereich eigenes Dokument', async () => {
    const a = person(makeDevice(root, 'alice'))
    const b = person(makeDevice(root, 'bob'))
    people.push(a, b)
    await setup(a, ALICE)
    await setup(b, BOB)

    const p = a.d.repo.createProject({ name: 'Gemeinsam', path: join(root, 'gemeinsam') })
    expect(writeLocal(a.d.repo, a.d.dataDir, `design:${ART}`, p.id, page, { author: 'Du' })).toBe(true)
    put(a, 'notizen/n1', rec('Eins', 'alice'))
    put(a, 'ankuendigungen/a1', rec('Hallo Team', 'alice'), 'storeadmin')
    await a.e.setProject(p.id, true)
    await a.share.add(p.id, BOB, 'editor')
    await settle(a, b)
    expect(Object.keys(store(b, `store:${ART}`, p.id))).toEqual(['notizen/n1'])
    expect(Object.keys(store(b, `storeadmin:${ART}`, p.id))).toEqual(['ankuendigungen/a1'])

    // beide ändern ohne Abgleich dazwischen
    put(a, 'notizen/n2', rec('Zwei von Alice', 'alice'))
    put(b, 'notizen/n3', rec('Drei von Bob', 'bob'))
    b.d.repo.db.prepare('DELETE FROM artifact_store WHERE artifact_id = ? AND path = ?').run(ART, 'notizen/n1')
    await settle(a, b)
    const want = ['notizen/n2', 'notizen/n3']
    expect(Object.keys(store(a, `store:${ART}`, p.id)).sort()).toEqual(want)
    expect(store(b, `store:${ART}`, p.id)).toEqual(store(a, `store:${ART}`, p.id))
    expect(JSON.parse(store(a, `store:${ART}`, p.id)['notizen/n3']).owner).toBe('bob')
    // Neue Seite: beide schreiben, bevor einer den Speicher je abgeglichen hat – nichts geht verloren
    const ART2 = 'art_live2'
    expect(writeLocal(a.d.repo, a.d.dataDir, `design:${ART2}`, p.id, { ...page, title: 'Zweite' }, { author: 'Du' })).toBe(true)
    await settle(a, b)
    const put2 = (q: Person, path: string, text: string) =>
      q.d.repo.db.prepare("INSERT INTO artifact_store (artifact_id, path, scope, value, updated_at) VALUES (?, ?, 'store', ?, ?)").run(ART2, path, rec(text, q.d.name), new Date().toISOString())
    put2(a, 'liste/a', 'von Alice')
    put2(b, 'liste/b', 'von Bob')
    await settle(a, b)
    expect(Object.keys(store(a, `store:${ART2}`, p.id)).sort()).toEqual(['liste/a', 'liste/b'])
    expect(Object.keys(store(b, `store:${ART2}`, p.id)).sort()).toEqual(['liste/a', 'liste/b'])

    // Der Server sieht keine Pfade oder Inhalte
    expect(log).not.toContain('notizen/n2')
  })
})
