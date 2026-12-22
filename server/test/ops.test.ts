// Operations: liveness/readiness, version compatibility, abuse protection (rates, tier limits) and logs
// without contents, tokens and addresses. Against SQLite and with ALRAUNE_TEST_PG against Postgres.
import { Writable } from 'node:stream'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BLOB_PART_OVERHEAD, checkCompatibility, compareVersions } from '@alraune/protocol'
import { dirBlobStore, type BlobStore } from '../src/blob'
import { BLOB_PART_MAX } from '../src/blob-routes'
import { EMAIL_ADDR_PER_DAY } from '../src/app'
import { parseBlobMaxBytes, parseMinAppVersion } from '../src/config'
import { REDACTED, logOptions, safeUrl, scrubText } from '../src/log'
import { RateLimiter } from '../src/ratelimit'
import { LINK_MISS_MAX, LINK_MISS_WINDOW_MS } from '../src/share-routes'
import { bearer, harness, login, PG_URL, type Harness } from './helpers'
import { person, requester, rid, sharedSpace } from './share-helpers'

const HOSTED = { HOSTED: 'true', BILLING_PROVIDER: 'mock', BILLING_MOCK_SECRET: 'test-mock-secret-0123456789abcdef' }
const MB = 1024 * 1024

function suite(kind: 'sqlite' | 'postgres'): void {
  let h: Harness | null = null
  let dir: string | null = null
  afterEach(async () => {
    await h?.close()
    h = null
    if (dir) await rm(dir, { recursive: true, force: true })
    dir = null
  })

  // ---------- /healthz, /readyz ----------
  describe('Liveness and readiness', () => {
    it('/healthz responds without dependencies, /readyz checks database and file storage', async () => {
      dir = await mkdtemp(join(tmpdir(), 'alraune-ops-'))
      h = await harness(kind, {}, { blobs: dirBlobStore(dir) })
      const hz = await h.app.inject({ method: 'GET', url: '/healthz' })
      expect(hz.statusCode).toBe(200)
      expect(hz.json()).toEqual({ status: 'ok' })
      const rz = await h.app.inject({ method: 'GET', url: '/readyz' })
      expect(rz.statusCode).toBe(200)
      expect(rz.json()).toEqual({ status: 'ok', checks: { database: 'ok', storage: 'ok' } })
    })

    it('/readyz reports 503 if the database does not respond – without error text to the outside', async () => {
      h = await harness(kind)
      h.store.ping = async () => {
        throw new Error('geheime Verbindungsadresse postgres://nutzer:pass@db')
      }
      const rz = await h.app.inject({ method: 'GET', url: '/readyz' })
      expect(rz.statusCode).toBe(503)
      expect(rz.json()).toEqual({ status: 'fail', checks: { database: 'fail', storage: 'ok' } })
      expect(rz.body).not.toContain('postgres://')
    })

    it('/readyz reports 503 if the file storage does not respond', async () => {
      const broken: BlobStore = {
        kind: 's3',
        put: async () => undefined,
        get: async () => null,
        delete: async () => undefined,
        ping: async () => {
          throw new Error('S3 Bereitschaft: HTTP 403')
        },
      }
      h = await harness(kind, {}, { blobs: broken })
      const rz = await h.app.inject({ method: 'GET', url: '/readyz' })
      expect(rz.statusCode).toBe(503)
      expect(rz.json().checks).toEqual({ database: 'ok', storage: 'fail' })
    })
  })

  // ---------- Versions ----------
  describe('Version compatibility app ↔ server', () => {
    it('/v1/info names protocol range and minimum app version', async () => {
      h = await harness(kind, { MIN_APP_VERSION: '0.2.0' })
      expect((await h.app.inject({ method: 'GET', url: '/v1/info' })).json()).toMatchObject({ protocol: 1, protocolMin: 1, minApp: '0.2.0' })
    })

    it('rejects an app version that is too old with 426 "upgrade"; /v1/info stays open; no check without header', async () => {
      h = await harness(kind, { MIN_APP_VERSION: '0.2.0' })
      const s = await login(h, 'versions@example.invalid')
      const old = await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s, { 'x-client-protocol': '1', 'x-client-version': '0.1.9' }) })
      expect(old.statusCode).toBe(426)
      expect(old.json()).toMatchObject({ code: 'upgrade' })
      expect(old.json().error).toContain('at least version 0.2.0')
      expect((await h.app.inject({ method: 'GET', url: '/v1/info', headers: { 'x-client-version': '0.1.9' } })).statusCode).toBe(200)
      expect((await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s, { 'x-client-version': '0.2.0' }) })).statusCode).toBe(200)
      expect((await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s, { 'x-client-version': '1.0.0-beta.1' }) })).statusCode).toBe(200)
      // older apps send no header: continue as before
      expect((await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).statusCode).toBe(200)
    })

    it('rejects an app with a protocol that is too old (server has raised the minimum)', async () => {
      h = await harness(kind, {}, { protocolMin: 2 })
      const s = await login(h, 'proto@example.invalid')
      const r = await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s, { 'x-client-protocol': '1' }) })
      expect(r.statusCode).toBe(426)
      expect(r.json().code).toBe('upgrade')
      expect((await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s, { 'x-client-protocol': '2' }) })).statusCode).toBe(200)
      expect((await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s, { 'x-client-protocol': 'abc' }) })).statusCode).toBe(400)
      expect((await h.app.inject({ method: 'GET', url: '/v1/info' })).json()).toMatchObject({ protocol: 1, protocolMin: 2 })
    })
  })

  // ---------- Abuse protection ----------
  describe('Rate limiting', () => {
    it('sign-in codes: at most EMAIL_ADDR_PER_DAY per address and day, even spread over many addresses (IPs)', async () => {
      h = await harness(kind, { RATE_LIMITS: 'true' })
      const email = 'ziel@example.invalid'
      for (let i = 0; i < EMAIL_ADDR_PER_DAY; i++) {
        // 4 minutes apart and changing IP: the 15-minute limits never apply
        h.clock.t += 4 * 60_000
        const r = await h.app.inject({ method: 'POST', url: '/v1/auth/email', payload: { email }, remoteAddress: `198.51.100.${i + 1}` })
        expect(r.statusCode).toBe(200)
      }
      h.clock.t += 4 * 60_000
      const blocked = await h.app.inject({ method: 'POST', url: '/v1/auth/email', payload: { email }, remoteAddress: '203.0.113.9' })
      expect(blocked.statusCode).toBe(429)
      // other address unaffected; free again after one day
      expect((await h.app.inject({ method: 'POST', url: '/v1/auth/email', payload: { email: 'andere@example.invalid' }, remoteAddress: '203.0.113.9' })).statusCode).toBe(200)
      h.clock.t += 24 * 60 * 60_000
      expect((await h.app.inject({ method: 'POST', url: '/v1/auth/email', payload: { email }, remoteAddress: '203.0.113.10' })).statusCode).toBe(200)
    })

    it('links: after LINK_MISS_MAX unknown IDs per IP 429 – also for valid forms; other IPs unaffected', async () => {
      h = await harness(kind, { RATE_LIMITS: 'true' })
      const ip = '198.51.100.77'
      for (let i = 0; i < LINK_MISS_MAX; i++) {
        const r = await h.app.inject({ method: 'GET', url: `/v1/links/${rid()}/body`, remoteAddress: ip })
        expect(r.statusCode).toBe(404)
      }
      expect((await h.app.inject({ method: 'GET', url: `/v1/links/${rid()}/body`, remoteAddress: ip })).statusCode).toBe(429)
      expect((await h.app.inject({ method: 'GET', url: `/v1/links/${rid()}/body`, remoteAddress: '198.51.100.78' })).statusCode).toBe(404)
      h.clock.t += LINK_MISS_WINDOW_MS + 1
      expect((await h.app.inject({ method: 'GET', url: `/v1/links/${rid()}/body`, remoteAddress: ip })).statusCode).toBe(404)
    })

    it('uploads: at most BLOB_PART_MAX parts per account and 10 minutes', async () => {
      h = await harness(kind, { RATE_LIMITS: 'true' })
      const s = await login(h, 'upload@example.invalid')
      const blob = rid()
      const put = () =>
        h!.app.inject({ method: 'PUT', url: `/v1/blobs/${blob}/parts/0`, payload: Buffer.from([1]), headers: bearer(s, { 'content-type': 'application/octet-stream' }) })
      for (let i = 0; i < BLOB_PART_MAX; i++) expect((await put()).statusCode).toBe(404)
      expect((await put()).statusCode).toBe(429)
    }, 60_000)
  })

  describe('Size limits per tier', () => {
    it('hosted: Free accepts files up to 100 MB, larger ones with 402 and a hint at the tier', async () => {
      dir = await mkdtemp(join(tmpdir(), 'alraune-ops-'))
      h = await harness(kind, HOSTED, { blobs: dirBlobStore(dir) })
      const req = requester(() => h!)
      const anna = await person(h, 'anna@example.invalid')
      const { object } = await sharedSpace(req, anna)
      // like the app: 4 MB plaintext per part, ciphertext = plaintext + 40 bytes per part
      const announce = (plain: number) => {
        const parts = Math.ceil(plain / (4 * MB))
        return { id: rid(), size: plain + parts * BLOB_PART_OVERHEAD, parts }
      }
      const r = await req(anna.s, 'POST', `/v1/objects/${object}/blobs`, announce(100 * MB + 1))
      expect(r.statusCode).toBe(402)
      expect(r.json()).toMatchObject({ code: 'limit' })
      expect(r.json().error).toBe('Free allows files up to 100 MB – upgrade under Billing')
      expect((await req(anna.s, 'POST', `/v1/objects/${object}/blobs`, announce(250 * MB))).statusCode).toBe(402)
      // exactly 100 MB file: the tier counts the file itself, not the encryption on top
      expect((await req(anna.s, 'POST', `/v1/objects/${object}/blobs`, announce(100 * MB))).statusCode).toBe(201)
    })

    it('hosted: tier without fileBytes has no per-file limit (no hidden default)', async () => {
      dir = await mkdtemp(join(tmpdir(), 'alraune-ops-'))
      const tiers = [{ tier: 'free', name: 'Free', priceMonthly: 0, currency: 'EUR', limits: { devices: null, storageBytes: null, shareMembers: null, links: null, orgs: false, seats: null } }]
      h = await harness(kind, { ...HOSTED, TIERS_JSON: JSON.stringify(tiers) }, { blobs: dirBlobStore(dir) })
      const req = requester(() => h!)
      const anna = await person(h, 'anna@example.invalid')
      const { object } = await sharedSpace(req, anna)
      const size = 2 * 1024 * MB
      expect((await req(anna.s, 'POST', `/v1/objects/${object}/blobs`, { id: rid(), size, parts: 512 })).statusCode).toBe(201)
    })

    it('self-hosted: without BLOB_MAX_BYTES no limit, with BLOB_MAX_BYTES the one set', async () => {
      dir = await mkdtemp(join(tmpdir(), 'alraune-ops-'))
      // storage per account (QUOTA_BYTES, default no limit) is a separate limit – switched off here, only the file is checked
      h = await harness(kind, { QUOTA_BYTES: '0' }, { blobs: dirBlobStore(dir) })
      const req = requester(() => h!)
      const anna = await person(h, 'anna@example.invalid')
      const { object } = await sharedSpace(req, anna)
      // 30 GB announced (formerly default 256 MB): accepted
      const huge = 30 * 1024 * MB
      expect((await req(anna.s, 'POST', `/v1/objects/${object}/blobs`, { id: rid(), size: huge, parts: Math.ceil(huge / (4 * MB)) })).statusCode).toBe(201)
      await h.close()
      h = await harness(kind, { QUOTA_BYTES: '0', BLOB_MAX_BYTES: String(500 * MB) }, { blobs: dirBlobStore(dir) })
      const req2 = requester(() => h!)
      const ben = await person(h, 'ben@example.invalid')
      const s2 = await sharedSpace(req2, ben)
      const over = await req2(ben.s, 'POST', `/v1/objects/${s2.object}/blobs`, { id: rid(), size: 500 * MB + 1, parts: 126 })
      expect(over.statusCode).toBe(413)
      expect(over.json().error).toBe('File is too large (at most 500 MB)')
      expect((await req2(ben.s, 'POST', `/v1/objects/${s2.object}/blobs`, { id: rid(), size: 500 * MB, parts: 125 })).statusCode).toBe(201)
    })

    it('BLOB_MAX_BYTES: empty, none, keine, 0 = no limit; number in bytes; otherwise error at startup', () => {
      for (const v of [undefined, '', 'none', 'NONE', 'keine', '0']) expect(parseBlobMaxBytes(v)).toBeNull()
      expect(parseBlobMaxBytes(String(500 * MB))).toBe(500 * MB)
      for (const v of ['-1', '12MB', '1.5', 'viel']) expect(() => parseBlobMaxBytes(v)).toThrow(/BLOB_MAX_BYTES/)
    })
  })

  // ---------- Logs ----------
  describe('Logs', () => {
    it('write JSON without email addresses, tokens and link IDs – also from error texts of dependencies', async () => {
      const lines: string[] = []
      const stream = new Writable({
        write(chunk, _enc, cb) {
          lines.push(...chunk.toString('utf8').split('\n').filter(Boolean))
          cb()
        },
      })
      h = await harness(kind, {}, { logger: { level: 'info', stream } })
      const s = await login(h, 'geheim.person@example.invalid')
      // sending fails with an error text that quotes the address (as SMTP servers do)
      h.mailer.sendLoginCode = async (email) => {
        throw new Error(`550 Mailbox <${email}> unavailable`)
      }
      expect((await h.app.inject({ method: 'POST', url: '/v1/auth/email', payload: { email: 'opfer@example.invalid' } })).statusCode).toBe(503)
      const linkId = 'LinkGeheim' + 'x'.repeat(20)
      await h.app.inject({ method: 'GET', url: `/v1/links/${linkId}/body?k=abc` })
      await h.app.inject({ method: 'GET', url: `/l/${linkId}` })
      await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })
      expect(lines.length).toBeGreaterThan(4)
      for (const l of lines) expect(() => JSON.parse(l)).not.toThrow()
      const all = lines.join('\n')
      expect(all).toContain('Could not send the sign-in code')
      expect(all).not.toContain('example.invalid')
      expect(all).not.toContain(s.token)
      expect(all).not.toContain(linkId)
      expect(all).not.toContain('k=abc')
      expect(all).toContain('/v1/links/:id/body')
    })

    it('scrubText and safeUrl remove addresses, tokens and credentials', () => {
      const tok = 'A'.repeat(43)
      expect(scrubText(`an x.y@example.invalid mit Bearer ${tok}`)).toBe(`an [email] mit Bearer ${REDACTED}`)
      expect(scrubText('postgres://alraune:supergeheim@db:5432/alraune')).toBe(`postgres://${REDACTED}@db:5432/alraune`)
      expect(scrubText(`Hash ${'f'.repeat(64)}`)).toBe(`Hash ${REDACTED}`)
      // UUIDs stay readable (debugging)
      expect(scrubText('Konto 123e4567-e89b-12d3-a456-426614174000')).toContain('123e4567')
      expect(safeUrl('/v1/pairing/abc/challenge?x=1')).toBe('/v1/pairing/:id/challenge')
      expect(safeUrl('/l/someLinkIdentifier')).toBe('/l/:id')
      expect(safeUrl('/l/assets/link.js')).toBe('/l/assets/link.js')
      expect(logOptions().redact).toMatchObject({ censor: REDACTED })
    })

    it('MAIL_MODE=log: the deliberately intended code entry stays readable (marker devMail)', async () => {
      const lines: string[] = []
      const stream = new Writable({
        write(chunk, _enc, cb) {
          lines.push(chunk.toString('utf8'))
          cb()
        },
      })
      h = await harness(kind, {}, { logger: { level: 'info', stream } })
      h.app.log.info({ devMail: true }, 'Sign-in code for dev@example.invalid: 12345678')
      h.app.log.info('ohne Kennzeichen dev@example.invalid')
      const all = lines.join('')
      expect(all).toContain('Sign-in code for dev@example.invalid: 12345678')
      expect(all).not.toContain('"devMail"')
      expect(all).toContain('ohne Kennzeichen [email]')
    })
  })
}

describe('Operations (SQLite)', () => suite('sqlite'))
describe.skipIf(!PG_URL)('Operations (Postgres)', () => suite('postgres'))

describe('Version comparison (pure)', () => {
  it('compareVersions and checkCompatibility in both directions', () => {
    expect(compareVersions('0.1.0', '0.2.0')).toBeLessThan(0)
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0)
    expect(compareVersions('1.0.0-beta.1', '1.0.0')).toBe(0)
    expect(compareVersions('x', '1.0.0')).toBeNull()
    // app too old: server requires protocol 2..3, app can do 1
    expect(checkCompatibility({ protocol: 3, protocolMin: 2 }, { protocol: 1, protocolMin: 1, product: 'Produkt' })).toMatchObject({
      ok: false,
      reason: 'app_outdated',
      message: expect.stringContaining('Please update Produkt'),
    })
    // server too old: server can only do 1, app speaks 2..3
    expect(checkCompatibility({ protocol: 1 }, { protocol: 3, protocolMin: 2 })).toMatchObject({ ok: false, reason: 'server_outdated', message: expect.stringContaining('server is older') })
    // overlap is enough
    expect(checkCompatibility({ protocol: 2, protocolMin: 1 }, { protocol: 3, protocolMin: 2 })).toEqual({ ok: true })
    // older server without protocolMin
    expect(checkCompatibility({ protocol: 1 }, { protocol: 1, protocolMin: 1 })).toEqual({ ok: true })
    // minimum app version
    expect(checkCompatibility({ protocol: 1, minApp: '0.3.0' }, { protocol: 1, protocolMin: 1, appVersion: '0.2.5' })).toMatchObject({ ok: false, reason: 'app_outdated', minApp: '0.3.0', message: expect.stringContaining('the server requires at least version 0.3.0') })
    expect(checkCompatibility({ protocol: 1, minApp: '0.3.0' }, { protocol: 1, protocolMin: 1, appVersion: '0.3.0' })).toEqual({ ok: true })
  })

  it('MIN_APP_VERSION is checked', () => {
    expect(parseMinAppVersion('')).toBeNull()
    expect(parseMinAppVersion(' 1.2.3 ')).toBe('1.2.3')
    expect(() => parseMinAppVersion('1.2')).toThrow(/x\.y\.z/)
  })
})

describe('RateLimiter', () => {
  it('limits the number of keys in memory (expired first, then oldest)', () => {
    let t = 0
    const r = new RateLimiter(true, () => t, 100)
    for (let i = 0; i < 100; i++) r.hit(`k${i}`, 5, 1000)
    expect(r.size).toBe(100)
    r.hit('neu', 5, 1000)
    expect(r.size).toBeLessThanOrEqual(100)
    expect(r.blocked('k0', 1)).toBe(false) // oldest was evicted
    // expired ones go first
    t = 2000
    for (let i = 0; i < 50; i++) r.hit(`x${i}`, 5, 1000)
    r.hit('y', 5, 10_000)
    expect(r.size).toBeLessThanOrEqual(100)
  })
})
