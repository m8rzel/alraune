// Ende-zu-Ende für Rechte je Artefakt: Alice teilt ein Projekt mit Bob (Bearbeiten) und stellt ein Doc für Bob auf
// „Nur lesen“. Bobs Engine sendet dort nichts, der Server lehnt direkte Schreibversuche ab, eine Fälschung unter der
// Marke eines freien Artefakts verwirft Alices Gerät. Das Design daneben bleibt gemeinsam bearbeitbar. Echter Server
// aus server/dist/server.js (SQLite im Wegwerf-Ordner).
// Mutationsproben: ohne checkArtifactWrite im Server schlägt „Server lehnt …“ fehl; ohne die Marken-Prüfung in
// applyEntry übernimmt Alice die Fälschung; ohne lockedDocs beim Ingest landet Bobs Änderung als 403 im Abgleich-Fehler.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import * as Y from 'yjs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { artifactEntryId, b64, sealJson } from '../packages/protocol/src/index'
import { readLocal, writeLocal, type DocKey } from '../src/main/sync/collab-local'
import { ingest, type DesignContent, type DocContent } from '../src/main/sync/collab-model'
import { SyncHttpError } from '../src/main/sync/client'
import { SyncEngine, type ObjectRow } from '../src/main/sync/engine'
import { OrgService } from '../src/main/sync/orgs'
import { ShareService } from '../src/main/sync/share'
import { assertArtifactWritable, setArtifactGuard } from '../src/main/sync/artifact-guard'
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

const read = (p: Person, key: DocKey, projectId: string) => readLocal(p.d.repo, p.d.dataDir, key, projectId)
const edit = (p: Person, key: DocKey, projectId: string, c: DocContent | DesignContent) => expect(writeLocal(p.d.repo, p.d.dataDir, key, projectId, c, { author: 'Du' })).toBe(true)

const design = (note: string): DesignContent => ({
  kind: 'design',
  title: 'Entwurf',
  mode: null,
  boards: [{ id: 'start', name: 'Start', group: null, width: 1440, height: 1024 }],
  notes: [{ id: 'n1', kind: 'note', text: note, x: 0, y: 0, width: 200, group: null }],
  html: { start: '<h1>Start</h1>\n' }
})

describe.skipIf(!existsSync(SERVER))('Rechte je Artefakt (echter Server)', () => {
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

  it('Nur lesen an einem Doc: nichts wird gesendet, Server lehnt ab, Fälschung wird verworfen, Design bleibt frei', async () => {
    const a = person(makeDevice(root, 'alice'))
    const b = person(makeDevice(root, 'bob'))
    people.push(a, b)
    await setup(a, ALICE)
    await setup(b, BOB)

    const p = a.d.repo.createProject({ name: 'Gemeinsam', path: join(root, 'gemeinsam') })
    const DOC: DocKey = 'doc:doc_vertrag01'
    const DES: DocKey = 'design:art_entwurf01'
    edit(a, DOC, p.id, { kind: 'doc', title: 'Vertrag', text: 'Fassung Alice\n' })
    edit(a, DES, p.id, design('Notiz Alice'))
    await a.e.setProject(p.id, true)
    await a.share.add(p.id, BOB, 'editor')
    await settle(a, b)
    expect(read(b, DOC, p.id)).toEqual({ kind: 'doc', title: 'Vertrag', text: 'Fassung Alice\n' })

    // Ohne Einschränkung: Bob sieht keinen Knopf-Grund, Alice verwaltet
    const before = await a.share.artifactRights(p.id, DOC)
    expect(before).toMatchObject({ shared: true, canManage: true, mine: null, everyone: null })
    expect(before.members.find((m) => m.email === BOB)).toMatchObject({ role: 'editor', restricted: null, exempt: false })
    expect(before.members.find((m) => m.email === ALICE)).toMatchObject({ exempt: true })

    // Alice: Bob darf das Doc nur lesen
    const bobAccount = before.members.find((m) => m.email === BOB)!.account
    const after = await a.share.setArtifactRight(p.id, DOC, bobAccount, 'viewer')
    expect(after.members.find((m) => m.email === BOB)!.restricted).toBe('viewer')
    // Owner nicht einschränkbar (Server 403)
    await expect(a.share.setArtifactRight(p.id, DOC, before.members.find((m) => m.self)!.account, 'viewer')).rejects.toThrow()
    await settle(a, b)
    expect(b.e.lockedDocs(p.id).get(DOC)).toBe('viewer')
    expect(b.e.lockedDocs(p.id).has(DES)).toBe(false)
    expect(b.share.artifactAccess(p.id, DOC)).toEqual({ restricted: 'viewer' })
    const bobView = await b.share.artifactRights(p.id, DOC)
    expect(bobView).toMatchObject({ shared: true, canManage: false, mine: 'viewer' })
    // Bob sieht keine Konto-Kennungen anderer in den Rechten
    expect(bobView.members.every((m) => m.restricted === null || m.self)).toBe(true)

    // Lokale Sperre beim Speichern (in der App gesetzt über registerShareIpc)
    setArtifactGuard((pid, key) => b.e.lockedDocs(pid).get(key) ?? null)
    expect(() => assertArtifactWritable(p.id, DOC)).toThrow(/nur lesen/)
    expect(() => assertArtifactWritable(p.id, DES)).not.toThrow()
    setArtifactGuard(null)

    // Bob ändert trotzdem lokal (z. B. älterer Stand) – und das Design: nur das Design kommt bei Alice an, kein Fehler
    edit(b, DOC, p.id, { kind: 'doc', title: 'Vertrag', text: 'Fassung Bob\n' })
    edit(b, DES, p.id, design('Notiz Bob'))
    await settle(b, a)
    expect(read(a, DOC, p.id)).toEqual({ kind: 'doc', title: 'Vertrag', text: 'Fassung Alice\n' })
    expect((read(a, DES, p.id) as DesignContent).notes[0].text).toBe('Notiz Bob')

    // Server lehnt einen direkten Schreibversuch mit der Marke des Docs ab
    const row = b.e.objectRow(p.id) as ObjectRow
    const tagDoc = await b.e.tagFor(row.object_id, DOC)
    const tagDes = await b.e.tagFor(row.object_id, DES)
    const hash = b64(new Uint8Array(16).fill(7))
    const { key, version } = await b.e.currentContentKey(row)
    // Yjs-Änderung, die das Doc auf „Gefälscht“ setzt (auf Bobs Stand des Docs)
    const state = b.d.repo.db.prepare('SELECT state FROM sync_crdt WHERE object_id = ? AND doc_key = ?').get(row.object_id, DOC) as { state: Buffer }
    const yd = new Y.Doc()
    Y.applyUpdate(yd, new Uint8Array(state.state))
    const ups: Uint8Array[] = []
    yd.on('update', (u: Uint8Array) => ups.push(u))
    ingest(yd, { kind: 'doc', title: 'Vertrag', text: 'Gefälscht\n' }, 'local')
    const update = Y.mergeUpdates(ups)
    const rec = { t: 'crdt', v: { project_id: p.id, doc: DOC, u: b64(update) } }
    const direct = artifactEntryId(tagDoc, hash)
    const err = await b.e
      .http()
      .req('POST', `/v1/objects/${row.object_id}/log`, { entries: [{ id: direct, body: await sealJson(key, rec, `${row.object_id}/${direct}`) }], keyVersion: version })
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SyncHttpError)
    expect((err as SyncHttpError).status).toBe(403)
    // Ohne Marke (wie ein älterer Client) ebenfalls abgelehnt
    const legacy = 'yjs-' + hash
    const err2 = await b.e
      .http()
      .req('POST', `/v1/objects/${row.object_id}/log`, { entries: [{ id: legacy, body: await sealJson(key, rec, `${row.object_id}/${legacy}`) }], keyVersion: version })
      .catch((e: unknown) => e)
    expect((err2 as SyncHttpError).status).toBe(403)
    // Unter der Marke des freien Designs nimmt der Server es an – Alices Gerät verwirft es (Marke passt nicht zum Inhalt)
    const forged = artifactEntryId(tagDes, hash)
    await b.e.http().req('POST', `/v1/objects/${row.object_id}/log`, { entries: [{ id: forged, body: await sealJson(key, rec, `${row.object_id}/${forged}`) }], keyVersion: version })
    await settle(a)
    expect(read(a, DOC, p.id)).toEqual({ kind: 'doc', title: 'Vertrag', text: 'Fassung Alice\n' })

    // Alice ändert das Doc: kommt bei Bob an (seine lokale Fassung wird überschrieben, bleibt im Verlauf)
    edit(a, DOC, p.id, { kind: 'doc', title: 'Vertrag', text: 'Fassung Alice 2\n' })
    await settle(a, b)
    expect(read(b, DOC, p.id)).toEqual({ kind: 'doc', title: 'Vertrag', text: 'Fassung Alice 2\n' })

    // Aufheben: Bob bearbeitet wieder, Alice bekommt es
    await a.share.setArtifactRight(p.id, DOC, bobAccount, null)
    await settle(a, b)
    expect(b.e.lockedDocs(p.id).has(DOC)).toBe(false)
    edit(b, DOC, p.id, { kind: 'doc', title: 'Vertrag', text: 'Fassung Alice 2\nErgänzt von Bob\n' })
    await settle(b, a)
    expect(read(a, DOC, p.id)).toEqual({ kind: 'doc', title: 'Vertrag', text: 'Fassung Alice 2\nErgänzt von Bob\n' })

    // „Alle mit Schreibrecht“ gilt auch für Bob, nicht für Alice (owner)
    await a.share.setArtifactRight(p.id, DES, '*', 'commenter')
    await settle(a, b)
    expect(b.e.lockedDocs(p.id).get(DES)).toBe('commenter')
    expect(a.e.lockedDocs(p.id).has(DES)).toBe(false)
    edit(a, DES, p.id, design('Notiz Alice 2'))
    await settle(a, b)
    expect((read(b, DES, p.id) as DesignContent).notes[0].text).toBe('Notiz Alice 2')
  }, 120_000)
})
