// Emergency access of an organization in 3 parts against the real server (server/dist/server.js, SQLite in a throwaway folder):
// set up, split, confirm with part check, restore from 2 parts; foreign or wrong parts are
// rejected because the derived identity does not match the stored one. Plus: owner gone → an admin takes over access
// with 2 parts and reads the projects; a server that slips in a foreign emergency identity is rejected.
// Skipped without a built server.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { deriveIdentity, endorseRecovery, entropyToWords, publicIdentity, recoveryToEntropy } from '@protocol'
import { SyncEngine } from '../src/main/sync/engine'
import { t } from '@shared/i18n'
import { OrgService, RECOVERY_BAD_SIG, RECOVERY_REVOKED, RECOVERY_UNTRUSTED } from '../src/main/sync/orgs'
import { ShareService } from '../src/main/sync/share'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const PORT = 50000 + Math.floor(Math.random() * 1000)
const URL_ = `http://127.0.0.1:${PORT}`
const EMAIL = 'owner@example.invalid'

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
const people: Person[] = []

async function person(name: string, email: string, now?: () => number): Promise<Person> {
  const d = makeDevice(root, name)
  const e = new SyncEngine({ repo: d.repo, dataDir: d.dataDir, deviceName: `Gerät ${name}`, emitStatus: () => undefined, emitApplied: () => undefined, now })
  const share = new ShareService(e, { repo: d.repo, emit: () => undefined })
  const orgs = new OrgService(e, share, d.repo, () => undefined)
  people.push({ d, e, share, orgs })
  await e.setStorage({ mode: 'server', url: URL_ })
  const at = log.length
  await e.requestCode(email)
  await e.verifyCode(await codeFor(email, at))
  const key = await e.createKey()
  await e.confirmKey({ 0: key.words[0], 5: key.words[5], 9: key.words[9] })
  return people[people.length - 1]
}

async function settle(...ps: Person[]): Promise<void> {
  for (let i = 0; i < 2; i++)
    for (const p of ps) {
      await p.e.syncNow()
      await p.share.maintain(true)
      await p.orgs.maintain(true)
    }
}

/** Organization of `owner`, `other` invited and accepted (waiting for keys) */
async function orgWith(owner: Person, name: string, other: Person, email: string, role: 'admin' | 'member'): Promise<string> {
  const org = await owner.orgs.create(name)
  await owner.orgs.invite(org.id, email, role)
  await other.orgs.accept((await other.orgs.invites()).find(() => true)!.id)
  return org.id
}

/** Change the server database directly – stands in for a malicious server */
async function serverDb<T>(fn: (db: import('node:sqlite').DatabaseSync) => T): Promise<T> {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(root, 'server.db'))
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    return fn(db)
  } finally {
    db.close()
  }
}

const msgs = (p: Person, projectId: string): string[] =>
  (p.d.repo.db.prepare('SELECT content FROM messages WHERE project_id = ? ORDER BY created_at').all(projectId) as { content: string }[]).map((r) => r.content)

describe.skipIf(!existsSync(SERVER))('emergency access in 3 parts (real server)', () => {
  let e: SyncEngine | null = null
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
    e?.stop()
    for (const p of people) p.e.stop()
    proc?.kill()
  })

  it('split, confirm, restore with 2 parts', async () => {
    const d = makeDevice(root, 'A')
    e = new SyncEngine({ repo: d.repo, dataDir: d.dataDir, deviceName: 'Gerät A', emitStatus: () => undefined, emitApplied: () => undefined })
    const share = new ShareService(e, { repo: d.repo, emit: () => undefined })
    const orgs = new OrgService(e, share, d.repo, () => undefined)
    await e.setStorage({ mode: 'server', url: URL_ })
    const at = log.length
    await e.requestCode(EMAIL)
    await e.verifyCode(await codeFor(EMAIL, at))
    const key = await e.createKey()
    await e.confirmKey({ 0: key.words[0], 5: key.words[5], 9: key.words[9] })

    const org = await orgs.create('Notfallfirma')
    const { words } = await orgs.createRecovery(org.id)
    expect(orgs.recoveryWords(org.id)).toEqual(words)
    const { parts } = await orgs.splitRecovery(org.id)
    expect(parts).toHaveLength(3)
    // Second call returns the same parts (otherwise distributed PDFs would not fit together)
    expect((await orgs.splitRecovery(org.id)).parts).toEqual(parts)
    expect(orgs.recoveryPart(org.id, 2)?.tag).toBe(parts[2].tag)
    // Check against part 2: the 24 words do not count there
    await expect(orgs.confirmRecovery(org.id, { 0: words[0], 1: words[1], 2: words[2] }, 1)).rejects.toThrow(/stimmen nicht/)
    const p = parts[1].words
    const detail = await orgs.confirmRecovery(org.id, { 3: p[3], 10: p[10], 20: p[20] }, 1)
    expect(detail.hasRecovery).toBe(true)
    // After setup nothing is left in memory
    expect(orgs.recoveryWords(org.id)).toBeNull()
    expect(orgs.recoveryPart(org.id, 0)).toBeNull()

    const input = parts.map((x) => ({ tag: x.tag, words: x.words.join(' ') }))
    expect((await orgs.restoreRecovery(org.id, [input[2], input[0]])).words).toEqual(words)
    expect((await orgs.restoreRecovery(org.id, [input[1], input[2]])).words).toEqual(words)
    await expect(orgs.restoreRecovery(org.id, [input[0]])).rejects.toThrow(/mindestens 2/)
    // Also with the 24 words in one piece (for whoever kept the emergency access unsplit)
    expect((await orgs.restoreRecoveryWords(org.id, words.join(' '))).words).toEqual(words)
    await expect(orgs.restoreRecoveryWords(org.id, input[0].words)).rejects.toThrow(/gehören nicht zum Notfall-Zugang/)
    await expect(orgs.restoreRecoveryWords(org.id, words.slice(0, 23).join(' '))).rejects.toThrow(/Tippfehler/)

    // Parts of another setup (here: newly set up) no longer fit
    await orgs.createRecovery(org.id)
    const fresh = (await orgs.splitRecovery(org.id)).parts
    const f = fresh.map((x) => ({ tag: x.tag, words: x.words.join(' ') }))
    await orgs.confirmRecovery(org.id, { 1: fresh[0].words[1], 2: fresh[0].words[2], 3: fresh[0].words[3] }, 0)
    await expect(orgs.restoreRecovery(org.id, [input[0], input[1]])).rejects.toThrow(/passen nicht zum Notfall-Zugang/)
    const other = f.find((x) => x.tag !== input[0].tag)!
    await expect(orgs.restoreRecovery(org.id, [input[0], other])).rejects.toThrow(/passen nicht zum Notfall-Zugang/)
    expect((await orgs.restoreRecovery(org.id, [f[0], f[2]])).words).toHaveLength(24)
  })
  it('owner gone: admin combines 2 parts, gets the keys and reads the organization\'s projects', async () => {
    const owner = await person('owner2', 'inhaber@example.invalid')
    // The admin device's clock runs two hours ahead: the proof (valid for 5 minutes) follows the server's clock
    const admin = await person('admin2', 'admin@example.invalid', () => Date.now() + 2 * 3_600_000)
    const orgId = await orgWith(owner, 'Weiterfirma', admin, 'admin@example.invalid', 'admin')
    // Project with a message into the organization
    const p = owner.d.repo.createProject({ name: 'Firmengeheimnis', path: join(root, 'owner2-projekt') })
    const t = owner.d.repo.createThread({ projectId: p.id, title: 'Plan', harness: 'claude-code' })
    owner.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Nur für die Firma' })
    await owner.orgs.moveProject(p.id, orgId, null)
    await owner.orgs.createRecovery(orgId)
    const parts = (await owner.orgs.splitRecovery(orgId)).parts
    await owner.orgs.confirmRecovery(orgId, { 2: parts[0].words[2], 7: parts[0].words[7], 11: parts[0].words[11] }, 0)
    await settle(owner, admin)
    // The emergency identity is a member of the space but does not appear as a person in the share dialog
    expect((await owner.share.members(owner.e.objectRow(p.id)!.space_id)).map((m) => m.account)).toContain(`org-recovery:${orgId}`)
    expect((await owner.share.get(p.id)).members.map((m) => m.account)).not.toContain(`org-recovery:${orgId}`)
    // Security code never compared: the admin waits for keys and sees nothing
    expect((await owner.orgs.get(orgId)).members.find((m) => !m.self)?.awaitingKeys).toBe(true)
    expect(admin.d.repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(p.id)).toBeUndefined()

    // Owner gone (device lost)
    owner.e.stop()
    const input = parts.map((x) => ({ tag: x.tag, words: x.words.join(' ') }))
    // wrong part: nothing happens
    const foreign = { tag: input[1].tag, words: input[0].words }
    await expect(admin.orgs.restoreRecovery(orgId, [input[0], foreign])).rejects.toThrow(/passen nicht|Tippfehler/)
    const r = await admin.orgs.restoreRecovery(orgId, [input[2], input[1]])
    expect(r.words).toHaveLength(24)
    expect(r.regained.spaces).toBe(1)
    expect(r.regained.projects).toBe(1)

    // Access is back: project and message readable, organization name decrypted, keys stored
    expect(admin.d.repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(p.id)).toEqual({ name: 'Firmengeheimnis' })
    expect(msgs(admin, p.id)).toContain('Nur für die Firma')
    const d = await admin.orgs.get(orgId)
    expect(d.name).toBe('Weiterfirma')
    expect(d.members.find((m) => m.self)?.awaitingKeys).toBe(false)
    expect(d.recoveryProblem).toBeNull()
    // The server saw no plaintext in the process
    const raw = await serverDb((db) => JSON.stringify([db.prepare('SELECT * FROM log').all(), db.prepare('SELECT * FROM orgs').all(), db.prepare('SELECT * FROM space_members').all()]))
    expect(raw).not.toContain('Firmengeheimnis')
    expect(raw).not.toContain('Nur für die Firma')
    expect(raw).not.toContain('Weiterfirma')
    // And the admin can manage again: create a team, the emergency identity comes along into it
    const withTeam = await admin.orgs.createTeam(orgId, 'Neues Team')
    const team = withTeam.teams.find((x) => x.name === 'Neues Team')!
    expect((await admin.share.members(team.id)).map((m) => m.account)).toContain(`org-recovery:${orgId}`)
    // Emergency access once more: in the team it created itself the admin stays owner (no downgrade, no abort)
    const again = await admin.orgs.restoreRecovery(orgId, [input[0], input[2]])
    expect(again.regained.spaces).toBe(2)
    const roles = await serverDb((db) => db.prepare("SELECT role FROM space_members WHERE space_id = ? AND account_id NOT LIKE 'org-recovery:%'").all(team.id))
    expect(roles).toEqual([{ role: 'owner' }])
  })

  it('owner gone: admin takes over with the full 24 words; wrong words give no access', async () => {
    const owner = await person('owner4', 'gruender@example.invalid')
    const admin = await person('admin4', 'stellv@example.invalid')
    const orgId = await orgWith(owner, 'Wortfirma', admin, 'stellv@example.invalid', 'admin')
    const p = owner.d.repo.createProject({ name: 'Wortgeheimnis', path: join(root, 'owner4-projekt') })
    const t = owner.d.repo.createThread({ projectId: p.id, title: 'Plan', harness: 'claude-code' })
    owner.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Nur mit 24 Wörtern' })
    await owner.orgs.moveProject(p.id, orgId, null)
    const { words } = await owner.orgs.createRecovery(orgId)
    await owner.orgs.confirmRecovery(orgId, { 1: words[1], 8: words[8], 20: words[20] })
    await settle(owner, admin)
    expect(admin.d.repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(p.id)).toBeUndefined()
    owner.e.stop()

    // Typo (checksum) → rejected
    // a swapped word that really violates the checksum (by chance it matches in about 1 in 256 cases)
    const typo = [...words]
    for (const w of ['abandon', 'ability', 'able', 'about', 'above', 'absent', 'absorb', 'abstract']) {
      if (w === words[5]) continue
      typo[5] = w
      try {
        recoveryToEntropy(typo.join(' '))
      } catch {
        break
      }
    }
    expect(() => recoveryToEntropy(typo.join(' '))).toThrow()
    await expect(admin.orgs.restoreRecoveryWords(orgId, typo.join(' '))).rejects.toThrow(/Tippfehler/)
    // Valid 24 words, but different ones (e.g. old copy) → rejected, nothing taken over
    await expect(admin.orgs.restoreRecoveryWords(orgId, entropyToWords(randomBytes(32)))).rejects.toThrow(/gehören nicht zum Notfall-Zugang/)
    // Too few words
    await expect(admin.orgs.restoreRecoveryWords(orgId, words.slice(0, 23).join(' '))).rejects.toThrow(/Tippfehler/)
    expect(admin.d.repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(p.id)).toBeUndefined()
    expect((await admin.orgs.get(orgId)).members.find((m) => m.self)?.awaitingKeys).toBe(true)

    // Correct words, also with capitalization and extra spaces
    const r = await admin.orgs.restoreRecoveryWords(orgId, `  ${words.join('   ').toUpperCase()} `)
    expect(r.words).toEqual(words)
    expect(r.regained).toEqual({ spaces: 1, projects: 1 })
    expect(admin.d.repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(p.id)).toEqual({ name: 'Wortgeheimnis' })
    expect(msgs(admin, p.id)).toContain('Nur mit 24 Wörtern')
    const d = await admin.orgs.get(orgId)
    expect(d.name).toBe('Wortfirma')
    expect(d.members.find((m) => m.self)?.awaitingKeys).toBe(false)
  })

  it('24 words: a plain member may not use the emergency access', async () => {
    const owner = await person('owner5', 'leitung@example.invalid')
    const member = await person('member5', 'mitglied@example.invalid')
    const orgId = await orgWith(owner, 'Rollenfirma', member, 'mitglied@example.invalid', 'member')
    const { words } = await owner.orgs.createRecovery(orgId)
    await owner.orgs.confirmRecovery(orgId, { 0: words[0], 1: words[1], 2: words[2] })
    await settle(owner, member)
    await expect(member.orgs.restoreRecoveryWords(orgId, words.join(' '))).rejects.toThrow(/nur Besitzer und Admins/)
  })

  it('server slips in a foreign emergency identity: admin device rejects it and gives it no keys', async () => {
    const owner = await person('owner3', 'chefin@example.invalid')
    const admin = await person('admin3', 'vize@example.invalid')
    const orgId = await orgWith(owner, 'Prüffirma', admin, 'vize@example.invalid', 'admin')
    await settle(owner, admin)
    // Code compared → the admin gets the org key from the owner (issuer is recorded)
    const m = (await owner.orgs.get(orgId)).members.find((x) => !x.self)!
    await owner.share.verify(m.account, m.safetyCode!)
    await settle(owner, admin)
    expect((await admin.orgs.get(orgId)).name).toBe('Prüffirma')
    // Admin device without live connection: otherwise it would remember the real emergency identity before the server swaps it
    admin.e.stop()

    await owner.orgs.createRecovery(orgId)
    const words = owner.orgs.recoveryWords(orgId)!
    await owner.orgs.confirmRecovery(orgId, { 0: words[0], 1: words[1], 2: words[2] })
    const account = `org-recovery:${orgId}`
    const original = await serverDb((db) => db.prepare('SELECT identity_id, box_public, sign_public FROM accounts WHERE id = ?').get(account) as { identity_id: string; box_public: string; sign_public: string })
    const endorsed = await serverDb((db) => (db.prepare('SELECT recovery_endorsement AS e FROM orgs WHERE id = ?').get(orgId) as { e: string }).e)

    // 1) foreign identity, owner's signature stays (no longer matches) → invalid
    const evil = await publicIdentity(await deriveIdentity(randomBytes(32)))
    const swap = (i: { id: string; boxPublic: string; signPublic: string }, e: string) =>
      serverDb((db) => {
        db.prepare('UPDATE accounts SET identity_id = ?, box_public = ?, sign_public = ? WHERE id = ?').run(i.id, i.boxPublic, i.signPublic, account)
        db.prepare('UPDATE orgs SET recovery_endorsement = ? WHERE id = ?').run(e, orgId)
      })
    await swap(evil, endorsed)
    expect((await admin.orgs.get(orgId)).recoveryProblem).toBe(t(RECOVERY_BAD_SIG))
    const t1 = (await admin.orgs.createTeam(orgId, 'Team Eins')).teams.find((x) => x.name === 'Team Eins')!
    expect((await admin.share.members(t1.id)).map((x) => x.account)).not.toContain(account)

    // 2) foreign identity, validly signed – but by a key that is not the owner
    const mallory = await deriveIdentity(randomBytes(32))
    await swap(evil, JSON.stringify(await endorseRecovery(mallory, orgId, evil)))
    expect((await admin.orgs.get(orgId)).recoveryProblem).toBe(t(RECOVERY_UNTRUSTED))
    const t2 = (await admin.orgs.createTeam(orgId, 'Team Zwei')).teams.find((x) => x.name === 'Team Zwei')!
    expect((await admin.share.members(t2.id)).map((x) => x.account)).not.toContain(account)

    // 3) signature missing entirely → also rejected
    await swap(evil, '')
    expect((await admin.orgs.get(orgId)).recoveryProblem).toMatch(/nicht vom Besitzer signiert/)

    // Counter-check: the admin device accepts the real identity signed by the owner
    await swap({ id: original.identity_id, boxPublic: original.box_public, signPublic: original.sign_public }, endorsed)
    expect((await admin.orgs.get(orgId)).recoveryProblem).toBeNull()
    const t3 = (await admin.orgs.createTeam(orgId, 'Team Drei')).teams.find((x) => x.name === 'Team Drei')!
    const rec = (await admin.share.members(t3.id)).find((x) => x.account === account)
    expect(rec?.identity?.signPublic).toBe(original.sign_public)
    // Remembered afterwards: a later swap is still noticed
    await swap(evil, endorsed)
    expect((await admin.orgs.get(orgId)).recoveryProblem).toBe(t(RECOVERY_BAD_SIG))

    // Owner sets up again (new words): the admin device accepts the new one – and afterwards never the old one again,
    // not even with its old, valid owner signature
    await owner.orgs.createRecovery(orgId)
    const w2 = owner.orgs.recoveryWords(orgId)!
    await owner.orgs.confirmRecovery(orgId, { 3: w2[3], 4: w2[4], 5: w2[5] })
    expect((await admin.orgs.get(orgId)).recoveryProblem).toBeNull()
    await swap({ id: original.identity_id, boxPublic: original.box_public, signPublic: original.sign_public }, endorsed)
    expect((await admin.orgs.get(orgId)).recoveryProblem).toBe(t(RECOVERY_REVOKED))
  })
})
