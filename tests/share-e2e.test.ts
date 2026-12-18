// Ende-zu-Ende für Teilen, Links, Abo und Organisationen: zwei Personen (je eigenes Konto und Gerät) gegen den echten
// Server aus server/dist/server.js (SQLite im Wegwerf-Ordner, Codes im Log). Ohne gebauten Server wird übersprungen.
// Reine Teile (Freigaben, Rotation, Momentaufnahme, Link-Adresse) prüft tests/share-unit.test.ts.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openLink } from '@protocol'
import { BillingService } from '../src/main/sync/billing'
import { SyncEngine } from '../src/main/sync/engine'
import { LinkService } from '../src/main/sync/links'
import { OrgService } from '../src/main/sync/orgs'
import { ShareService } from '../src/main/sync/share'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const PORT = 49000 + Math.floor(Math.random() * 1000)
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

interface Person {
  d: Device
  e: SyncEngine
  share: ShareService
  links: LinkService
  orgs: OrgService
  billing: BillingService
  opened: string[]
}

function person(d: Device): Person {
  const e = new SyncEngine({ repo: d.repo, dataDir: d.dataDir, deviceName: `Gerät ${d.name}`, emitStatus: () => undefined, emitApplied: () => undefined })
  const share = new ShareService(e, { repo: d.repo, emit: () => undefined })
  const links = new LinkService(e, d.repo, () => undefined)
  share.links = links
  const orgs = new OrgService(e, share, d.repo, () => undefined)
  const opened: string[] = []
  const billing = new BillingService(e, async (u) => void opened.push(u))
  return { d, e, share, links, orgs, billing, opened }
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

/** Beide gleichen mehrmals ab (Wartung: Freigaben und Schlüsselwechsel laufen nach dem Abgleich) */
async function settle(...ps: Person[]): Promise<void> {
  for (let i = 0; i < 3; i++)
    for (const p of ps) {
      await p.e.syncNow()
      await p.share.maintain(true)
      await p.orgs.maintain(true)
    }
}

const msgs = (p: Person, projectId: string): string[] =>
  (p.d.repo.db.prepare('SELECT content FROM messages WHERE project_id = ? ORDER BY created_at').all(projectId) as { content: string }[]).map((r) => r.content)

describe.skipIf(!existsSync(SERVER))('Teilen zwischen zwei Personen (echter Server)', () => {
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

  it('teilen, Sicherheitscode, gegenseitig schreiben, Link, entfernen mit Schlüsselwechsel, Organisation', async () => {
    const a = person(makeDevice(root, 'alice'))
    const b = person(makeDevice(root, 'bob'))
    people.push(a, b)

    // Nur lokal: kein Netz, scope local
    const pre = a.d.repo.createProject({ name: 'Vorher', path: join(root, 'vorher') })
    expect((await a.share.get(pre.id)).scope).toBe('local')

    await setup(a, ALICE)
    await setup(b, BOB)

    // Projekt auf A, mit Nachricht
    const p = a.d.repo.createProject({ name: 'Projekt Geheimtitel', path: join(root, 'a-geheim') })
    const t = a.d.repo.createThread({ projectId: p.id, title: 'Thread Vertraulich', harness: 'claude-code' })
    a.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Erste Nachricht von Alice' })
    // Beide haben schon einen Abgleichsstand: Alice' Projekt liegt privat auf dem Server, Bob hat eigene Daten
    // (die Geschichte des geteilten Projekts liegt danach vor Bobs Feed-Stand und muss nachgeladen werden)
    const own = b.d.repo.createProject({ name: 'Bobs eigenes', path: join(root, 'b-eigen') })
    await a.e.setProject(p.id, true)
    await b.e.setProject(own.id, true)
    await settle(a, b)
    expect((a.d.repo.db.prepare('SELECT COUNT(*) AS n FROM sync_pushed').get() as { n: number }).n).toBeGreaterThan(0)

    // Sicherheitscode: beide Seiten sehen denselben
    const codeAtA = await a.share.lookup(BOB)
    const codeAtB = await b.share.lookup(ALICE)
    expect(codeAtA?.safetyCode).toBeTruthy()
    expect(codeAtA?.safetyCode).toBe(codeAtB?.safetyCode)
    expect(await a.share.lookup('niemand@example.invalid')).toBeNull()

    // Falscher (oder inzwischen anderer) Code: wird nicht geteilt
    await expect(a.share.add(p.id, BOB, 'editor', '12345 67890')).rejects.toThrow(/anderen Schlüssel/)
    expect((await a.share.get(p.id)).scope).not.toBe('shared')
    // Teilen mit Bob (Bearbeiten)
    const s1 = await a.share.add(p.id, BOB, 'editor')
    expect(s1.scope).toBe('shared')
    expect(s1.members.map((m) => m.email).sort()).toEqual([ALICE, BOB])
    await settle(a, b)
    const withMe = await b.share.withMe()
    expect(withMe.map((w) => w.projectId)).toContain(p.id)
    expect(withMe.find((w) => w.projectId === p.id)?.from?.email).toBe(ALICE)
    expect(msgs(b, p.id)).toContain('Erste Nachricht von Alice')
    expect(b.d.repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(p.id)).toEqual({ name: 'Projekt Geheimtitel' })
    // Autor: Alice' frühere Nachricht trägt Alice, auch bei Bob
    const authorAt = (x: typeof a, content: string) => JSON.parse((x.d.repo.db.prepare('SELECT meta FROM messages WHERE content = ?').get(content) as { meta: string }).meta).author_email
    expect(authorAt(b, 'Erste Nachricht von Alice')).toBe(ALICE)

    // Bob schreibt, Alice bekommt es
    b.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Antwort von Bob' })
    await settle(b, a)
    expect(msgs(a, p.id)).toContain('Antwort von Bob')
    expect(authorAt(a, 'Antwort von Bob')).toBe(BOB)
    expect(authorAt(a, 'Erste Nachricht von Alice')).toBe(ALICE)

    // Link: Schlüssel nur im Fragment, ohne Anmeldung lesbar, Server sieht keinen Klartext
    const link = await a.links.create(p.id, 7)
    expect(link.url).toMatch(new RegExp(`^${URL_}/l/[^#]+#[A-Za-z0-9_-]{43}$`))
    const [path, key] = link.url!.split('#')
    const id = path.split('/l/')[1]
    const pub = await fetch(`${URL_}/v1/links/${id}/body`)
    expect(pub.status).toBe(200)
    const snap = await openLink(key, decodeURIComponent(id), ((await pub.json()) as { body: string }).body)
    expect(snap.title).toBe('Projekt Geheimtitel')
    expect(JSON.stringify(snap)).not.toContain(root)
    const page = await fetch(`${URL_}/l/${id}`)
    expect(page.status).toBe(200)
    expect(page.headers.get('content-security-policy') ?? '').toContain("default-src 'self'")
    const raw = readFileSync(join(root, 'server.db')).toString('latin1')
    for (const secret of ['Geheimtitel', 'Vertraulich', 'Antwort von Bob', 'Erste Nachricht']) expect(raw).not.toContain(secret)
    expect(await a.links.remove(link.id)).toBe(true)
    expect((await fetch(`${URL_}/v1/links/${id}/body`)).status).toBe(404)

    // Bob als Leser: schreibt nichts mehr hoch
    await a.share.setRole(p.id, (await a.share.get(p.id)).members.find((m) => m.email === BOB)!.account, 'viewer')
    await settle(a, b)
    b.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Bob als Leser' })
    await settle(b, a)
    expect(msgs(a, p.id)).not.toContain('Bob als Leser')

    // Entfernen: Schlüsselwechsel, Neues erreicht Bob nicht mehr, Altes bleibt bei ihm
    const bobAcc = (await a.share.get(p.id)).members.find((m) => m.email === BOB)!.account
    await a.share.remove(p.id, bobAcc)
    await settle(a, b)
    expect((await a.share.get(p.id)).rotationDue).toBe(false)
    a.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Nach dem Entfernen' })
    await settle(a, b)
    expect(msgs(b, p.id)).toContain('Antwort von Bob')
    expect(msgs(b, p.id)).not.toContain('Nach dem Entfernen')
    expect(a.e.status().error).toBeNull()

    // Abo: eigener Server → keine Grenzen
    const bill = await a.billing.get()
    expect(bill.hosted).toBe(false)
    expect(bill.limits.devices).toBeNull()

    // Organisation: anlegen, einladen, annehmen, Schlüssel kommt automatisch, Projekt hinein, Bob liest
    const org = await a.orgs.create('Testfirma')
    await a.orgs.invite(org.id, BOB, 'member')
    const inv = await b.orgs.invites()
    expect(inv).toHaveLength(1)
    await b.orgs.accept(inv[0].id)
    await settle(a, b)
    // Standard-Richtlinie: Schlüssel erst nach bestätigtem Sicherheitscode
    expect((await a.orgs.get(org.id)).members.find((m) => m.email === BOB)?.awaitingKeys).toBe(true)
    const bobInOrg = (await a.orgs.get(org.id)).members.find((m) => m.email === BOB)!
    await expect(a.share.verify(bobAcc, '00000 11111')).rejects.toThrow()
    expect(await a.share.verify(bobAcc, bobInOrg.safetyCode!)).toBe(true)
    await settle(a, b)
    const detail = await a.orgs.get(org.id)
    expect(detail.name).toBe('Testfirma')
    expect(detail.members.find((m) => m.email === BOB)?.awaitingKeys).toBe(false)
    expect((await b.orgs.list()).map((o) => o.name)).toContain('Testfirma')
    const q = a.d.repo.createProject({ name: 'Firmenprojekt', path: join(root, 'a-firma') })
    const qt = a.d.repo.createThread({ projectId: q.id, title: 'Plan', harness: 'claude-code' })
    a.d.repo.addMessage({ projectId: q.id, threadId: qt.id, role: 'user', content: 'Für alle in der Firma' })
    await a.orgs.moveProject(q.id, org.id, null)
    await settle(a, b)
    expect(msgs(b, q.id)).toContain('Für alle in der Firma')
    expect(raw).not.toContain('Testfirma')

    // Mitglied entfernen → nichts Neues mehr
    await a.orgs.removeMember(org.id, detail.members.find((m) => m.email === BOB)!.account)
    await settle(a, b)
    a.d.repo.addMessage({ projectId: q.id, threadId: qt.id, role: 'user', content: 'Nach Austritt' })
    await settle(a, b)
    expect(msgs(b, q.id)).not.toContain('Nach Austritt')
    expect(a.e.status().error).toBeNull()
    expect(b.e.status().error).toBeNull()
  }, 120_000)
})
