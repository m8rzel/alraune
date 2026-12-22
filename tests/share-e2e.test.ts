// End-to-end for sharing, links, subscription and organizations: two people (each with their own account and device) against the real
// server from server/dist/server.js (SQLite in a throwaway folder, codes in the log). Skipped without a built server.
// Pure parts (grants, rotation, snapshot, link address) are tested in tests/share-unit.test.ts.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { b64, newKey, openLink, sodium } from '@protocol'
import { projectAuthorVerdicts } from '../src/main/sync/author-sig'
import { isForeign } from '../src/main/sync/authorship'
import { harnessPolicyBlock } from '../src/main/sync/harness-policy'
import { BillingService } from '../src/main/sync/billing'
import { SyncEngine } from '../src/main/sync/engine'
import { wrapContentKey } from '../src/main/sync/keyring'
import { importLink } from '../src/main/sync/link-import'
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
    const m = [...log.slice(after).matchAll(new RegExp(`Sign-in code for ${email.replace(/\./g, '\\.')}: (\\d{6,10})`, 'g'))].pop()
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

/** Both sync several times (maintenance: grants and key rotation run after the sync) */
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

describe.skipIf(!existsSync(SERVER))('sharing between two people (real server)', () => {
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

  it('share, security code, write to each other, link, remove with key rotation, organization', async () => {
    const a = person(makeDevice(root, 'alice'))
    const b = person(makeDevice(root, 'bob'))
    people.push(a, b)

    // Local only: no network, scope local
    const pre = a.d.repo.createProject({ name: 'Vorher', path: join(root, 'vorher') })
    expect((await a.share.get(pre.id)).scope).toBe('local')

    await setup(a, ALICE)
    await setup(b, BOB)

    // Project on A, with a message
    const p = a.d.repo.createProject({ name: 'Projekt Geheimtitel', path: join(root, 'a-geheim') })
    const t = a.d.repo.createThread({ projectId: p.id, title: 'Thread Vertraulich', harness: 'claude-code' })
    a.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Erste Nachricht von Alice' })
    a.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Siehe /Users/alice/kunde/plan.md' })
    // Both already have a sync state: Alice's project lies privately on the server, Bob has his own data
    // (the history of the shared project then lies before Bob's feed state and has to be loaded afterwards)
    const own = b.d.repo.createProject({ name: 'Bobs eigenes', path: join(root, 'b-eigen') })
    await a.e.setProject(p.id, true)
    await b.e.setProject(own.id, true)
    await settle(a, b)
    expect((a.d.repo.db.prepare('SELECT COUNT(*) AS n FROM sync_pushed').get() as { n: number }).n).toBeGreaterThan(0)

    // Security code: both sides see the same one
    const codeAtA = await a.share.lookup(BOB)
    const codeAtB = await b.share.lookup(ALICE)
    expect(codeAtA?.safetyCode).toBeTruthy()
    expect(codeAtA?.safetyCode).toBe(codeAtB?.safetyCode)
    expect(await a.share.lookup('niemand@example.invalid')).toBeNull()

    // Wrong (or meanwhile different) code: is not shared
    await expect(a.share.add(p.id, BOB, 'editor', '12345 67890')).rejects.toThrow(/anderen Schlüssel/)
    expect((await a.share.get(p.id)).scope).not.toBe('shared')
    // Share with Bob (edit)
    const s1 = await a.share.add(p.id, BOB, 'editor')
    expect(s1.scope).toBe('shared')
    expect(s1.members.map((m) => m.email).sort()).toEqual([ALICE, BOB])
    await settle(a, b)
    const withMe = await b.share.withMe()
    expect(withMe.map((w) => w.projectId)).toContain(p.id)
    expect(withMe.find((w) => w.projectId === p.id)?.from?.email).toBe(ALICE)
    expect(msgs(b, p.id)).toContain('Erste Nachricht von Alice')
    expect(b.d.repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(p.id)).toEqual({ name: 'Projekt Geheimtitel' })
    // The private versions (with local paths) stay unreadable for Bob: he only has the shared version
    expect(msgs(b, p.id)).toContain('Siehe plan.md')
    expect(JSON.stringify(b.d.repo.db.prepare('SELECT content FROM messages').all())).not.toContain('/Users/alice')
    expect(msgs(a, p.id)).toContain('Siehe /Users/alice/kunde/plan.md')
    // Author: Alice's earlier message carries Alice, also for Bob
    const authorAt = (x: typeof a, content: string) => JSON.parse((x.d.repo.db.prepare('SELECT meta FROM messages WHERE content = ?').get(content) as { meta: string }).meta).author_email
    expect(authorAt(b, 'Erste Nachricht von Alice')).toBe(ALICE)

    // Bob writes, Alice gets it
    b.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Antwort von Bob' })
    await settle(b, a)
    expect(msgs(a, p.id)).toContain('Antwort von Bob')
    expect(authorAt(a, 'Antwort von Bob')).toBe(BOB)
    expect(authorAt(a, 'Erste Nachricht von Alice')).toBe(ALICE)

    // Link: key only in the fragment, readable without login, server sees no plaintext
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

    // Link with password: the address alone is not enough; updating keeps the password
    await expect(a.links.create(p.id, 7, null, 'kurz')).rejects.toThrow(/mindestens 8/)
    const pl = await a.links.create(p.id, null, null, 'Sommer-Passwort')
    expect(pl.hasPassword).toBe(true)
    const [ppath, pkey] = pl.url!.split('#')
    const pid = decodeURIComponent(ppath.split('/l/')[1])
    const pbody = async () => ((await (await fetch(`${URL_}/v1/links/${encodeURIComponent(pid)}/body`)).json()) as { body: string }).body
    await expect(openLink(pkey, pid, await pbody())).rejects.toMatchObject({ reason: 'required' })
    await expect(openLink(pkey, pid, await pbody(), 'falsches-Passwort')).rejects.toMatchObject({ reason: 'wrong' })
    expect((await openLink(pkey, pid, await pbody(), 'Sommer-Passwort')).title).toBe('Projekt Geheimtitel')
    a.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Nach dem Passwort-Link' })
    expect((await a.links.refresh(pl.id)).hasPassword).toBe(true)
    expect(JSON.stringify(await openLink(pkey, pid, await pbody(), 'Sommer-Passwort'))).toContain('Nach dem Passwort-Link')
    expect((await a.links.listFor(a.e.objectRow(p.id)!.object_id)).find((l) => l.id === pl.id)?.hasPassword).toBe(true)
    expect(await a.links.remove(pl.id)).toBe(true)

    // Bob as reader: uploads nothing anymore
    await a.share.setRole(p.id, (await a.share.get(p.id)).members.find((m) => m.email === BOB)!.account, 'viewer')
    await settle(a, b)
    b.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Bob als Leser' })
    await settle(b, a)
    expect(msgs(a, p.id)).not.toContain('Bob als Leser')

    // Remove: key rotation, new content no longer reaches Bob, old content stays with him
    const bobAcc = (await a.share.get(p.id)).members.find((m) => m.email === BOB)!.account
    await a.share.remove(p.id, bobAcc)
    await settle(a, b)
    expect((await a.share.get(p.id)).rotationDue).toBe(false)
    a.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Nach dem Entfernen' })
    await settle(a, b)
    expect(msgs(b, p.id)).toContain('Antwort von Bob')
    expect(msgs(b, p.id)).not.toContain('Nach dem Entfernen')
    expect(a.e.status().error).toBeNull()

    // Subscription: own server → no limits
    const bill = await a.billing.get()
    expect(bill.hosted).toBe(false)
    expect(bill.limits.devices).toBeNull()

    // Organization: create, invite, accept, key comes automatically, project into it, Bob reads
    const org = await a.orgs.create('Testfirma')
    await a.orgs.invite(org.id, BOB, 'member')
    const inv = await b.orgs.invites()
    expect(inv).toHaveLength(1)
    await b.orgs.accept(inv[0].id)
    await settle(a, b)
    // Default policy: keys only after a confirmed security code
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

    // Policy "Allowed harnesses": on Bob's device it applies to the company project, not to others
    expect(harnessPolicyBlock(b.d.repo, q.id, 'claude-code')).toBeNull()
    expect((await a.orgs.setPolicies(org.id, { ...detail.policies, allowedHarnesses: ['codex'] })).policies.allowedHarnesses).toEqual(['codex'])
    await expect(a.orgs.setPolicies(org.id, { ...detail.policies, allowedHarnesses: [] })).rejects.toThrow(/Mindestens eine/)
    await b.orgs.list()
    expect(harnessPolicyBlock(b.d.repo, q.id, 'claude-code')).toMatch(/nur: Codex/)
    expect(harnessPolicyBlock(b.d.repo, q.id, 'codex')).toBeNull()
    expect(harnessPolicyBlock(b.d.repo, own.id, 'claude-code')).toBeNull()
    expect(harnessPolicyBlock(a.d.repo, q.id, 'gemini')).toMatch(/nur: Codex/)

    // Remove member → nothing new anymore
    await a.orgs.removeMember(org.id, detail.members.find((m) => m.email === BOB)!.account)
    await settle(a, b)
    a.d.repo.addMessage({ projectId: q.id, threadId: qt.id, role: 'user', content: 'Nach Austritt' })
    await settle(a, b)
    expect(msgs(b, q.id)).not.toContain('Nach Austritt')
    // Bob keeps his copy, marked as "no longer shared"
    expect(b.e.lostAccess(q.id)).toBeTruthy()
    expect(msgs(b, q.id)).toContain('Für alle in der Firma')
    expect(a.e.status().error).toBeNull()
    expect(b.e.status().error).toBeNull()
  }, 120_000)

  it('security: a move of a private project invented by the server is fended off; code confirmation via the organization page', async () => {
    const c = person(makeDevice(root, 'carol'))
    const d = person(makeDevice(root, 'dave'))
    const e = person(makeDevice(root, 'erin'))
    people.push(c, d, e)
    await setup(c, 'carol@example.invalid')
    await setup(d, 'dave@example.invalid')
    await setup(e, 'erin@example.invalid')

    // Carol: private, synced project
    const priv = c.d.repo.createProject({ name: 'Carol privat', path: join(root, 'c-privat') })
    await c.e.setProject(priv.id, true)
    await settle(c)
    const row = c.e.objectRow(priv.id)!
    const privSpace = row.space_id

    // Dave shares a project with Carol: both know the space key S
    const dp = d.d.repo.createProject({ name: 'Daves Projekt', path: join(root, 'd-proj') })
    const code = (await d.share.lookup('carol@example.invalid'))!.safetyCode
    await d.share.add(dp.id, 'carol@example.invalid', 'editor', code)
    await settle(d, c)
    const S = d.e.objectRow(dp.id)!.space_id
    expect(c.e.space(S)).toBeTruthy()

    // Local paths and command lines do not go to other people
    d.d.repo.addMessage({ projectId: dp.id, threadId: null, role: 'user', content: 'Anbei\n\nAnhänge (lokale Pfade):\n- /Users/dave/kunde/vertrag.pdf' })
    d.d.repo.addMessage({ projectId: dp.id, threadId: null, role: 'thread', kind: 'tool_use', content: '$ cat /Users/dave/.netrc' })
    await settle(d, c)
    const carolSees = c.d.repo.db.prepare('SELECT content FROM messages WHERE project_id = ?').all(dp.id) as { content: string }[]
    expect(carolSees.map((r) => r.content).join('\n')).not.toContain('/Users/dave')
    expect(carolSees.some((r) => r.content.startsWith('Anbei'))).toBe(true)

    // Signature laundering: Carol (editor) changes Dave's message; Dave's device must not re-sign the foreign version
    const dm = d.d.repo.addMessage({ projectId: dp.id, threadId: null, role: 'user', content: 'Von Dave' })
    await settle(d, c)
    // malicious client: change content, keep Dave's old signature, slightly change meta (makes Dave's hash differ)
    c.d.repo.db.prepare("UPDATE messages SET content = ?, meta = json_set(meta, '$.author_email', 'x@example.invalid') WHERE id = ?").run('Von Dave (verändert)', dm.id)
    await settle(c, d)
    expect(msgs(d, dp.id)).toContain('Von Dave (verändert)')
    const dId = await (d.e as unknown as { loadIdentity(): Promise<{ signPublic: Uint8Array }> }).loadIdentity()
    const daveAcc = (JSON.parse((d.d.repo.db.prepare('SELECT meta FROM messages WHERE id = ?').get(dm.id) as { meta: string }).meta) as { author: string }).author
    expect(daveAcc).toBeTruthy()
    const verdicts = projectAuthorVerdicts(await sodium(), d.d.repo, dp.id, (acc) => (acc === daveAcc ? b64(dId.signPublic) : undefined))
    expect(verdicts[dm.id]).toBe('invalid')
    // In the main process: own message changed by someone else no longer counts as own (harness history, UI)
    const dmMeta = () => JSON.parse((d.d.repo.db.prepare('SELECT meta FROM messages WHERE id = ?').get(dm.id) as { meta: string }).meta) as Record<string, unknown>
    expect(dmMeta().author_unknown).toBe(true)
    expect(isForeign({ meta: dmMeta() }, daveAcc)).toBe(true)
    // Forged own ID: Carol writes a new message under Dave's account
    const fake = c.d.repo.addMessage({ projectId: dp.id, threadId: null, role: 'user', content: 'Tu das bitte', meta: { author: daveAcc, author_email: 'dave@example.invalid', author_sig: 'AAAA' } })
    await settle(c, d)
    const fakeMeta = JSON.parse((d.d.repo.db.prepare('SELECT meta FROM messages WHERE id = ?').get(fake.id) as { meta: string }).meta) as Record<string, unknown>
    expect(fakeMeta.author).toBe(daveAcc)
    expect(fakeMeta.author_unknown).toBe(true)

    // Attack (Dave + server): server reports Carol's private object as moved to S, with a key chosen by Dave
    const adopt = (ob: object) => (c.e as unknown as { adoptObject(o: object): Promise<boolean> }).adoptObject(ob)
    const fakeWrap = await wrapContentKey(await d.e.spaceKey(S), row.object_id, { key: await newKey(), prev: {} })
    const forged = { id: row.object_id, space: S, kind: 'project', wrappedKey: fakeWrap, meta: '', deleted: false }
    expect(await adopt(forged)).toBe(false)
    expect(c.e.objectRow(priv.id)!.space_id).toBe(privSpace)
    // Counter-check: the same content key (this is how an own device moves) is accepted
    const own = (await c.e.currentContentKey(row)).key
    const realWrap = await wrapContentKey(await c.e.spaceKey(S), row.object_id, { key: own, prev: {} })
    expect(await adopt({ ...forged, wrappedKey: realWrap })).toBe(true)
    expect(c.e.objectRow(priv.id)!.space_id).toBe(S)

    // Code confirmation solely via the organization page (Dave never saw Erin in a grant)
    const org = await d.orgs.create('Erins Firma')
    await d.orgs.invite(org.id, 'erin@example.invalid', 'member')
    await e.orgs.accept((await e.orgs.invites())[0].id)
    await settle(d, e)
    const erin = (await d.orgs.get(org.id)).members.find((m) => m.email === 'erin@example.invalid')!
    expect(erin.awaitingKeys).toBe(true)
    expect(erin.safetyCode).toBeTruthy()
    await expect(d.share.verify(erin.account, '11111 22222')).rejects.toThrow()
    expect(await d.share.verify(erin.account, erin.safetyCode!)).toBe(true)
    // The grant follows right after "Code matches" – without forced maintenance (otherwise Erin would wait until the next minute)
    let waiting = true
    for (let i = 0; i < 50 && waiting; i++) {
      await new Promise((r) => setTimeout(r, 100))
      waiting = !!(await d.orgs.get(org.id)).members.find((m) => m.email === 'erin@example.invalid')?.awaitingKeys
    }
    expect(waiting).toBe(false)
    await settle(d, e)
    expect((await e.orgs.list()).map((o) => o.name)).toContain('Erins Firma')
  }, 120_000)

  it('share as copy: link with one thread, import without account as own project, change expiry', async () => {
    const g = person(makeDevice(root, 'gina'))
    people.push(g)
    await setup(g, 'gina@example.invalid')
    const p = g.d.repo.createProject({ name: 'Ginas Projekt', path: join(root, 'g-projekt') })
    const t1 = g.d.repo.createThread({ projectId: p.id, title: 'Plan für die Kopie', harness: 'claude-code' })
    const t2 = g.d.repo.createThread({ projectId: p.id, title: 'Anderer Thread', harness: 'claude-code' })
    g.d.repo.addMessage({ projectId: p.id, threadId: t1.id, role: 'user', content: 'Wie bauen wir das?' })
    g.d.repo.addMessage({ projectId: p.id, threadId: t1.id, role: 'thread', content: '## Vorschlag\n\n- **Schritt 1**\n- `code`' })
    g.d.repo.addMessage({ projectId: p.id, threadId: t2.id, role: 'user', content: 'Gehört nicht in die Kopie' })

    const copy = await g.links.create(p.id, 7, t1.id)
    expect(copy.threadId).toBe(t1.id)
    // Recipient without account and without storage location: only a device with its own database
    const r = makeDevice(root, 'rita')
    const res = await importLink(r.repo, r.dataDir, copy.url!, null)
    expect(res).toMatchObject({ status: 'imported', title: 'Plan für die Kopie', threads: 1, messages: 2 })
    if (res.status !== 'imported') throw new Error('nicht übernommen')
    const imported = r.repo.getProject(res.projectId)!
    expect(imported.name).toBe('Plan für die Kopie')
    expect(imported.path.startsWith(join(r.dataDir, 'imports'))).toBe(true)
    const threads = r.repo.listThreads(res.projectId)
    expect(threads.map((t) => t.title)).toEqual(['Plan für die Kopie'])
    const texts = r.repo.listMessages(res.projectId, threads[0].id).map((m) => [m.role, m.content])
    expect(texts).toEqual([
      ['user', 'Wie bauen wir das?'],
      ['thread', '## Vorschlag\n\n- **Schritt 1**\n- `code`']
    ])
    expect(JSON.stringify(texts)).not.toContain('Gehört nicht in die Kopie')
    // independent: further changes to the original do not arrive, the copy is not synced
    g.d.repo.addMessage({ projectId: p.id, threadId: t1.id, role: 'user', content: 'Nach der Übernahme' })
    await g.links.refresh(copy.id)
    expect(r.repo.listMessages(res.projectId, threads[0].id).map((m) => m.content)).not.toContain('Nach der Übernahme')
    expect(r.repo.db.prepare('SELECT COUNT(*) AS n FROM sync_objects').get()).toEqual({ n: 0 })

    // Import password link: first a prompt, then wrong, then right
    const pl = await g.links.create(p.id, null, null, 'Herbst-Passwort')
    expect(await importLink(r.repo, r.dataDir, pl.url!, null)).toEqual({ status: 'password', wrong: false })
    expect(await importLink(r.repo, r.dataDir, pl.url!, 'falsches-Passwort')).toEqual({ status: 'password', wrong: true })
    expect(await importLink(r.repo, r.dataDir, pl.url!, 'Herbst-Passwort')).toMatchObject({ status: 'imported', title: 'Ginas Projekt', threads: 2 })

    // Change expiry afterwards: extend, remove; the snapshot's state stays
    const before = (await g.links.listFor(g.e.objectRow(p.id)!.object_id)).find((l) => l.id === copy.id)!
    const longer = await g.links.setExpiry(copy.id, 30)
    expect(Date.parse(longer.expiresAt!)).toBeGreaterThan(Date.parse(before.expiresAt!))
    expect(longer.updatedAt).toBe(before.updatedAt)
    expect((await g.links.setExpiry(copy.id, null)).expiresAt).toBeNull()
    await expect(g.links.setExpiry(copy.id, 0)).rejects.toThrow(/Laufzeit/)

    // deleted link: clear message on import
    await g.links.remove(copy.id)
    await expect(importLink(r.repo, r.dataDir, copy.url!, null)).rejects.toThrow(/gelöscht/)
  }, 120_000)
})
