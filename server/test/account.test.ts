// Konto-Seiten im Web: E-Mail-Link, Übergabe aus der App, Passkeys (Software-Authenticator), Cookie-Reichweite und
// CSRF-Schutz, Konto löschen und exportieren – auch, dass ein fremdes Konto weder fremde Daten exportiert noch löscht.
// Gegen SQLite und mit ALRAUNE_TEST_PG gegen Postgres; Blob-Speicher ist ein Wegwerf-Ordner.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dirBlobStore, type BlobStore } from '../src/blob'
import { FRESH_AUTH_MS, MAGIC_TTL_MS, WEB_COOKIE } from '../src/routes/account'
import { readZip } from '../src/zip'
import { bearer, harness, login, PG_URL, type Harness } from './helpers'
import { grantFor, person, requester, rid, sharedSpace, target, type Person } from './share-helpers'
import { BRAND_ASSETS, BRAND_ASSET_PREFIX } from '../src/brand-page'

const PUBLIC = 'https://cloud.example.invalid'
const RP_ID = 'cloud.example.invalid'
const WEB = { 'x-alraune-web': '1' }

// ---------- Software-Authenticator (ES256, „attestation: none“) ----------
function cbor(v: unknown): Buffer {
  const head = (major: number, n: number): Buffer => {
    if (n < 24) return Buffer.from([(major << 5) | n])
    if (n < 256) return Buffer.from([(major << 5) | 24, n])
    if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255])
    const b = Buffer.alloc(5)
    b[0] = (major << 5) | 26
    b.writeUInt32BE(n, 1)
    return b
  }
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v)
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)])
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), Buffer.from(v)])
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])])
  throw new Error('cbor: Typ fehlt')
}
const sha = (b: Uint8Array | string): Buffer => createHash('sha256').update(b).digest()
const b64u = (b: Uint8Array): string => Buffer.from(b).toString('base64url')

class SoftKey {
  readonly id = randomBytes(32)
  readonly priv: KeyObject
  readonly pub: KeyObject
  counter = 0
  constructor() {
    const kp = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    this.priv = kp.privateKey
    this.pub = kp.publicKey
  }
  register(challenge: string, opts: { origin?: string; rpId?: string } = {}) {
    const jwk = this.pub.export({ format: 'jwk' })
    const cose = new Map<number, unknown>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(jwk.x!, 'base64url')],
      [-3, Buffer.from(jwk.y!, 'base64url')],
    ])
    const len = Buffer.alloc(2)
    len.writeUInt16BE(this.id.length)
    const authData = Buffer.concat([sha(opts.rpId ?? RP_ID), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), len, this.id, cbor(cose)])
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin: opts.origin ?? PUBLIC }))
    const att = cbor(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]))
    return { id: b64u(this.id), response: { clientDataJSON: b64u(clientData), attestationObject: b64u(att), transports: ['internal'] } }
  }
  assert(challenge: string, userHandle: string | null, opts: { origin?: string; counter?: number } = {}) {
    this.counter = opts.counter ?? this.counter + 1
    const c = Buffer.alloc(4)
    c.writeUInt32BE(this.counter)
    const authData = Buffer.concat([sha(RP_ID), Buffer.from([0x05]), c])
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: opts.origin ?? PUBLIC }))
    const signature = sign('sha256', Buffer.concat([authData, sha(clientData)]), { key: this.priv, dsaEncoding: 'der' })
    return {
      id: b64u(this.id),
      response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(authData), signature: b64u(signature), userHandle },
    }
  }
}

function suite(kind: 'sqlite' | 'postgres'): void {
  let h: Harness
  let dir: string
  let blobs: BlobStore
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'alraune-account-'))
    blobs = dirBlobStore(dir)
    // 0 Tage: sofort löschen wie ohne Karenzzeit (Karenzzeit: account-grace.test.ts)
    h = await harness(kind, { PUBLIC_URL: PUBLIC, BLOB_PART_MAX_BYTES: '1024', ACCOUNT_DELETE_GRACE_DAYS: '0' }, { blobs })
  })
  afterEach(async () => {
    await h.close()
    await rm(dir, { recursive: true, force: true })
  })
  const req = requester(() => h)

  const cookieFrom = (setCookie: string | string[] | undefined): string => {
    const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie
    const m = raw && new RegExp(`${WEB_COOKIE}=([A-Za-z0-9_-]{43})`).exec(raw)
    if (!m) throw new Error(`kein Cookie: ${raw}`)
    return `${WEB_COOKIE}=${m[1]}`
  }
  const web = (cookie: string, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object, extra: Record<string, string> = WEB) =>
    h.app.inject({ method, url, payload, headers: { cookie, ...extra } })

  /** E-Mail-Link anfordern, aus der Mail holen und einlösen → Cookie */
  async function webLogin(email: string): Promise<string> {
    expect((await h.app.inject({ method: 'POST', url: '/v1/web/auth/email', payload: { email } })).statusCode).toBe(200)
    const url = h.mailer.magicLinks.get(email)!
    const token = new URLSearchParams(new URL(url).hash.slice(1)).get('t')!
    const r = await h.app.inject({ method: 'POST', url: '/v1/web/auth/verify', payload: { token } })
    expect(r.statusCode, r.body).toBe(200)
    return cookieFrom(r.headers['set-cookie'])
  }

  it('E-Mail-Link: Adresse aus PUBLIC_URL, Geheimnis hinter #, einmalig und kurz gültig; Cookie streng gesetzt', async () => {
    // auch mit gefälschtem Host-Kopf zeigt der Link auf PUBLIC_URL
    const r = await h.app.inject({ method: 'POST', url: '/v1/web/auth/email', payload: { email: 'Anna@Example.org' }, headers: { host: 'evil.example.invalid' } })
    expect(r.statusCode).toBe(200)
    const url = h.mailer.magicLinks.get('anna@example.org')!
    expect(url.startsWith(`${PUBLIC}/konto/anmelden#t=`)).toBe(true)
    const token = new URLSearchParams(new URL(url).hash.slice(1)).get('t')!
    const ok = await h.app.inject({ method: 'POST', url: '/v1/web/auth/verify', payload: { token } })
    expect(ok.statusCode).toBe(200)
    expect(ok.json().account.email).toBe('anna@example.org')
    const sc = String(ok.headers['set-cookie'])
    for (const attr of ['Path=/', 'Secure', 'HttpOnly', 'SameSite=Strict']) expect(sc).toContain(attr)
    // zweites Einlösen: abgelehnt
    expect((await h.app.inject({ method: 'POST', url: '/v1/web/auth/verify', payload: { token } })).statusCode).toBe(401)
    // abgelaufen
    await h.app.inject({ method: 'POST', url: '/v1/web/auth/email', payload: { email: 'anna@example.org' } })
    const t2 = new URLSearchParams(new URL(h.mailer.magicLinks.get('anna@example.org')!).hash.slice(1)).get('t')!
    h.clock.t += MAGIC_TTL_MS + 1
    expect((await h.app.inject({ method: 'POST', url: '/v1/web/auth/verify', payload: { token: t2 } })).statusCode).toBe(401)
  })

  it('ohne PUBLIC_URL keine Anmeldelinks (nie aus dem Host-Kopf)', async () => {
    const h2 = await harness(kind)
    try {
      const r = await h2.app.inject({ method: 'POST', url: '/v1/web/auth/email', payload: { email: 'anna@example.org' } })
      expect(r.statusCode).toBe(503)
      expect(h2.mailer.magicLinks.size).toBe(0)
    } finally {
      await h2.close()
    }
  })

  it('E-Mail-Link ist rate-limitiert (je Adresse)', async () => {
    const h2 = await harness(kind, { PUBLIC_URL: PUBLIC, RATE_LIMITS: 'true' })
    try {
      const codes: number[] = []
      for (let i = 0; i < 6; i++) codes.push((await h2.app.inject({ method: 'POST', url: '/v1/web/auth/email', payload: { email: 'anna@example.org' } })).statusCode)
      expect(codes).toEqual([200, 200, 200, 200, 200, 429])
    } finally {
      await h2.close()
    }
  })

  it('Browser-Sitzung: nur mit Kennungs-Kopf und eigener Origin, nur auf der festen Routen-Liste', async () => {
    const cookie = await webLogin('anna@example.org')
    expect((await web(cookie, 'GET', '/v1/web/session')).statusCode).toBe(200)
    // CSRF: ohne X-Alraune-Web oder mit fremder Origin abgelehnt
    expect((await web(cookie, 'GET', '/v1/web/session', undefined, {})).statusCode).toBe(403)
    expect((await web(cookie, 'GET', '/v1/web/session', undefined, { ...WEB, origin: 'https://evil.example.invalid' })).statusCode).toBe(403)
    expect((await web(cookie, 'GET', '/v1/web/session', undefined, { ...WEB, origin: PUBLIC })).statusCode).toBe(200)
    expect((await web(cookie, 'GET', '/v1/billing', undefined, {})).statusCode).toBe(403)
    // erlaubte vorhandene Routen
    expect((await web(cookie, 'GET', '/v1/billing')).statusCode).toBe(200)
    expect((await web(cookie, 'GET', '/v1/orgs')).statusCode).toBe(200)
    expect((await web(cookie, 'GET', '/v1/me')).json().email).toBe('anna@example.org')
    // alles andere bleibt der App vorbehalten
    for (const url of ['/v1/spaces', '/v1/feed', '/v1/devices']) expect((await web(cookie, 'GET', url)).statusCode, url).toBe(401)
    // die Übergabe gibt es nur für App-Sitzungen
    expect((await web(cookie, 'POST', '/v1/web/auth/handoff', {})).statusCode).toBe(401)
    // Abmelden beendet die Sitzung
    expect((await web(cookie, 'POST', '/v1/web/auth/logout', {})).statusCode).toBe(204)
    expect((await web(cookie, 'GET', '/v1/web/session')).statusCode).toBe(401)
  })

  it('Übergabe aus der App: Einmal-Link für dasselbe Konto, 2 Minuten gültig', async () => {
    const s = await login(h, 'anna@example.org')
    const r = await h.app.inject({ method: 'POST', url: '/v1/web/auth/handoff', payload: { section: 'abo' }, headers: bearer(s) })
    expect(r.statusCode).toBe(200)
    const u = new URL(r.json().url)
    expect(u.origin).toBe(PUBLIC)
    const params = new URLSearchParams(u.hash.slice(1))
    expect(params.get('s')).toBe('abo')
    const v = await h.app.inject({ method: 'POST', url: '/v1/web/auth/verify', payload: { token: params.get('t') } })
    expect(v.json().account.id).toBe(s.accountId)
    const r2 = await h.app.inject({ method: 'POST', url: '/v1/web/auth/handoff', payload: {}, headers: bearer(s) })
    h.clock.t += 2 * 60_000 + 1
    const t2 = new URLSearchParams(new URL(r2.json().url).hash.slice(1)).get('t')
    expect((await h.app.inject({ method: 'POST', url: '/v1/web/auth/verify', payload: { token: t2 } })).statusCode).toBe(401)
  })

  it('Passkey: registrieren, anmelden, Zähler-Rückschritt, falsche Herkunft, fremde Herausforderung', async () => {
    const anna = await webLogin('anna@example.org')
    const ben = await webLogin('ben@example.org')
    const key = new SoftKey()
    const o = (await web(anna, 'POST', '/v1/web/passkeys/options', {})).json()
    expect(o.publicKey.rp.id).toBe(RP_ID)
    // Herausforderung von Anna kann Ben nicht für sein Konto einlösen
    expect((await web(ben, 'POST', '/v1/web/passkeys', { challengeId: o.challengeId, credential: key.register(o.publicKey.challenge) })).statusCode).toBe(401)
    const o2 = (await web(anna, 'POST', '/v1/web/passkeys/options', {})).json()
    // falsche Herkunft
    expect((await web(anna, 'POST', '/v1/web/passkeys', { challengeId: o2.challengeId, credential: key.register(o2.publicKey.challenge, { origin: 'https://evil.example.invalid' }) })).statusCode).toBe(400)
    const o3 = (await web(anna, 'POST', '/v1/web/passkeys/options', {})).json()
    const reg = await web(anna, 'POST', '/v1/web/passkeys', { challengeId: o3.challengeId, name: 'Testschlüssel', credential: key.register(o3.publicKey.challenge) })
    expect(reg.statusCode, reg.body).toBe(201)
    expect((await web(anna, 'GET', '/v1/web/passkeys')).json()).toMatchObject([{ name: 'Testschlüssel' }])
    expect((await web(ben, 'GET', '/v1/web/passkeys')).json()).toEqual([])

    const annaId = (await web(anna, 'GET', '/v1/web/session')).json().account.id as string
    const handle = b64u(Buffer.from(annaId))
    const login1 = async (assertion: (c: string) => object) => {
      const lo = (await h.app.inject({ method: 'POST', url: '/v1/web/passkey/login/options', payload: {} })).json()
      return h.app.inject({ method: 'POST', url: '/v1/web/passkey/login/verify', payload: { challengeId: lo.challengeId, credential: assertion(lo.publicKey.challenge) } })
    }
    const ok = await login1((c) => key.assert(c, handle))
    expect(ok.statusCode, ok.body).toBe(200)
    expect(ok.json().account.email).toBe('anna@example.org')
    const pkCookie = cookieFrom(ok.headers['set-cookie'])
    expect((await web(pkCookie, 'GET', '/v1/web/session')).json()).toMatchObject({ method: 'passkey', account: { id: annaId } })
    // Zähler darf nicht zurückgehen
    expect((await login1((c) => key.assert(c, handle, { counter: 1 }))).statusCode).toBe(401)
    // falsche Herkunft und falscher userHandle
    expect((await login1((c) => key.assert(c, handle, { origin: 'https://evil.example.invalid' }))).statusCode).toBe(401)
    expect((await login1((c) => key.assert(c, b64u(Buffer.from('jemand-anderes'))))).statusCode).toBe(401)
    // fremder Schlüssel mit derselben ID: Signatur passt nicht
    const forged = new SoftKey()
    ;(forged as { id: Buffer }).id = key.id
    expect((await login1((c) => forged.assert(c, handle, { counter: 99 }))).statusCode).toBe(401)
    // Ben kann Annas Passkey nicht entfernen
    const pkId = b64u(key.id)
    expect((await web(ben, 'DELETE', `/v1/web/passkeys/${pkId}`)).statusCode).toBe(404)
    expect((await web(anna, 'DELETE', `/v1/web/passkeys/${pkId}`)).statusCode).toBe(204)
  })

  // ---------- Daten anlegen ----------
  async function privateData(p: Person): Promise<{ space: string; object: string; blob: string; blobData: Buffer }> {
    const space = rid()
    const object = rid()
    expect((await req(p.s, 'POST', '/v1/spaces', { id: space, kind: 'private', sealedKey: 'a1.sealed' })).statusCode).toBe(201)
    expect((await req(p.s, 'POST', `/v1/spaces/${space}/objects`, { id: object, kind: 'project', wrappedKey: 'a1.wrapped', meta: 'a1.meta' })).statusCode).toBe(201)
    expect((await req(p.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e1', body: 'a1.eins' }, { id: 'e2', body: 'a1.zwei' }] })).statusCode).toBe(200)
    const blob = rid()
    const blobData = randomBytes(1500)
    expect((await req(p.s, 'POST', `/v1/objects/${object}/blobs`, { id: blob, size: 1500, parts: 2 })).statusCode).toBe(201)
    for (const [i, part] of [blobData.subarray(0, 1024), blobData.subarray(1024)].entries()) {
      const r = await h.app.inject({ method: 'PUT', url: `/v1/blobs/${blob}/parts/${i}`, payload: Buffer.from(part), headers: bearer(p.s, { 'content-type': 'application/octet-stream' }) })
      expect(r.statusCode).toBe(204)
    }
    expect((await req(p.s, 'POST', `/v1/blobs/${blob}/complete`)).statusCode).toBe(200)
    return { space, object, blob, blobData }
  }
  async function exportZip(cookie: string): Promise<Map<string, Buffer>> {
    // als Navigation: ohne Kennungs-Kopf
    const r = await h.app.inject({ method: 'GET', url: '/v1/web/account/export', headers: { cookie } })
    expect(r.statusCode, r.body).toBe(200)
    expect(r.headers['content-type']).toBe('application/zip')
    return readZip(r.rawPayload)
  }

  it('Export: eigene Server-Daten als ZIP (Chiffrat, Log, Blobs) – nie die eines anderen Kontos', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const a = await privateData(anna)
    const b = await privateData(ben)
    const zip = await exportZip(await webLogin('anna@example.org'))
    const meta = JSON.parse(zip.get('konto.json')!.toString())
    expect(meta.account.email).toBe('anna@example.org')
    expect(meta.spaces.map((s: { id: string }) => s.id)).toEqual([a.space])
    const log = zip.get(`bereiche/${a.space}/log/${a.object}.jsonl`)!.toString().trim().split('\n').map((l) => JSON.parse(l))
    expect(log.map((l) => l.body)).toEqual(['a1.eins', 'a1.zwei'])
    expect(zip.get(`bereiche/${a.space}/dateien/${a.blob}.bin`)!.equals(a.blobData)).toBe(true)
    expect(zip.get('README.txt')!.toString()).toContain('ciphertext')
    // nichts von Ben
    const names = [...zip.keys()].join('\n')
    expect(names).not.toContain(b.space)
    expect(names).not.toContain(b.blob)
    expect(JSON.stringify(meta)).not.toContain('ben@example.org')
    // ohne Anmeldung kein Export; mit App-Token auch nicht (nur Browser-Sitzung)
    expect((await h.app.inject({ method: 'GET', url: '/v1/web/account/export' })).statusCode).toBe(401)
    expect((await h.app.inject({ method: 'GET', url: '/v1/web/account/export', headers: bearer(anna.s) })).statusCode).toBe(401)
  })

  it('Löschen: Bestätigung, frische Anmeldung; löscht nur das eigene Konto samt Blobs, Sitzungen und Geräten', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const a = await privateData(anna)
    const b = await privateData(ben)
    // Einschränkung je Artefakt, die auf Anna lautet (ohne Fremdschlüssel ans Konto) – und eine für Ben
    const TAG = 'a'.repeat(22)
    await h.store.setObjectRight(b.object, TAG, anna.s.accountId, 'viewer')
    await h.store.setObjectRight(b.object, TAG, '*', 'commenter')
    const benCookie = await webLogin('ben@example.org')
    const annaCookie = await webLogin('anna@example.org')
    const plan = (await web(annaCookie, 'GET', '/v1/web/account/deletion')).json()
    expect(plan).toMatchObject({ email: 'anna@example.org', blockers: [], deleteSpaces: 1, leaveSpaces: 0 })
    // falsche Bestätigung: Bens Adresse
    expect((await web(annaCookie, 'DELETE', '/v1/web/account', { confirm: 'ben@example.org' })).statusCode).toBe(400)
    // ohne Kennungs-Kopf (CSRF)
    expect((await web(annaCookie, 'DELETE', '/v1/web/account', { confirm: 'anna@example.org' }, {})).statusCode).toBe(403)
    // zu alte Anmeldung
    h.clock.t += FRESH_AUTH_MS + 1
    expect((await web(annaCookie, 'DELETE', '/v1/web/account', { confirm: 'anna@example.org' })).statusCode).toBe(403)
    const fresh = await webLogin('anna@example.org')
    const del = await web(fresh, 'DELETE', '/v1/web/account', { confirm: 'anna@example.org' })
    expect(del.statusCode, del.body).toBe(200)
    expect(del.json()).toMatchObject({ deleted: true, blobParts: 2 })
    // Anna ist weg: App-Token, Browser-Sitzung, Bereich, Blob-Dateien
    expect((await req(anna.s, 'GET', '/v1/me')).statusCode).toBe(401)
    expect((await web(fresh, 'GET', '/v1/web/session')).statusCode).toBe(401)
    expect(await h.store.getSpace(a.space)).toBeNull()
    expect(await h.store.getObject(a.object)).toBeNull()
    const files = (await readdir(dir, { recursive: true })).join('\n')
    expect(files).not.toContain(a.blob)
    // Ben ist unberührt (seine ungebundene App-Sitzung ist nach der vorgestellten Uhr abgelaufen: neu anmelden)
    const benAgain = await login(h, 'ben@example.org')
    expect(benAgain.accountId).toBe(ben.s.accountId)
    expect(await h.store.getSpace(b.space)).not.toBeNull()
    expect(files).toContain(b.blob)
    expect((await req(benAgain, 'GET', `/v1/objects/${b.object}/log`)).json().entries).toHaveLength(2)
    expect((await h.store.listObjectRights(b.object)).map((r) => r.account_id)).toEqual(['*'])
    expect((await web(benCookie, 'GET', '/v1/web/session')).statusCode).toBe(200)
    // dieselbe Adresse kann sich neu anmelden – mit neuem, leerem Konto
    const again = await login(h, 'anna@example.org')
    expect(again.accountId).not.toBe(anna.s.accountId)
  })

  it('Löschen: laufendes Abo blockiert, zum Periodenende gekündigtes nicht', async () => {
    const anna = await person(h, 'anna@example.org')
    const ev = (id: string, cancelAtPeriodEnd: boolean) => ({
      id, type: 'subscription.updated' as const, accountId: anna.s.accountId, tier: 'pro' as const, status: 'active' as const,
      providerRef: 'sub_test_anna', renewsAt: h.clock.t + 30 * 86_400_000, createdAt: h.clock.t, cancelAtPeriodEnd,
    })
    await h.store.billing.applyEvent('mock', ev('evt_a1', false), h.clock.t)
    const cookie = await webLogin('anna@example.org')
    expect((await web(cookie, 'GET', '/v1/web/account/deletion')).json().blockers).toEqual([{ kind: 'subscription', id: 'subscription', others: 0 }])
    h.clock.t += 1000
    await h.store.billing.applyEvent('mock', ev('evt_a2', true), h.clock.t)
    expect((await web(cookie, 'GET', '/v1/web/account/deletion')).json().blockers).toEqual([])
  })

  it('Löschen: geteilte Bereiche und Organisationen mit anderen Mitgliedern brauchen eine Übergabe', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const sp = await sharedSpace(req, anna)
    expect((await req(anna.s, 'POST', `/v1/spaces/${sp.space}/members`, await grantFor(anna.id, sp.space, target(ben), 'editor', 1, sp.key))).statusCode).toBe(201)
    const annaCookie = await webLogin('anna@example.org')
    const plan = (await web(annaCookie, 'GET', '/v1/web/account/deletion')).json()
    expect(plan.blockers).toEqual([{ kind: 'space', id: sp.space, others: 1 }])
    const r = await web(annaCookie, 'DELETE', '/v1/web/account', { confirm: 'anna@example.org' })
    expect(r.statusCode).toBe(409)
    expect(r.json().blockers).toHaveLength(1)
    expect((await req(anna.s, 'GET', '/v1/me')).statusCode).toBe(200)
    // Ben (nur Mitglied) darf gehen: der Bereich bleibt für Anna, Schlüsselwechsel fällig
    const benCookie = await webLogin('ben@example.org')
    const benPlan = (await web(benCookie, 'GET', '/v1/web/account/deletion')).json()
    expect(benPlan).toMatchObject({ blockers: [], deleteSpaces: 0, leaveSpaces: 1 })
    expect((await web(benCookie, 'DELETE', '/v1/web/account', { confirm: 'ben@example.org' })).statusCode).toBe(200)
    const space = await h.store.getSpace(sp.space)
    expect(space).not.toBeNull()
    expect(Boolean(Number(space!.rotation_due))).toBe(true)
    expect((await req(anna.s, 'GET', `/v1/spaces/${sp.space}`)).json().memberCount).toBe(1)
  })

  it('Löschen: einziger Besitzer einer Organisation mit Mitgliedern muss übergeben', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = (await person(h, 'ben@example.org')).s
    const org = rid()
    expect((await req(anna.s, 'POST', '/v1/orgs', { id: org, meta: 'a1.org', space: { id: rid(), sealedKey: 'a1.k' } })).statusCode).toBe(201)
    const inv = await req(anna.s, 'POST', `/v1/orgs/${org}/invites`, { email: 'ben@example.org', role: 'member' })
    expect(inv.statusCode).toBe(201)
    expect((await req(ben, 'POST', `/v1/invites/${inv.json().id}/accept`)).statusCode).toBe(200)
    const cookie = await webLogin('anna@example.org')
    expect((await web(cookie, 'GET', '/v1/web/account/deletion')).json().blockers).toEqual([{ kind: 'org', id: org, others: 1 }])
    expect((await web(cookie, 'DELETE', '/v1/web/account', { confirm: 'anna@example.org' })).statusCode).toBe(409)
    expect(await h.store.getOrg(org)).not.toBeNull()
  })

  it('Konto-Seiten: strenge CSP, keine Zwischenspeicherung', async () => {
    const r = await h.app.inject({ method: 'GET', url: '/konto' })
    expect(r.statusCode).toBe(200)
    expect(r.headers['content-security-policy']).toContain("script-src 'self'")
    expect(r.headers['content-security-policy']).not.toContain('unsafe-inline')
    expect(r.headers['cache-control']).toBe('no-store')
    expect(r.body).toContain('/konto/assets/account.js')
    expect((await h.app.inject({ method: 'GET', url: '/konto/assets/account.js' })).statusCode).toBe(200)
  })

  it('Alraune-Look: jede Datei der festen Liste wird mit ihrem Typ ausgeliefert', async () => {
    for (const [name, type] of Object.entries(BRAND_ASSETS)) {
      const r = await h.app.inject({ method: 'GET', url: `${BRAND_ASSET_PREFIX}${name}` })
      expect(r.statusCode, name).toBe(200)
      expect(r.headers['content-type'], name).toBe(type)
    }
    expect((await h.app.inject({ method: 'GET', url: `${BRAND_ASSET_PREFIX}..%2Faccount.js` })).statusCode).toBe(404)
  })
}

describe('Konto-Seiten (SQLite)', () => suite('sqlite'))
describe.skipIf(!PG_URL)('Konto-Seiten (Postgres)', () => suite('postgres'))

