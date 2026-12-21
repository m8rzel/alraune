// Ende-zu-Ende für Kommentare an Docs und Designs: Alice teilt ein Projekt mit Bob (Bearbeiten). Kommentare samt Pin,
// Antworten, Erledigt-Status, Bearbeiten und Löschen kommen mit Autor an; Bob mit „Nur kommentieren“ kommentiert, aber
// bearbeitet nicht; mit „Nur lesen“ lehnt der Server Kommentare ab (403); Fälschungen (fremder Autor, fremde Marke,
// anderer Inhalt unter Kommentar-Kennung, fremdes Bearbeiten/Löschen) verwirft Alices Gerät. Echter Server aus
// server/dist/server.js (SQLite im Wegwerf-Ordner).
// Mutationsproben (im Bericht): ohne Lese-Sperre für Kommentar-Kennungen im Server (rights.ts) → „Nur lesen … 403“ rot;
// ohne Marken-Prüfung in applyEntry → „fremde Marke“ rot; ohne Signaturprüfung (comments.ts signedOk) → „fremder Autor“
// rot; ohne Autor-Bindung beim Übernehmen → „fremdes Bearbeiten“ rot; ohne Lösch-Prüfung → „fremdes Löschen“ rot;
// ohne „Kennung ⇔ Kommentar“ in applyEntry → „Yjs unter Kommentar-Kennung“ rot.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import * as Y from 'yjs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { artifactEntryId, b64, commentEntryId, sealJson, sodium } from '../packages/protocol/src/index'
import { readLocal, writeLocal, type DocKey } from '../src/main/sync/collab-local'
import { ingest, type DesignContent, type DocContent } from '../src/main/sync/collab-model'
import { SyncHttpError } from '../src/main/sync/client'
import { commentSigner, findComment, type CommentSyncRecord } from '../src/main/sync/comments'
import { SyncEngine, type ObjectRow } from '../src/main/sync/engine'
import { OrgService } from '../src/main/sync/orgs'
import { ShareService } from '../src/main/sync/share'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const PORT = 52000 + Math.floor(Math.random() * 1000)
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
const read = (p: Person, key: DocKey, projectId: string) => readLocal(p.d.repo, p.d.dataDir, key, projectId)
const edit = (p: Person, key: DocKey, projectId: string, c: DocContent | DesignContent) => expect(writeLocal(p.d.repo, p.d.dataDir, key, projectId, c, { author: 'Du' })).toBe(true)

/** Wie docs.ts/library.ts lokal anlegen (ohne Autor: stempelt der Abgleich) */
function docComment(p: Person, docId: string, body: string, quote = '', parent: string | null = null): string {
  const id = newId('dcm')
  p.d.repo.db
    .prepare('INSERT INTO hub_doc_comments (id, doc_id, version, quote, body, resolved, thread_id, sent_at, created_at, parent_id) VALUES (?, ?, 1, ?, ?, 0, NULL, NULL, ?, ?)')
    .run(id, docId, quote, body, now(), parent)
  return id
}
function pinComment(p: Person, artId: string, body: string, parent: string | null = null): string {
  const id = newId('acm')
  p.d.repo.db
    .prepare(
      'INSERT INTO hub_artifact_comments (id, artifact_id, version, body, delivered_to, thread_id, error, created_at, board_id, anchor, target, x, y, draft, parent_id) VALUES (?, ?, 1, ?, NULL, NULL, NULL, ?, ?, NULL, ?, ?, ?, 0, ?)'
    )
    .run(id, artId, body, now(), parent ? null : 'start', parent ? null : 'h1', parent ? null : 120, parent ? null : 80, parent)
  return id
}
const get = (p: Person, id: string) => findComment(p.d.repo, id)

const design = (note: string): DesignContent => ({
  kind: 'design',
  title: 'Entwurf',
  mode: null,
  boards: [{ id: 'start', name: 'Start', group: null, width: 1440, height: 1024 }],
  notes: [{ id: 'n1', kind: 'note', text: note, x: 0, y: 0, width: 200, group: null }],
  html: { start: '<h1>Start</h1>\n' }
})

describe.skipIf(!existsSync(SERVER))('Kommentare abgleichen (echter Server)', () => {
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

  it('Kommentare mit Autor, „Nur kommentieren“, „Nur lesen“ (403) und Fälschungen', async () => {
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
    const aliceAcc = (await a.e.me()).account
    const bobAcc = (await b.e.me()).account

    // 1. Alice kommentiert Doc (Zitat) und Design (Pin) – kommt bei Bob mit Autor an
    const cDoc = docComment(a, 'doc_vertrag01', 'Bitte Frist ergänzen', 'Fassung Alice')
    const cPin = pinComment(a, 'art_entwurf01', 'Überschrift größer')
    await settle(a, b)
    expect(get(b, cDoc)).toMatchObject({ body: 'Bitte Frist ergänzen', quote: 'Fassung Alice', author_account: aliceAcc, author_email: ALICE, doc: DOC })
    expect(get(b, cPin)).toMatchObject({ body: 'Überschrift größer', board_id: 'start', x: 120, y: 80, target: 'h1', author_account: aliceAcc, doc: DES, delivered_to: null })
    // Alice' eigener Eintrag ist gestempelt und signiert
    expect(get(a, cPin)).toMatchObject({ author_account: aliceAcc })
    expect(get(a, cPin)!.author_sig).toBeTruthy()

    // 2. Bob darf beides nur kommentieren: Antwort und neuer Kommentar kommen an, Bearbeiten nicht
    const info = await a.share.artifactRights(p.id, DES)
    expect(info.members.find((m) => m.email === BOB)!.account).toBe(bobAcc)
    await a.share.setArtifactRight(p.id, DES, bobAcc, 'commenter')
    await a.share.setArtifactRight(p.id, DOC, bobAcc, 'commenter')
    await settle(a, b)
    expect(b.e.lockedDocs(p.id).get(DES)).toBe('commenter')
    const rPin = pinComment(b, 'art_entwurf01', 'Mache ich nicht, aber Vorschlag: 48 px', cPin)
    const bDoc = docComment(b, 'doc_vertrag01', 'Frist steht in §3', 'Fassung Alice')
    b.d.repo.db.prepare('UPDATE hub_artifact_comments SET resolved_at = ?, resolution = ?, state_at = ? WHERE id = ?').run(now(), 'erledigt von Bob', now(), cPin)
    edit(b, DES, p.id, design('Notiz Bob'))
    await settle(b, a)
    expect(get(a, rPin)).toMatchObject({ body: 'Mache ich nicht, aber Vorschlag: 48 px', parent_id: cPin, author_account: bobAcc, author_email: BOB })
    expect(get(a, bDoc)).toMatchObject({ body: 'Frist steht in §3', author_account: bobAcc })
    expect(get(a, cPin)).toMatchObject({ resolution: 'erledigt von Bob', state_by: bobAcc })
    expect(get(a, cPin)!.resolved_at).toBeTruthy()
    expect((read(a, DES, p.id) as DesignContent).notes[0].text).toBe('Notiz Alice')

    // Server: Yjs am Design weiter 403, Kommentar-Kennung angenommen
    const row = b.e.objectRow(p.id) as ObjectRow
    const tagDoc = await b.e.tagFor(row.object_id, DOC)
    const tagDes = await b.e.tagFor(row.object_id, DES)
    const s = await sodium()
    const bobMe = await b.e.me()
    const bobSign = commentSigner(s, bobMe.account, BOB, bobMe.identity.signSecret)
    const post = async (id: string, rec: unknown): Promise<unknown> => {
      const { key, version } = await b.e.currentContentKey(row)
      return b.e
        .http()
        .req('POST', `/v1/objects/${row.object_id}/log`, { entries: [{ id, body: await sealJson(key, rec, `${row.object_id}/${id}`) }], keyVersion: version })
        .then(() => 'ok')
        .catch((e: unknown) => e)
    }
    const hash = () => b64(randomBytes(16))
    // Yjs-Änderung am Design (auf Bobs Stand)
    const state = b.d.repo.db.prepare('SELECT state FROM sync_crdt WHERE object_id = ? AND doc_key = ?').get(row.object_id, DES) as { state: Buffer }
    const yd = new Y.Doc()
    Y.applyUpdate(yd, new Uint8Array(state.state))
    const ups: Uint8Array[] = []
    yd.on('update', (u: Uint8Array) => ups.push(u))
    ingest(yd, design('Gefälscht'), 'local')
    const crdt = { t: 'crdt', v: { project_id: p.id, doc: DES, u: b64(Y.mergeUpdates(ups)) } }
    const yErr = await post(artifactEntryId(tagDes, hash()), crdt)
    expect((yErr as SyncHttpError).status).toBe(403)
    // Yjs unter Kommentar-Kennung: Server nimmt an (sieht den Inhalt nicht), Alice verwirft
    expect(await post(commentEntryId(tagDes, hash()), crdt)).toBe('ok')

    // Kommentar-Datensatz bauen und als Bob signieren (gültige Form)
    const mk = (v: Partial<Extract<CommentSyncRecord, { t: 'comment' }>['v']>, signer = bobSign): CommentSyncRecord => {
      const rec: CommentSyncRecord = {
        t: 'comment',
        v: { id: newId('acm'), project_id: p.id, doc: DES, parent_id: null, kind: 'user', body: 'x', version: 1, quote: '', pin: { board: 'start', x: 1, y: 1, anchor: null, target: null }, created_at: now(), edited_at: null, author: bobAcc, author_email: BOB, sig: '', ...v }
      }
      rec.v.sig = signer.sign(rec)
      return { ...rec, at: now() }
    }
    // fremder Autor: Alice' Konto, Bobs Signatur
    const forgedAuthor = mk({ author: aliceAcc, author_email: ALICE, body: 'Fälschung als Alice' })
    expect(await post(commentEntryId(tagDes, hash()), forgedAuthor)).toBe('ok')
    // fremde Marke: Kommentar zum Doc unter der Marke des Designs
    const wrongTag = mk({ doc: DOC, pin: null, body: 'Falsche Marke' })
    expect(await post(commentEntryId(tagDes, hash()), wrongTag)).toBe('ok')
    // fremdes Bearbeiten: Alice' Kommentar-ID, als Bob signiert
    const takeOver = mk({ id: cPin, body: 'Von Bob überschrieben' })
    expect(await post(commentEntryId(tagDes, hash()), takeOver)).toBe('ok')
    // fremdes Löschen: Bob (kein Besitzer/Admin) löscht Alice' Kommentar
    const del: CommentSyncRecord = { t: 'comment-del', v: { id: cDoc, project_id: p.id, doc: DOC, deleted_at: now(), by: bobAcc, sig: '' } }
    del.v.sig = bobSign.sign(del)
    expect(await post(commentEntryId(tagDoc, hash()), { ...del, at: now() })).toBe('ok')
    // Gegenprobe: ein echter, von Bob signierter Kommentar unter der richtigen Marke gilt
    const honest = mk({ body: 'Ehrlich von Bob' })
    expect(await post(commentEntryId(tagDes, hash()), honest)).toBe('ok')
    await settle(a)
    expect((read(a, DES, p.id) as DesignContent).notes[0].text).toBe('Notiz Alice')
    expect(get(a, forgedAuthor.v.id)).toBeNull()
    expect(get(a, wrongTag.v.id)).toBeNull()
    expect(get(a, cPin)).toMatchObject({ body: 'Überschrift größer', author_account: aliceAcc })
    expect(get(a, cDoc)).toMatchObject({ body: 'Bitte Frist ergänzen' })
    expect(get(a, honest.v.id)).toMatchObject({ body: 'Ehrlich von Bob', author_account: bobAcc })

    // 3. Bearbeiten und Löschen durch den Autor, Löschen durch die Besitzerin
    a.d.repo.db.prepare('UPDATE hub_artifact_comments SET body = ?, edited_at = ?, author_sig = NULL WHERE id = ?').run('Überschrift deutlich größer', now(), cPin)
    b.d.repo.db.prepare('DELETE FROM hub_artifact_comments WHERE id = ?').run(rPin)
    b.d.repo.db.prepare('INSERT INTO hub_comment_tombstones (id, project_id, doc_key, deleted_at) VALUES (?, ?, ?, ?)').run(rPin, p.id, DES, now())
    await settle(a, b)
    expect(get(b, cPin)).toMatchObject({ body: 'Überschrift deutlich größer' })
    expect(get(b, cPin)!.edited_at).toBeTruthy()
    expect(get(a, rPin)).toBeNull()
    a.d.repo.db.prepare('DELETE FROM hub_doc_comments WHERE id = ?').run(bDoc)
    a.d.repo.db.prepare('INSERT INTO hub_comment_tombstones (id, project_id, doc_key, deleted_at) VALUES (?, ?, ?, ?)').run(bDoc, p.id, DOC, now())
    await settle(a, b)
    expect(get(b, bDoc)).toBeNull()

    // 4. „Nur lesen“ am Doc: Bobs neuer Kommentar geht nicht hinaus (kein Fehler), der Server lehnt direkt 403 ab
    await a.share.setArtifactRight(p.id, DOC, bobAcc, 'viewer')
    await settle(a, b)
    expect(b.e.lockedDocs(p.id).get(DOC)).toBe('viewer')
    const blocked = docComment(b, 'doc_vertrag01', 'Darf nicht hinaus')
    const viaDes = pinComment(b, 'art_entwurf01', 'Am Design weiter erlaubt')
    await settle(b, a)
    expect(get(a, blocked)).toBeNull()
    expect(get(a, viaDes)).toMatchObject({ author_account: bobAcc })
    const direct = mk({ doc: DOC, pin: null, body: 'Direkt am gesperrten Doc' })
    const err = await post(commentEntryId(tagDoc, hash()), direct)
    expect(err).toBeInstanceOf(SyncHttpError)
    expect((err as SyncHttpError).status).toBe(403)
  }, 180_000)

  it('Gast sieht Kommentare anderer Mitglieder (Schlüssel ohne Mitgliederliste), nicht deren E-Mail-Adressen', async () => {
    const a = person(makeDevice(root, 'alice2'))
    const b = person(makeDevice(root, 'bob2'))
    const c = person(makeDevice(root, 'carol2'))
    people.push(a, b, c)
    const A2 = 'alice2@example.invalid'
    const B2 = 'bob2@example.invalid'
    const C2 = 'carol2@example.invalid'
    await setup(a, A2)
    await setup(b, B2)
    await setup(c, C2)
    const p = a.d.repo.createProject({ name: 'Mit Gast', path: join(root, 'mit-gast') })
    const DES: DocKey = 'design:art_gast01'
    edit(a, DES, p.id, design('Notiz'))
    await a.e.setProject(p.id, true)
    await a.share.add(p.id, B2, 'editor')
    await a.share.add(p.id, C2, 'guest')
    await settle(a, b, c)
    const bobAcc = (await b.e.me()).account

    // Bob (weder Besitzer noch der Gast selbst) kommentiert – Carol muss seinen Schlüssel trotzdem kennen
    const pin = pinComment(b, 'art_gast01', 'Kommentar von Bob')
    await settle(b, c)
    expect(get(c, pin)).toMatchObject({ body: 'Kommentar von Bob', author_account: bobAcc })
    // Die Mitgliederliste des Gasts bleibt auf Besitzer und ihn selbst beschränkt
    const row = c.e.objectRow(p.id) as ObjectRow
    const members = await c.e.http().req<{ email: string }[]>('GET', `/v1/spaces/${encodeURIComponent(row.space_id)}/members`)
    expect(members.map((m) => m.email)).not.toContain(B2)
    // Die Liste der Signaturschlüssel nennt keine Adressen
    const signers = await c.e.http().req<Record<string, unknown>[]>('GET', `/v1/spaces/${encodeURIComponent(row.space_id)}/signers`)
    expect(signers.some((x) => x.account === bobAcc)).toBe(true)
    expect(JSON.stringify(signers)).not.toContain('@example.invalid')
    expect(JSON.stringify(signers)).not.toContain('boxPublic')
    // Wer nicht Mitglied ist, bekommt die Liste nicht
    const d = person(makeDevice(root, 'dave2'))
    people.push(d)
    await setup(d, 'dave2@example.invalid')
    const outsider = await d.e
      .http()
      .req('GET', `/v1/spaces/${encodeURIComponent(row.space_id)}/signers`)
      .then(() => 'ok')
      .catch((e: unknown) => e)
    expect((outsider as SyncHttpError).status).toBe(404)
  }, 180_000)
})
