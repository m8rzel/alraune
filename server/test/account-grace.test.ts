// Delete account with grace period: scheduling locks the app (clear message, live channel 4403), the account pages show
// the date and "Undo deletion"; after expiry the cleanup run deletes permanently – only due accounts, the same
// deletion path as immediately (blobs, permissions per artifact). Against SQLite and with ALRAUNE_TEST_PG against Postgres.
import { randomBytes } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LIVE_CLOSE_DELETION_PENDING } from '@alraune/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { dirBlobStore, type BlobStore } from '../src/blob'
import { loadConfig, parseGraceDays } from '../src/config'
import { createMailer, formatDeleteAt } from '../src/mailer'
import { FRESH_AUTH_MS, WEB_COOKIE } from '../src/routes/account'
import { bearer, harness, login, PG_URL, type Harness } from './helpers'
import { grantFor, person, requester, rid, sharedSpace, target, type Person } from './share-helpers'

const PUBLIC = 'https://cloud.example.invalid'
const WEB = { 'x-alraune-web': '1' }
const DAY = 24 * 60 * 60_000

function suite(kind: 'sqlite' | 'postgres'): void {
  let h: Harness
  let dir: string
  let blobs: BlobStore
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'alraune-grace-'))
    blobs = dirBlobStore(dir)
    // without ACCOUNT_DELETE_GRACE_DAYS: default 14 days
    h = await harness(kind, { PUBLIC_URL: PUBLIC, BLOB_PART_MAX_BYTES: '1024' }, { blobs })
  })
  afterEach(async () => {
    await h.close()
    await rm(dir, { recursive: true, force: true })
  })
  const req = requester(() => h)
  const web = (cookie: string, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object, extra: Record<string, string> = WEB) =>
    h.app.inject({ method, url, payload, headers: { cookie, ...extra } })

  async function webLogin(email: string): Promise<string> {
    expect((await h.app.inject({ method: 'POST', url: '/v1/web/auth/email', payload: { email } })).statusCode).toBe(200)
    const token = new URLSearchParams(new URL(h.mailer.magicLinks.get(email)!).hash.slice(1)).get('t')!
    const r = await h.app.inject({ method: 'POST', url: '/v1/web/auth/verify', payload: { token } })
    expect(r.statusCode, r.body).toBe(200)
    const raw = String(r.headers['set-cookie'])
    return `${WEB_COOKIE}=${new RegExp(`${WEB_COOKIE}=([A-Za-z0-9_-]{43})`).exec(raw)![1]}`
  }

  /** own space with object, two entries and a file in two parts */
  async function privateData(p: Person) {
    const space = rid()
    const object = rid()
    expect((await req(p.s, 'POST', '/v1/spaces', { id: space, kind: 'private', sealedKey: 'a1.sealed' })).statusCode).toBe(201)
    expect((await req(p.s, 'POST', `/v1/spaces/${space}/objects`, { id: object, kind: 'project', wrappedKey: 'a1.wrapped', meta: 'a1.meta' })).statusCode).toBe(201)
    expect((await req(p.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e1', body: 'a1.eins' }, { id: 'e2', body: 'a1.zwei' }] })).statusCode).toBe(200)
    const blob = rid()
    const data = randomBytes(1500)
    expect((await req(p.s, 'POST', `/v1/objects/${object}/blobs`, { id: blob, size: 1500, parts: 2 })).statusCode).toBe(201)
    for (const [i, part] of [data.subarray(0, 1024), data.subarray(1024)].entries()) {
      const r = await h.app.inject({ method: 'PUT', url: `/v1/blobs/${blob}/parts/${i}`, payload: Buffer.from(part), headers: bearer(p.s, { 'content-type': 'application/octet-stream' }) })
      expect(r.statusCode).toBe(204)
    }
    expect((await req(p.s, 'POST', `/v1/blobs/${blob}/complete`)).statusCode).toBe(200)
    return { space, object, blob }
  }

  const schedule = (cookie: string, email: string) => web(cookie, 'DELETE', '/v1/web/account', { confirm: email })

  it('scheduling locks the app with a clear message; undoing unlocks it, data stays', async () => {
    const anna = await person(h, 'anna@example.org')
    const a = await privateData(anna)
    const cookie = await webLogin('anna@example.org')
    expect((await web(cookie, 'GET', '/v1/web/account/deletion')).json()).toMatchObject({ graceDays: 14, deleteAt: null, blockers: [] })
    const r = await schedule(cookie, 'anna@example.org')
    expect(r.statusCode, r.body).toBe(200)
    const deleteAt = h.clock.t + 14 * DAY
    expect(r.json()).toEqual({ scheduled: true, deleteAt: new Date(deleteAt).toISOString() })
    // mail with date and link from PUBLIC_URL
    expect(h.mailer.deletion).toEqual([{ email: 'anna@example.org', kind: 'scheduled', deleteAt: formatDeleteAt(deleteAt), url: `${PUBLIC}/konto` }])

    // App: locked – reading and writing, with date in the message
    for (const [method, url, payload] of [
      ['GET', '/v1/me'],
      ['GET', '/v1/spaces'],
      ['GET', `/v1/objects/${a.object}/log`],
      ['POST', `/v1/objects/${a.object}/log`, { entries: [{ id: 'e3', body: 'a1.drei' }] }],
    ] as const) {
      const x = await req(anna.s, method, url, payload)
      expect(x.statusCode, url).toBe(403)
      expect(x.json().code).toBe('deletion_pending')
      expect(x.json().error).toContain(`Account scheduled for deletion on ${formatDeleteAt(deleteAt)}`)
      expect(x.json().error).toContain(`${PUBLIC}/konto`)
    }
    // the hand-off from the app is locked too (undo only after sign-in via email link or passkey)
    expect((await req(anna.s, 'POST', '/v1/web/auth/handoff', {})).json().code).toBe('deletion_pending')
    // account pages: date visible, subscription/organizations locked, export works
    expect((await web(cookie, 'GET', '/v1/web/session')).json().deletion).toEqual({ deleteAt: new Date(deleteAt).toISOString() })
    expect((await web(cookie, 'GET', '/v1/web/account/deletion')).json().deleteAt).toBe(new Date(deleteAt).toISOString())
    expect((await web(cookie, 'GET', '/v1/orgs')).json().code).toBe('deletion_pending')
    expect((await web(cookie, 'GET', '/v1/billing')).json().code).toBe('deletion_pending')
    expect((await h.app.inject({ method: 'GET', url: '/v1/web/account/export', headers: { cookie } })).statusCode).toBe(200)
    // scheduling twice: 409
    expect((await schedule(cookie, 'anna@example.org')).statusCode).toBe(409)

    // undo: needs the marker header (CSRF) and a browser session
    expect((await web(cookie, 'POST', '/v1/web/account/restore', {}, {})).statusCode).toBe(403)
    expect((await h.app.inject({ method: 'POST', url: '/v1/web/account/restore', payload: {} })).statusCode).toBe(401)
    h.clock.t += 60_000
    const fresh = await webLogin('anna@example.org')
    const back = await web(fresh, 'POST', '/v1/web/account/restore', {})
    expect(back.statusCode, back.body).toBe(200)
    expect(h.mailer.deletion.at(-1)).toEqual({ email: 'anna@example.org', kind: 'canceled' })
    expect((await web(fresh, 'POST', '/v1/web/account/restore', {})).statusCode).toBe(409)
    // the same app session works again, data is there, writing works
    expect((await req(anna.s, 'GET', '/v1/me')).statusCode).toBe(200)
    expect((await req(anna.s, 'GET', `/v1/objects/${a.object}/log`)).json().entries).toHaveLength(2)
    expect((await req(anna.s, 'POST', `/v1/objects/${a.object}/log`, { entries: [{ id: 'e3', body: 'a1.drei' }] })).statusCode).toBe(200)
    expect((await web(fresh, 'GET', '/v1/web/session')).json().deletion).toBeNull()
    // cleanup after expiry of the old deadline: nothing happens
    h.clock.t += 15 * DAY
    expect(await h.app.sweepAccounts()).toBe(0)
    expect(await h.store.getAccount(anna.s.accountId)).not.toBeNull()
  })

  it('after expiry the cleanup run deletes permanently – only due accounts, including blobs and permissions', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const cleo = await person(h, 'cleo@example.org')
    const a = await privateData(anna)
    const b = await privateData(ben)
    const c = await privateData(cleo)
    const TAG = 'a'.repeat(22)
    await h.store.setObjectRight(b.object, TAG, anna.s.accountId, 'viewer')
    await h.store.setObjectRight(b.object, TAG, '*', 'commenter')
    expect((await schedule(await webLogin('anna@example.org'), 'anna@example.org')).statusCode).toBe(200)
    // Cleo schedules a week later – her deadline expires later
    h.clock.t += 7 * DAY
    expect((await schedule(await webLogin('cleo@example.org'), 'cleo@example.org')).statusCode).toBe(200)
    // shortly before Anna's expiry: nothing
    h.clock.t += 7 * DAY - 1000
    expect(await h.app.sweepAccounts()).toBe(0)
    expect(await h.store.getAccount(anna.s.accountId)).not.toBeNull()
    h.clock.t += 1000
    expect(await h.app.sweepAccounts()).toBe(1)
    // Anna is gone: account, space, object, blob files, permission on Ben's object; mail "deleted"
    expect(await h.store.getAccount(anna.s.accountId)).toBeNull()
    expect(await h.store.getSpace(a.space)).toBeNull()
    expect(await h.store.getObject(a.object)).toBeNull()
    const files = (await readdir(dir, { recursive: true })).join('\n')
    expect(files).not.toContain(a.blob)
    expect(h.mailer.deletion.filter((m) => m.kind === 'deleted')).toEqual([{ email: 'anna@example.org', kind: 'deleted' }])
    expect((await h.store.listObjectRights(b.object)).map((r) => r.account_id)).toEqual(['*'])
    // Ben (not scheduled) and Cleo (still in the grace period) are unaffected
    expect(await h.store.getAccount(ben.s.accountId)).not.toBeNull()
    expect(await h.store.getAccount(cleo.s.accountId)).not.toBeNull()
    expect(await h.store.getSpace(b.space)).not.toBeNull()
    expect(await h.store.getSpace(c.space)).not.toBeNull()
    expect(files).toContain(b.blob)
    expect(files).toContain(c.blob)
    // Cleo's deadline expires
    h.clock.t += 7 * DAY
    expect(await h.app.sweepAccounts()).toBe(1)
    expect(await h.store.getAccount(cleo.s.accountId)).toBeNull()
    expect(await h.store.getAccount(ben.s.accountId)).not.toBeNull()
    const benAgain = await login(h, 'ben@example.org')
    expect((await req(benAgain, 'GET', `/v1/objects/${b.object}/log`)).json().entries).toHaveLength(2)
  })

  it('scheduling and undoing only affect the own account', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const cleo = await person(h, 'cleo@example.org')
    const annaCookie = await webLogin('anna@example.org')
    expect((await schedule(annaCookie, 'anna@example.org')).statusCode).toBe(200)
    // Ben and Cleo keep working
    expect((await req(ben.s, 'GET', '/v1/me')).statusCode).toBe(200)
    expect((await req(cleo.s, 'GET', '/v1/me')).statusCode).toBe(200)
    expect((await schedule(await webLogin('ben@example.org'), 'ben@example.org')).statusCode).toBe(200)
    // Anna undoes: Ben stays scheduled
    expect((await web(annaCookie, 'POST', '/v1/web/account/restore', {})).statusCode).toBe(200)
    expect((await req(anna.s, 'GET', '/v1/me')).statusCode).toBe(200)
    expect((await req(ben.s, 'GET', '/v1/me')).json().code).toBe('deletion_pending')
    expect((await req(cleo.s, 'GET', '/v1/me')).statusCode).toBe(200)
  })

  it('obstacles apply when scheduling: running subscription, sole owner with other members', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const sp = await sharedSpace(req, anna)
    expect((await req(anna.s, 'POST', `/v1/spaces/${sp.space}/members`, await grantFor(anna.id, sp.space, target(ben), 'editor', 1, sp.key))).statusCode).toBe(201)
    await h.store.billing.applyEvent(
      'mock',
      { id: 'evt_g1', type: 'subscription.updated', accountId: anna.s.accountId, tier: 'pro', status: 'active', providerRef: 'sub_test_anna', renewsAt: h.clock.t + 30 * DAY, createdAt: h.clock.t, cancelAtPeriodEnd: false },
      h.clock.t,
    )
    const cookie = await webLogin('anna@example.org')
    const r = await schedule(cookie, 'anna@example.org')
    expect(r.statusCode).toBe(409)
    expect(r.json().blockers.map((b: { kind: string }) => b.kind).sort()).toEqual(['space', 'subscription'])
    expect((await req(anna.s, 'GET', '/v1/me')).statusCode).toBe(200)
    expect(h.mailer.deletion).toEqual([])
    // confirmation and fresh sign-in still apply
    expect((await schedule(await webLogin('ben@example.org'), 'anna@example.org')).statusCode).toBe(400)
    h.clock.t += FRESH_AUTH_MS + 1
    expect((await schedule(cookie, 'anna@example.org')).statusCode).toBe(403)
  })

  it('invitations to an organization that disappears with the account are dropped when scheduling', async () => {
    const anna = await person(h, 'anna@example.org')
    const org = rid()
    expect((await req(anna.s, 'POST', '/v1/orgs', { id: org, meta: 'a1.org', space: { id: rid(), sealedKey: 'a1.k' } })).statusCode).toBe(201)
    const inv = await req(anna.s, 'POST', `/v1/orgs/${org}/invites`, { email: 'ben@example.org', role: 'member' })
    expect(inv.statusCode).toBe(201)
    expect((await schedule(await webLogin('anna@example.org'), 'anna@example.org')).statusCode).toBe(200)
    // Ben can no longer join (otherwise he would block the final deletion)
    const ben = await login(h, 'ben@example.org')
    expect((await req(ben, 'POST', `/v1/invites/${inv.json().id}/accept`)).statusCode).toBe(404)
    h.clock.t += 14 * DAY
    expect(await h.app.sweepAccounts()).toBe(1)
    expect(await h.store.getOrg(org)).toBeNull()
  })

  it('undo wins against a simultaneous cleanup run (only due schedulings are deleted)', async () => {
    const anna = await person(h, 'anna@example.org')
    expect((await schedule(await webLogin('anna@example.org'), 'anna@example.org')).statusCode).toBe(200)
    h.clock.t += 14 * DAY
    expect(await h.store.web.dueDeletions(h.clock.t)).toEqual([{ id: anna.s.accountId }])
    // undone before the run deletes: deleteAccount with dueBy leaves the account in place
    expect(await h.store.web.cancelDeletion(anna.s.accountId)).toEqual({ email: 'anna@example.org' })
    expect(await h.store.web.deleteAccount(anna.s.accountId, { dueBy: h.clock.t })).toBeNull()
    expect(await h.store.getAccount(anna.s.accountId)).not.toBeNull()
  })

  it('live channel: closed on scheduling (4403), a new connection as well – without counting as a failed attempt', async () => {
    const anna = await person(h, 'anna@example.org')
    await h.app.listen({ host: '127.0.0.1', port: 0 })
    const addr = h.app.server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    const open = async (): Promise<{ ws: WebSocket; closed: Promise<number>; hello: Promise<void> }> => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/live`)
      const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)))
      const hello = new Promise<void>((r) => ws.on('message', (d) => JSON.parse(d.toString()).type === 'hello' && r()))
      await new Promise<void>((r) => ws.on('open', () => r()))
      ws.send(JSON.stringify({ type: 'auth', token: anna.s.token }))
      return { ws, closed, hello }
    }
    const first = await open()
    await first.hello
    expect((await schedule(await webLogin('anna@example.org'), 'anna@example.org')).statusCode).toBe(200)
    expect(await first.closed).toBe(LIVE_CLOSE_DELETION_PENDING)
    const second = await open()
    expect(await second.closed).toBe(LIVE_CLOSE_DELETION_PENDING)
  })
}

describe('Delete account with grace period (SQLite)', () => suite('sqlite'))
describe.skipIf(!PG_URL)('Delete account with grace period (Postgres)', () => suite('postgres'))

describe('Grace period: 0 days, setting, mails', () => {
  it('ACCOUNT_DELETE_GRACE_DAYS=0 deletes immediately as before (with mail "deleted")', async () => {
    const h = await harness('sqlite', { PUBLIC_URL: PUBLIC, ACCOUNT_DELETE_GRACE_DAYS: '0' })
    try {
      const s = await login(h, 'anna@example.org')
      await h.app.inject({ method: 'POST', url: '/v1/web/auth/email', payload: { email: 'anna@example.org' } })
      const token = new URLSearchParams(new URL(h.mailer.magicLinks.get('anna@example.org')!).hash.slice(1)).get('t')!
      const v = await h.app.inject({ method: 'POST', url: '/v1/web/auth/verify', payload: { token } })
      const cookie = `${WEB_COOKIE}=${new RegExp(`${WEB_COOKIE}=([A-Za-z0-9_-]{43})`).exec(String(v.headers['set-cookie']))![1]}`
      expect((await h.app.inject({ method: 'GET', url: '/v1/web/account/deletion', headers: { cookie, ...WEB } })).json().graceDays).toBe(0)
      const r = await h.app.inject({ method: 'DELETE', url: '/v1/web/account', payload: { confirm: 'anna@example.org' }, headers: { cookie, ...WEB } })
      expect(r.statusCode, r.body).toBe(200)
      expect(r.json()).toMatchObject({ deleted: true })
      expect(await h.store.getAccount(s.accountId)).toBeNull()
      expect(h.mailer.deletion).toEqual([{ email: 'anna@example.org', kind: 'deleted' }])
    } finally {
      await h.close()
    }
  })

  it('ACCOUNT_DELETE_GRACE_DAYS: default 14, 0 allowed, otherwise whole days up to 365', () => {
    expect(parseGraceDays(undefined)).toBe(14)
    expect(parseGraceDays('')).toBe(14)
    expect(parseGraceDays('0')).toBe(0)
    expect(parseGraceDays('30')).toBe(30)
    for (const bad of ['-1', '1.5', 'zwei', '366']) expect(() => parseGraceDays(bad)).toThrow(/ACCOUNT_DELETE_GRACE_DAYS/)
    expect(loadConfig({ MAIL_MODE: 'log' }).accountDeleteGraceDays).toBe(14)
  })

  it('MAIL_MODE=log: all three mails end up in the log, date in German', async () => {
    const lines: string[] = []
    const mailer = createMailer(loadConfig({ MAIL_MODE: 'log' }), { info: (m) => lines.push(m) })
    const at = formatDeleteAt(Date.parse('2027-01-01T10:00:00Z'))
    expect(at).toBe('January 1, 2027, 11:00 CET')
    await mailer.sendDeletionScheduled('anna@example.org', at, `${PUBLIC}/konto`)
    await mailer.sendDeletionCanceled('anna@example.org')
    await mailer.sendAccountDeleted('anna@example.org')
    expect(lines).toEqual([
      `Mail to anna@example.org: account scheduled for deletion on ${at} (undo: ${PUBLIC}/konto)`,
      'Mail to anna@example.org: deletion canceled',
      'Mail to anna@example.org: account deleted',
    ])
  })
})
