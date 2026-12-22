// End-to-end tests via fastify.inject (and for WebSocket via a real port).
// Always runs against SQLite; against Postgres only if ALRAUNE_TEST_PG contains a connection URL.
import { createDeviceKeys, certifyDevice, deviceBindProof, deriveIdentity, publicIdentity, type DeviceKeys, type Identity, type PublicIdentity } from '@alraune/protocol'
import { createHash, randomBytes } from 'node:crypto'
import { isEmailAllowed, loadConfig, parseAllowedEmails, parseTrustProxy } from '../src/config'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { bearer, harness, login, PG_URL, type Harness, type Session } from './helpers'

const rid = (n = 16): string => randomBytes(n).toString('base64url')
const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
const nonce = (): string => randomBytes(32).toString('base64url')
const DAY = 24 * 60 * 60_000

interface Live {
  ws: WebSocket
  messages: unknown[]
  first: Promise<unknown>
  closed: Promise<{ code: number; reason: string }>
}
/** Open a WebSocket without authenticating (resolves on "open") */
function rawLive(port: number): Promise<Live> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/live`)
    const messages: unknown[] = []
    let gotFirst: (m: unknown) => void = () => {}
    let failFirst: (e: Error) => void = () => {}
    const first = new Promise<unknown>((res, rej) => {
      gotFirst = res
      failFirst = rej
    })
    first.catch(() => undefined)
    const closed = new Promise<{ code: number; reason: string }>((r) => ws.on('close', (code, reason) => r({ code, reason: reason.toString() })))
    // if the server closes before the first message, "first" fails instead of hanging (later calls have no effect)
    void closed.then((c) => failFirst(new Error(`geschlossen: ${c.code} ${c.reason}`)))
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString())
      messages.push(m)
      if (messages.length === 1) gotFirst(m)
    })
    ws.on('open', () => resolve({ ws, messages, first, closed }))
    ws.on('error', reject)
  })
}
/** Open a WebSocket and authenticate (resolves with the first message) */
async function openLive(port: number, token: string): Promise<Live> {
  const l = await rawLive(port)
  l.ws.send(JSON.stringify({ type: 'auth', token }))
  await l.first
  return l
}

async function newIdentity(): Promise<{ id: Identity; pub: PublicIdentity }> {
  const id = await deriveIdentity(randomBytes(32))
  return { id, pub: await publicIdentity(id) }
}

/** Device with keys and certificate; body(s) returns the body for POST /v1/devices including proof for exactly this session */
async function newDevice(id: Identity, name = 'Testgerät', keys?: DeviceKeys) {
  const dk = keys ?? (await createDeviceKeys())
  const cert = await certifyDevice(id, dk.signPublic, name)
  return { dk, cert, body: async (s: Session) => ({ certificate: JSON.stringify(cert), proof: await deviceBindProof(dk.signSecret, s.token) }) }
}

function suite(kind: 'sqlite' | 'postgres'): void {
  let h: Harness
  beforeEach(async () => {
    h = await harness(kind)
  })
  afterEach(async () => {
    await h.close()
  })

  const req = (s: Session | null, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, headers: Record<string, string> = {}) =>
    h.app.inject({ method, url, payload, headers: s ? bearer(s, headers) : headers })

  async function listen(): Promise<number> {
    await h.app.listen({ host: '127.0.0.1', port: 0 })
    const addr = h.app.server.address()
    return typeof addr === 'object' && addr ? addr.port : 0
  }

  /** Account with identity, device, space and object */
  async function setup(email: string) {
    const s = await login(h, email)
    const { id, pub } = await newIdentity()
    expect((await req(s, 'PUT', '/v1/me/identity', pub)).statusCode).toBe(200)
    const device = await newDevice(id)
    const dev = await req(s, 'POST', '/v1/devices', await device.body(s))
    expect(dev.statusCode).toBe(201)
    return { s, id, pub, device, deviceId: dev.json().id as string }
  }
  async function spaceWithObject(s: Session) {
    const space = rid()
    const object = rid()
    expect((await req(s, 'POST', '/v1/spaces', { id: space, kind: 'private', sealedKey: 'a1.sealed-space-key' })).statusCode).toBe(201)
    expect((await req(s, 'POST', `/v1/spaces/${space}/objects`, { id: object, kind: 'project', wrappedKey: 'a1.wrapped', meta: 'a1.meta' })).statusCode).toBe(201)
    return { space, object }
  }

  it('serves /v1/info', async () => {
    const r = await req(null, 'GET', '/v1/info')
    expect(r.statusCode).toBe(200)
    expect(r.json()).toEqual({ name: 'Alraune Sync', protocol: 1, protocolMin: 1, minApp: null, hosted: false, auth: ['email'], features: ['store-admin-entries', 'room-relay', 'artifact-links', 'link-scripts', 'link-files'] })
  })

  it('signs in with email code; /v1/me without and with token', async () => {
    expect((await req(null, 'GET', '/v1/me')).statusCode).toBe(401)
    const s = await login(h, 'Anna@Example.org')
    const me = await req(s, 'GET', '/v1/me')
    expect(me.statusCode).toBe(200)
    expect(me.json()).toMatchObject({ id: s.accountId, email: 'anna@example.org', identity: null })
    // second sign-in of the same address → same account
    const s2 = await login(h, 'anna@example.org')
    expect(s2.accountId).toBe(s.accountId)
    expect(s2.token).not.toBe(s.token)
    // code is only stored as a hash in the database
    const r = await req(null, 'POST', '/v1/auth/email', { email: 'anna@example.org' })
    const p = await h.store.getPending(r.json().pending)
    expect(p!.code_hash).not.toContain(h.mailer.codes.get('anna@example.org')!)
  })

  it('rejects a wrong code, locks after 5 attempts and lets codes expire', async () => {
    const r = await req(null, 'POST', '/v1/auth/email', { email: 'bob@example.org' })
    const pending = r.json().pending
    const code = h.mailer.codes.get('bob@example.org')!
    const wrong = code === '00000000' ? '11111111' : '00000000'
    for (let i = 0; i < 4; i++) {
      const v = await req(null, 'POST', '/v1/auth/verify', { pending, code: wrong })
      expect(v.statusCode).toBe(401)
      expect(v.json().code).toBe('auth')
    }
    expect((await req(null, 'POST', '/v1/auth/verify', { pending, code: wrong })).statusCode).toBe(429)
    // afterwards even the correct code does not help anymore
    expect((await req(null, 'POST', '/v1/auth/verify', { pending, code })).statusCode).toBe(401)

    const r2 = await req(null, 'POST', '/v1/auth/email', { email: 'bob@example.org' })
    h.clock.t += 15 * 60_000 + 1
    expect((await req(null, 'POST', '/v1/auth/verify', { pending: r2.json().pending, code: h.mailer.codes.get('bob@example.org') })).statusCode).toBe(401)
    expect((await req(null, 'POST', '/v1/auth/email', { email: 'kein-at-zeichen' })).statusCode).toBe(400)
  })

  it('issues a second token for the same account via /v1/auth/session – only from a registered device', async () => {
    const { s, deviceId } = await setup('carla@example.org')
    const r = await req(s, 'POST', '/v1/auth/session')
    expect(r.statusCode).toBe(200)
    const s2: Session = { token: r.json().token, accountId: r.json().account.id, email: s.email }
    expect(s2.accountId).toBe(s.accountId)
    expect((await req(s2, 'GET', '/v1/me')).statusCode).toBe(200)
    const row = await h.store.getSession(sha(s2.token))
    expect(row).toMatchObject({ device_id: null, issued_by_device: deviceId })
    expect(Number(row!.expires_at)).toBe(h.clock.t + 15 * 60_000)
    expect((await req(null, 'POST', '/v1/auth/session')).statusCode).toBe(401)
    // counter-check: an unbound session may not issue further ones (otherwise an endless chain without a device)
    const unbound = await login(h, 'carla@example.org')
    const f = await req(unbound, 'POST', '/v1/auth/session')
    expect(f.statusCode).toBe(403)
    expect(f.json().code).toBe('forbidden')
  })

  it('sets the identity only once', async () => {
    const s = await login(h, 'dora@example.org')
    const a = await newIdentity()
    const b = await newIdentity()
    expect((await req(s, 'PUT', '/v1/me/identity', { ...a.pub, id: b.pub.id })).statusCode).toBe(400)
    expect((await req(s, 'PUT', '/v1/me/identity', a.pub)).json().identity).toEqual(a.pub)
    expect((await req(s, 'PUT', '/v1/me/identity', a.pub)).statusCode).toBe(200)
    const c = await req(s, 'PUT', '/v1/me/identity', b.pub)
    expect(c.statusCode).toBe(409)
    expect(c.json().code).toBe('conflict')
  })

  it('registers devices only with a valid certificate of the own identity and revokes them', async () => {
    const s = await login(h, 'emil@example.org')
    const mine = await newIdentity()
    const other = await newIdentity()
    const { dk, cert, body } = await newDevice(mine.id, 'Laptop')
    const proof = await deviceBindProof(dk.signSecret, s.token)
    // without identity
    expect((await req(s, 'POST', '/v1/devices', { certificate: cert, proof })).statusCode).toBe(409)
    await req(s, 'PUT', '/v1/me/identity', mine.pub)
    // manipulated signature (name changed)
    expect((await req(s, 'POST', '/v1/devices', { certificate: { ...cert, name: 'Anderer Name' }, proof })).statusCode).toBe(400)
    // certificate of a foreign identity
    const foreign = await certifyDevice(other.id, dk.signPublic, 'Laptop')
    expect((await req(s, 'POST', '/v1/devices', { certificate: foreign, proof })).statusCode).toBe(403)
    expect((await req(s, 'POST', '/v1/devices', { certificate: 'kein json', proof })).statusCode).toBe(400)
    // valid certificate, but without or with a broken proof
    for (const bad of [{}, { proof: '' }, { proof: 'kein-base64!' }, { proof: 42 }]) {
      const r = await req(s, 'POST', '/v1/devices', { certificate: cert, ...bad })
      expect(r.statusCode).toBe(403)
      expect(r.json().error).toBe('Device proof missing or invalid')
    }
    expect((await req(s, 'GET', '/v1/devices')).json()).toHaveLength(0)
    // valid
    const ok = await req(s, 'POST', '/v1/devices', await body(s))
    expect(ok.statusCode).toBe(201)
    expect(ok.json()).toMatchObject({ name: 'Laptop', id: cert.device })
    const list = await req(s, 'GET', '/v1/devices')
    expect(list.json()).toHaveLength(1)
    // this sign-in is now bound to the device → revocation ends it
    const other2 = await login(h, 'emil@example.org')
    expect((await req(other2, 'DELETE', `/v1/devices/${cert.device}`)).statusCode).toBe(204)
    expect((await req(s, 'GET', '/v1/me')).statusCode).toBe(401)
    expect((await req(other2, 'GET', '/v1/devices')).json()).toHaveLength(0)
    expect((await req(other2, 'DELETE', `/v1/devices/${cert.device}`)).statusCode).toBe(404)
    // a revoked device cannot be registered again – not even with a valid proof
    expect((await req(other2, 'POST', '/v1/devices', await body(other2))).statusCode).toBe(409)
  })

  it('never binds a sign-in via X-Device, only via device proof (re-sign-in)', async () => {
    const a = await setup('fritz@example.org')
    const fresh = await login(h, 'fritz@example.org')
    // header alone: is ignored, session stays unbound and short-lived
    expect((await req(fresh, 'GET', '/v1/me', undefined, { 'x-device': a.deviceId })).statusCode).toBe(200)
    const loose = await h.store.getSession(sha(fresh.token))
    expect(loose!.device_id).toBeNull()
    expect(Number(loose!.expires_at)).toBe(h.clock.t + 15 * 60_000)
    expect((await req(fresh, 'POST', '/v1/auth/session', undefined, { 'x-device': a.deviceId })).statusCode).toBe(403)
    // wrong proof: signed with the token of another session
    const cert = JSON.stringify(a.device.cert)
    const wrongProof = await deviceBindProof(a.device.dk.signSecret, a.s.token)
    expect((await req(fresh, 'POST', '/v1/devices', { certificate: cert, proof: wrongProof })).statusCode).toBe(403)
    // wrong proof: signed with a foreign device key
    const stranger = await createDeviceKeys()
    expect((await req(fresh, 'POST', '/v1/devices', { certificate: cert, proof: await deviceBindProof(stranger.signSecret, fresh.token) })).statusCode).toBe(403)
    // without proof
    expect((await req(fresh, 'POST', '/v1/devices', { certificate: cert })).statusCode).toBe(403)
    expect((await h.store.getSession(sha(fresh.token)))!.device_id).toBeNull()
    // counter-check: known device, identical certificate, valid proof → 200 and bound (180 days)
    const re = await req(fresh, 'POST', '/v1/devices', await a.device.body(fresh))
    expect(re.statusCode).toBe(200)
    expect(re.json()).toMatchObject({ id: a.deviceId })
    const bound = await h.store.getSession(sha(fresh.token))
    expect(bound!.device_id).toBe(a.deviceId)
    expect(Number(bound!.expires_at)).toBe(h.clock.t + 180 * DAY)
    expect((await req(fresh, 'POST', '/v1/auth/session')).statusCode).toBe(200)
    expect((await req(fresh, 'GET', '/v1/devices')).json()).toHaveLength(1)
    // known device with a different (validly signed) certificate → 409
    const later = await login(h, 'fritz@example.org')
    const renamed = await newDevice(a.id, 'Umbenannt', a.device.dk)
    expect((await req(later, 'POST', '/v1/devices', await renamed.body(later))).statusCode).toBe(409)
    // bound session + differing header → 403
    const b = await setup('gina@example.org')
    expect((await req(fresh, 'GET', '/v1/me', undefined, { 'x-device': b.deviceId })).statusCode).toBe(403)
    // foreign account: gina's device with valid proof over fritz's session → 403 (certificate does not belong to this identity)
    expect((await req(later, 'POST', '/v1/devices', await b.device.body(later))).statusCode).toBe(403)
  })

  it('creates space, object and log; appending is idempotent', async () => {
    const { s, deviceId } = await setup('hans@example.org')
    const { space, object } = await spaceWithObject(s)
    // same creation again → 200 instead of an error
    expect((await req(s, 'POST', '/v1/spaces', { id: space, kind: 'private', sealedKey: 'x' })).statusCode).toBe(200)
    expect((await req(s, 'POST', `/v1/spaces/${space}/objects`, { id: object, kind: 'project', wrappedKey: 'a1.wrapped', meta: 'a1.meta' })).statusCode).toBe(200)
    expect((await req(s, 'POST', `/v1/spaces/${space}/objects`, { id: object, kind: 'chat', wrappedKey: 'x', meta: 'y' })).statusCode).toBe(409)

    const spaces = await req(s, 'GET', '/v1/spaces')
    expect(spaces.json()).toEqual([expect.objectContaining({ id: space, kind: 'private', role: 'owner', sealedKey: 'a1.sealed-space-key', keyVersion: 1 })])

    const a1 = await req(s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e1', body: 'a1.eins' }, { id: 'e2', body: 'a1.zwei' }] })
    expect(a1.statusCode).toBe(200)
    const seqs = a1.json().seqs as number[]
    expect(seqs).toHaveLength(2)
    expect(seqs[1]).toBeGreaterThan(seqs[0])
    const a2 = await req(s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e2', body: 'a1.zwei' }, { id: 'e3', body: 'a1.drei' }] })
    expect(a2.json().seqs[0]).toBe(seqs[1])
    expect(a2.json().seqs[1]).toBeGreaterThan(seqs[1])

    const feed = await req(s, 'GET', '/v1/feed?after=0')
    const page = feed.json()
    expect(page.entries.map((e: { id: string }) => e.id)).toEqual(['e1', 'e2', 'e3'])
    expect(page.entries[0]).toMatchObject({ object, body: 'a1.eins', device: deviceId, size: 7 })
    expect(page.objects).toEqual([expect.objectContaining({ id: object, space, kind: 'project', wrappedKey: 'a1.wrapped', meta: 'a1.meta', deleted: false })])
    expect(page.more).toBe(false)
    expect(page.last).toBe(page.entries[2].seq)
    // Paging
    const p1 = (await req(s, 'GET', '/v1/feed?after=0&limit=2')).json()
    expect(p1.entries).toHaveLength(2)
    expect(p1.more).toBe(true)
    const p2 = (await req(s, 'GET', `/v1/feed?after=${p1.last}&limit=2`)).json()
    expect(p2.entries.map((e: { id: string }) => e.id)).toEqual(['e3'])
    expect(p2.more).toBe(false)
    expect((await req(s, 'GET', `/v1/feed?after=${p2.last}`)).json()).toMatchObject({ entries: [], objects: [], last: p2.last, more: false })
    // log of an object and object list
    expect((await req(s, 'GET', `/v1/objects/${object}/log?after=${seqs[0]}`)).json().entries).toHaveLength(2)
    expect((await req(s, 'GET', `/v1/spaces/${space}/objects`)).json()).toHaveLength(1)
  })

  it('with count=1 states the total number of pending entries (progress), only from own spaces', async () => {
    const { s } = await setup('zaehl@example.org')
    const { object } = await spaceWithObject(s)
    await req(s, 'POST', `/v1/objects/${object}/log`, { entries: [1, 2, 3, 4, 5].map((n) => ({ id: `e${n}`, body: `a1.${n}` })) })
    // foreign account with its own log: does not count for this account
    const other = await setup('fremd@example.org')
    const o2 = await spaceWithObject(other.s)
    await req(other.s, 'POST', `/v1/objects/${o2.object}/log`, { entries: [{ id: 'x1', body: 'a1.x' }, { id: 'x2', body: 'a1.y' }] })
    const p1 = (await req(s, 'GET', '/v1/feed?after=0&limit=2&count=1')).json()
    expect(p1).toMatchObject({ more: true, total: 5 })
    const p2 = (await req(s, 'GET', `/v1/feed?after=${p1.last}&limit=2&count=1`)).json()
    expect(p2.total).toBe(3)
    // without count: no field (no extra work for the server)
    expect((await req(s, 'GET', '/v1/feed?after=0&limit=2')).json().total).toBeUndefined()
    // last page: total is the page length
    expect((await req(s, 'GET', '/v1/feed?after=0&count=1')).json()).toMatchObject({ more: false, total: 5 })
    const l1 = (await req(s, 'GET', `/v1/objects/${object}/log?after=0&limit=2&count=1`)).json()
    expect(l1).toMatchObject({ more: true, total: 5 })
    expect((await req(s, 'GET', `/v1/objects/${object}/log?after=${l1.last}&count=1`)).json()).toMatchObject({ more: false, total: 3 })
  })

  it('shows a second account nothing from foreign spaces', async () => {
    const a = await setup('ida@example.org')
    const { space, object } = await spaceWithObject(a.s)
    await req(a.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e1', body: 'a1.geheim' }] })
    const b = await login(h, 'jan@example.org')
    expect((await req(b, 'GET', '/v1/feed')).json()).toMatchObject({ entries: [], objects: [], more: false })
    expect((await req(b, 'GET', '/v1/spaces')).json()).toEqual([])
    expect((await req(b, 'GET', `/v1/spaces/${space}`)).statusCode).toBe(404)
    expect((await req(b, 'GET', `/v1/spaces/${space}/objects`)).statusCode).toBe(404)
    expect((await req(b, 'GET', `/v1/objects/${object}/log`)).statusCode).toBe(404)
    expect((await req(b, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'x', body: 'y' }] })).statusCode).toBe(404)
    expect((await req(b, 'POST', `/v1/spaces/${space}/objects`, { id: rid(), kind: 'chat', wrappedKey: 'x', meta: 'y' })).statusCode).toBe(404)
    // taken space ID
    expect((await req(b, 'POST', '/v1/spaces', { id: space, kind: 'private', sealedKey: 'x' })).statusCode).toBe(409)
  })

  it('lets readers read, but not write', async () => {
    const a = await setup('kai@example.org')
    const { space, object } = await spaceWithObject(a.s)
    await req(a.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e1', body: 'a1.eins' }] })
    const b = await login(h, 'lea@example.org')
    await h.store.putMember({ spaceId: space, accountId: b.accountId, role: 'viewer', sealedKey: 'a1.for-lea', keyVersion: 1 })
    const feed = (await req(b, 'GET', '/v1/feed')).json()
    expect(feed.entries).toHaveLength(1)
    expect((await req(b, 'GET', '/v1/spaces')).json()[0]).toMatchObject({ id: space, role: 'viewer', sealedKey: 'a1.for-lea' })
    const w = await req(b, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e2', body: 'a1.zwei' }] })
    expect(w.statusCode).toBe(403)
    expect(w.json().code).toBe('forbidden')
    expect((await req(b, 'POST', `/v1/spaces/${space}/objects`, { id: rid(), kind: 'chat', wrappedKey: 'x', meta: 'y' })).statusCode).toBe(403)
    // editors may
    await h.store.putMember({ spaceId: space, accountId: b.accountId, role: 'editor', sealedKey: 'a1.for-lea', keyVersion: 1 })
    expect((await req(b, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e2', body: 'a1.zwei' }] })).statusCode).toBe(200)
  })

  it('compacts only Yjs entries: append snapshot, delete named entries, permissions as when appending', async () => {
    const a = await setup('vera@example.org')
    const { space, object } = await spaceWithObject(a.s)
    await req(a.s, 'POST', `/v1/objects/${object}/log`, {
      entries: [{ id: 'rec1', body: 'a1.datensatz' }, { id: 'yjs-u1', body: 'a1.u1' }, { id: 'yjs-u2', body: 'a1.u2' }, { id: 'yjs-u3', body: 'a1.u3' }],
    })
    // ordinary records can never be deleted – neither as target nor as snapshot
    expect((await req(a.s, 'POST', `/v1/objects/${object}/compact`, { entry: { id: 'yjs-s1', body: 'a1.snap' }, remove: ['rec1'] })).statusCode).toBe(400)
    expect((await req(a.s, 'POST', `/v1/objects/${object}/compact`, { entry: { id: 'snap', body: 'a1.snap' }, remove: ['yjs-u1'] })).statusCode).toBe(400)
    const r = await req(a.s, 'POST', `/v1/objects/${object}/compact`, { entry: { id: 'yjs-s1', body: 'a1.snap' }, remove: ['yjs-u1', 'yjs-u2', 'yjs-s1', 'yjs-gibtsnicht'] })
    expect(r.statusCode).toBe(200)
    expect(r.json().removed).toBe(2)
    const ids = (await req(a.s, 'GET', `/v1/objects/${object}/log`)).json().entries.map((e: { id: string }) => e.id)
    expect(ids).toEqual(['rec1', 'yjs-u3', 'yjs-s1'])
    // the storage itself also only deletes compactable entries (second barrier behind the route)
    expect(await h.store.compactLog(object, null, { id: 'yjs-s0', body: 'a1.s0', size: 5 }, ['rec1'], h.clock.t)).toMatchObject({ removed: 0 })
    expect((await req(a.s, 'GET', `/v1/objects/${object}/log`)).json().entries.map((e: { id: string }) => e.id)).toEqual(['rec1', 'yjs-u3', 'yjs-s1', 'yjs-s0'])
    // readers may not compact; strangers do not see the object
    const b = await login(h, 'wim@example.org')
    expect((await req(b, 'POST', `/v1/objects/${object}/compact`, { entry: { id: 'yjs-s2', body: 'x' }, remove: [] })).statusCode).toBe(404)
    await h.store.putMember({ spaceId: space, accountId: b.accountId, role: 'viewer', sealedKey: 'a1.for-wim', keyVersion: 1 })
    expect((await req(b, 'POST', `/v1/objects/${object}/compact`, { entry: { id: 'yjs-s2', body: 'x' }, remove: ['yjs-u3'] })).statusCode).toBe(403)
    // outdated key version → 409
    expect((await req(a.s, 'POST', `/v1/objects/${object}/compact`, { entry: { id: 'yjs-s3', body: 'x' }, remove: [], keyVersion: 7 })).statusCode).toBe(409)
    expect((await req(a.s, 'GET', `/v1/objects/${object}/log`)).json().entries).toHaveLength(4)
  })

  it('limits the size of opaque fields', async () => {
    await h.close()
    h = await harness(kind, { MAX_ENTRY_BYTES: '1024' })
    const a = await setup('max@example.org')
    const { object } = await spaceWithObject(a.s)
    const r = await req(a.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'gross', body: 'x'.repeat(1025) }] })
    expect(r.statusCode).toBe(413)
    expect(r.json().code).toBe('limit')
    expect((await req(a.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'passt', body: 'x'.repeat(1024) }] })).statusCode).toBe(200)
  })

  it('reports new entries via WebSocket', async () => {
    const a = await setup('nina@example.org')
    const outsider = await login(h, 'otto@example.org')
    const { object } = await spaceWithObject(a.s)
    await h.app.listen({ host: '127.0.0.1', port: 0 })
    const addr = h.app.server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    const open = (token: string) =>
      new Promise<{ ws: WebSocket; messages: unknown[] }>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/live`)
        const messages: unknown[] = []
        ws.on('message', (d) => {
          messages.push(JSON.parse(d.toString()))
          if (messages.length === 1) resolve({ ws, messages })
        })
        ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token })))
        ws.on('error', reject)
      })
    const mine = await open(a.s.token)
    const theirs = await open(outsider.token)
    expect(mine.messages[0]).toEqual({ type: 'hello', account: a.s.accountId, features: ['room-relay'] })

    const nextMessage = (c: { ws: WebSocket }) => new Promise<unknown>((resolve) => c.ws.once('message', (d) => resolve(JSON.parse(d.toString()))))
    const pending = nextMessage(mine)
    const r = await req(a.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'live', body: 'a1.live' }] })
    expect(await pending).toEqual({ type: 'feed', last: r.json().seqs[0] })
    // outsiders get no notification
    await new Promise((res) => setTimeout(res, 100))
    expect(theirs.messages).toHaveLength(1)

    // wrong token → connection is closed with 4401
    const code = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/live`)
      ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: 'falsch' })))
      ws.on('close', (c) => resolve(c))
    })
    expect(code).toBe(4401)
    mine.ws.close()
    theirs.ws.close()
  })

  // ---------- Pairing (commit/reveal, authenticated, bound to the account) ----------
  it('runs a pairing step by step, each step exactly once', async () => {
    const neu = await login(h, 'paul@example.org') // new device, freshly signed in
    const alt = await login(h, 'paul@example.org') // old device, same account
    const pairingId = rid(16)
    expect(pairingId).toHaveLength(22)
    expect((await req(null, 'POST', '/v1/pairing', { pairingId })).statusCode).toBe(401)
    expect((await req(neu, 'POST', '/v1/pairing', { pairingId })).statusCode).toBe(201)
    expect((await req(neu, 'POST', '/v1/pairing', { pairingId })).statusCode).toBe(409)
    expect((await req(neu, 'POST', '/v1/pairing', { pairingId: 'kurz' })).statusCode).toBe(400)
    expect((await h.store.getPairing(pairingId))!.account_id).toBe(neu.accountId)

    // nothing is reachable without sign-in
    for (const [m, u] of [['GET', 'challenge'], ['GET', 'reveal'], ['GET', 'answer'], ['PUT', 'challenge'], ['PUT', 'reveal'], ['PUT', 'answer']] as const)
      expect((await req(null, m, `/v1/pairing/${pairingId}/${u}`, m === 'PUT' ? { nonce: nonce(), sealed: 'x' } : undefined)).statusCode).toBe(401)

    // order: reveal/answer before challenge → 409; GET before setting → 404
    expect((await req(neu, 'GET', `/v1/pairing/${pairingId}/challenge`)).statusCode).toBe(404)
    expect((await req(neu, 'PUT', `/v1/pairing/${pairingId}/reveal`, { nonce: nonce() })).statusCode).toBe(409)
    expect((await req(alt, 'PUT', `/v1/pairing/${pairingId}/answer`, { sealed: 'x' })).statusCode).toBe(409)

    // nonce must be 32 bytes base64url
    expect((await req(alt, 'PUT', `/v1/pairing/${pairingId}/challenge`, { nonce: nonce().slice(1) })).statusCode).toBe(400)
    expect((await req(alt, 'PUT', `/v1/pairing/${pairingId}/challenge`, { nonce: `${nonce().slice(1)}+` })).statusCode).toBe(400)
    expect((await req(alt, 'PUT', `/v1/pairing/${pairingId}/challenge`, {})).statusCode).toBe(400)

    // 2. old device sets challenge (once)
    const nO = nonce()
    expect((await req(alt, 'PUT', `/v1/pairing/${pairingId}/challenge`, { nonce: nO })).statusCode).toBe(204)
    const again = await req(alt, 'PUT', `/v1/pairing/${pairingId}/challenge`, { nonce: nonce() })
    expect(again.statusCode).toBe(409)
    expect(again.json().code).toBe('conflict')
    // 3. new device reads challenge, reveals (once)
    expect((await req(neu, 'GET', `/v1/pairing/${pairingId}/challenge`)).json()).toEqual({ nonce: nO })
    expect((await req(alt, 'GET', `/v1/pairing/${pairingId}/reveal`)).statusCode).toBe(404)
    expect((await req(alt, 'PUT', `/v1/pairing/${pairingId}/answer`, { sealed: 'zu früh' })).statusCode).toBe(409)
    const nN = nonce()
    expect((await req(neu, 'PUT', `/v1/pairing/${pairingId}/reveal`, { nonce: nN })).statusCode).toBe(204)
    expect((await req(neu, 'PUT', `/v1/pairing/${pairingId}/reveal`, { nonce: nonce() })).statusCode).toBe(409)
    // 4. old device reads reveal
    expect((await req(alt, 'GET', `/v1/pairing/${pairingId}/reveal`)).json()).toEqual({ nonce: nN })
    // 5. set the answer once, fetch it once
    expect((await req(neu, 'GET', `/v1/pairing/${pairingId}/answer`)).statusCode).toBe(404)
    expect((await req(alt, 'PUT', `/v1/pairing/${pairingId}/answer`, { sealed: 'verschlossen' })).statusCode).toBe(204)
    expect((await req(alt, 'PUT', `/v1/pairing/${pairingId}/answer`, { sealed: 'zweite' })).statusCode).toBe(409)
    const got = await req(neu, 'GET', `/v1/pairing/${pairingId}/answer`)
    expect(got.statusCode).toBe(200)
    expect(got.json()).toEqual({ sealed: 'verschlossen' })
    expect((await req(neu, 'GET', `/v1/pairing/${pairingId}/answer`)).statusCode).toBe(404)
    expect(await h.store.getPairing(pairingId)).toBeNull()
  })

  it('hides pairings from foreign accounts (404) and lets them expire', async () => {
    const a = await login(h, 'rita@example.org')
    const b = await login(h, 'sven@example.org')
    const pairingId = rid(16)
    expect((await req(a, 'POST', '/v1/pairing', { pairingId })).statusCode).toBe(201)
    // foreign account: everything 404 (not 403), including writing
    for (const u of ['challenge', 'reveal', 'answer']) {
      const g = await req(b, 'GET', `/v1/pairing/${pairingId}/${u}`)
      expect(g.statusCode).toBe(404)
      expect(g.json().code).toBe('not_found')
    }
    expect((await req(b, 'PUT', `/v1/pairing/${pairingId}/challenge`, { nonce: nonce() })).statusCode).toBe(404)
    // counter-check: the own account can still set the next step afterwards – the foreign attempt changed nothing
    const nO = nonce()
    expect((await req(a, 'PUT', `/v1/pairing/${pairingId}/challenge`, { nonce: nO })).statusCode).toBe(204)
    expect((await req(b, 'GET', `/v1/pairing/${pairingId}/challenge`)).statusCode).toBe(404)
    expect((await req(a, 'PUT', `/v1/pairing/${pairingId}/reveal`, { nonce: nonce() })).statusCode).toBe(204)
    expect((await req(b, 'PUT', `/v1/pairing/${pairingId}/answer`, { sealed: 'fremd' })).statusCode).toBe(404)
    expect((await req(a, 'PUT', `/v1/pairing/${pairingId}/answer`, { sealed: 'eigen' })).statusCode).toBe(204)
    expect((await req(b, 'GET', `/v1/pairing/${pairingId}/answer`)).statusCode).toBe(404)
    expect(await h.store.getPairing(pairingId)).not.toBeNull() // a foreign fetch attempt deletes nothing
    expect((await req(a, 'GET', `/v1/pairing/${pairingId}/answer`)).json()).toEqual({ sealed: 'eigen' })

    // expired (10 minutes): GET and PUT → 404, cleanup removes
    const late = rid(16)
    await req(a, 'POST', '/v1/pairing', { pairingId: late })
    await req(a, 'PUT', `/v1/pairing/${late}/challenge`, { nonce: nonce() })
    h.clock.t += 10 * 60_000 - 1
    expect((await req(a, 'GET', `/v1/pairing/${late}/challenge`)).statusCode).toBe(200) // counter-check shortly before
    h.clock.t += 2
    expect((await req(a, 'GET', `/v1/pairing/${late}/challenge`)).statusCode).toBe(404)
    expect((await req(a, 'PUT', `/v1/pairing/${late}/reveal`, { nonce: nonce() })).statusCode).toBe(404)
    expect((await req(a, 'GET', `/v1/pairing/${late}/answer`)).statusCode).toBe(404)
    await h.store.cleanup(h.clock.t)
    expect(await h.store.getPairing(late)).toBeNull()
  })

  it('enforces rate limits for sign-in and pairing', async () => {
    await h.close()
    h = await harness(kind, { RATE_LIMITS: 'true' })
    const codes: number[] = []
    for (let i = 0; i < 6; i++) codes.push((await req(null, 'POST', '/v1/auth/email', { email: 'quentin@example.org' })).statusCode)
    expect(codes).toEqual([200, 200, 200, 200, 200, 429])
    const s = await login(h, 'ruth@example.org')
    const pc: number[] = []
    for (let i = 0; i < 31; i++) pc.push((await req(s, 'POST', '/v1/pairing', { pairingId: rid(16) })).statusCode)
    expect(pc.at(-1)).toBe(429)
    expect(pc.slice(0, 30).every((c) => c === 201)).toBe(true)
  })

  // ---------- Sessions (S-1) ----------
  it('lets unbound sessions expire after 15 minutes and bound ones after 180 days', async () => {
    const loose = await login(h, 'tara@example.org')
    h.clock.t += 15 * 60_000 - 1
    expect((await req(loose, 'GET', '/v1/me')).statusCode).toBe(200)
    h.clock.t += 1
    expect((await req(loose, 'GET', '/v1/me')).statusCode).toBe(401)

    const { s } = await setup('tara@example.org') // registered → bound
    expect(Number((await h.store.getSession(sha(s.token)))!.expires_at)).toBe(h.clock.t + 180 * DAY)
    h.clock.t += 15 * 60_000 + 1
    expect((await req(s, 'GET', '/v1/me')).statusCode).toBe(200)
    h.clock.t += 180 * DAY - 15 * 60_000 - 2
    expect((await req(s, 'GET', '/v1/me')).statusCode).toBe(200)
    h.clock.t += 1
    expect((await req(s, 'GET', '/v1/me')).statusCode).toBe(401)
    // cleanup removes expired sessions
    expect(await h.store.getSession(sha(s.token))).not.toBeNull()
    await h.store.cleanup(h.clock.t)
    expect(await h.store.getSession(sha(s.token))).toBeNull()
    expect(await h.store.getSession(sha(loose.token))).toBeNull()
  })

  it('removing a device ends the still unbound sessions it issued – including WebSocket', async () => {
    const old = await setup('uwe@example.org')
    // old device issues two sessions: one stays unbound (e.g. from a thief), with the other a new device registers
    const loose: Session = { token: (await req(old.s, 'POST', '/v1/auth/session')).json().token, accountId: old.s.accountId, email: old.s.email }
    const issued: Session = { token: (await req(old.s, 'POST', '/v1/auth/session')).json().token, accountId: old.s.accountId, email: old.s.email }
    expect(await h.store.getSession(sha(loose.token))).toMatchObject({ device_id: null, issued_by_device: old.deviceId })
    const { cert, body } = await newDevice(old.id, 'Neues Gerät')
    expect((await req(issued, 'POST', '/v1/devices', await body(issued))).statusCode).toBe(201)
    // bound: appears as its own device in the list and can be removed there individually – no longer tied to the issuer
    expect(await h.store.getSession(sha(issued.token))).toMatchObject({ device_id: cert.device, issued_by_device: null })
    const dev3 = await newDevice(old.id, 'Drittes Gerät')
    const third = await login(h, 'uwe@example.org')
    expect((await req(third, 'POST', '/v1/devices', await dev3.body(third))).statusCode).toBe(201)

    const port = await listen()
    const ws = await openLive(port, loose.token)
    expect(ws.messages[0]).toEqual({ type: 'hello', account: old.s.accountId, features: ['room-relay'] })

    expect((await req(third, 'DELETE', `/v1/devices/${old.deviceId}`)).statusCode).toBe(204)
    expect((await ws.closed).code).toBe(4401)
    expect((await req(old.s, 'GET', '/v1/me')).statusCode).toBe(401)
    expect((await req(loose, 'GET', '/v1/me')).statusCode).toBe(401)
    expect((await req(issued, 'GET', '/v1/me')).statusCode).toBe(200)
    expect((await req(third, 'GET', '/v1/me')).statusCode).toBe(200)
  })

  it('rejects bound sessions of a revoked device, even if the session still exists', async () => {
    const a = await setup('vera@example.org')
    const keeperDev = await newDevice(a.id, 'Zweitgerät')
    const keeper = { s: await login(h, 'vera@example.org'), deviceId: keeperDev.cert.device }
    expect((await req(keeper.s, 'POST', '/v1/devices', await keeperDev.body(keeper.s))).statusCode).toBe(201)
    expect((await req(keeper.s, 'DELETE', `/v1/devices/${a.deviceId}`)).statusCode).toBe(204)
    const t = h.clock.t
    const mk = async (deviceId: string) => {
      const token = rid(32)
      await h.store.createSession({ token_hash: sha(token), account_id: a.s.accountId, device_id: deviceId, issued_by_device: null, created_at: t, last_seen_at: t, expires_at: t + DAY })
      return { token, accountId: a.s.accountId, email: a.s.email } satisfies Session
    }
    expect((await req(await mk(a.deviceId), 'GET', '/v1/me')).statusCode).toBe(401)
    // counter-check: same session with a non-revoked device
    expect((await req(await mk(keeper.deviceId), 'GET', '/v1/me')).statusCode).toBe(200)
  })

  it('signs out via DELETE /v1/auth/session and closes the WebSocket', async () => {
    const a = await setup('wim@example.org')
    const other = await login(h, 'wim@example.org')
    const port = await listen()
    const ws = await openLive(port, a.s.token)
    const r = await req(a.s, 'DELETE', '/v1/auth/session')
    expect(r.statusCode).toBe(204)
    expect((await ws.closed).code).toBe(4401)
    expect((await req(a.s, 'GET', '/v1/me')).statusCode).toBe(401)
    expect((await req(a.s, 'DELETE', '/v1/auth/session')).statusCode).toBe(401)
    expect((await req(other, 'GET', '/v1/me')).statusCode).toBe(200) // other session stays
  })

  // ---------- Device name (H-2) ----------
  it('rejects device names with control characters', async () => {
    const s = await login(h, 'xaver@example.org')
    const { id, pub } = await newIdentity()
    await req(s, 'PUT', '/v1/me/identity', pub)
    for (const bad of ['Laptop\u0007', 'Lap\ntop', 'Laptop\u007f', '\u0000']) {
      const r = await req(s, 'POST', '/v1/devices', await (await newDevice(id, bad)).body(s))
      expect(r.statusCode).toBe(400)
      expect(r.json().error).toContain('control characters')
    }
    const ok = await newDevice(id, 'Läptop – Büro 🌱')
    expect((await req(s, 'POST', '/v1/devices', await ok.body(s))).statusCode).toBe(201)
  })

  // ---------- Allow list and quota (S-5) ----------
  it('only sends to allowed addresses and responds the same to everyone', async () => {
    await h.close()
    h = await harness(kind, { ALLOWED_EMAILS: 'erlaubt@example.org, @firma.de' })
    const yes = await req(null, 'POST', '/v1/auth/email', { email: 'Erlaubt@example.org' })
    const no = await req(null, 'POST', '/v1/auth/email', { email: 'fremd@example.org' })
    const sub = await req(null, 'POST', '/v1/auth/email', { email: 'a@sub.firma.de' })
    expect(yes.statusCode).toBe(200)
    expect(no.statusCode).toBe(200)
    expect(sub.statusCode).toBe(200)
    expect(Object.keys(no.json()).sort()).toEqual(Object.keys(yes.json()).sort())
    expect(no.json().pending).toHaveLength(yes.json().pending.length)
    expect(h.mailer.codes.has('erlaubt@example.org')).toBe(true)
    expect(h.mailer.codes.has('fremd@example.org')).toBe(false)
    expect(h.mailer.codes.has('a@sub.firma.de')).toBe(false)
    expect((await login(h, 'jemand@firma.de')).accountId).toBeTruthy()
    // verify behaves like a wrong code for addresses that are not allowed
    const wrong = await req(null, 'POST', '/v1/auth/verify', { pending: yes.json().pending, code: '00000000' })
    const blocked = await req(null, 'POST', '/v1/auth/verify', { pending: no.json().pending, code: '00000000' })
    expect(blocked.statusCode).toBe(wrong.statusCode)
    expect(blocked.json()).toEqual(wrong.json())
  })

  it('limits the storage per owner account (QUOTA_BYTES)', async () => {
    await h.close()
    h = await harness(kind, { QUOTA_BYTES: '100' })
    const a = await setup('yara@example.org')
    const { space, object } = await spaceWithObject(a.s)
    expect((await req(a.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e1', body: 'x'.repeat(60) }] })).statusCode).toBe(200)
    const over = await req(a.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e2', body: 'x'.repeat(41) }] })
    expect(over.statusCode).toBe(413)
    expect(over.json().code).toBe('limit')
    expect((await req(a.s, 'GET', `/v1/objects/${object}/log`)).json().entries).toHaveLength(1) // nothing appended
    // idempotent repetition costs nothing; exactly up to the limit works
    expect((await req(a.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e1', body: 'x'.repeat(60) }, { id: 'e2', body: 'x'.repeat(40) }] })).statusCode).toBe(200)
    expect(await h.store.usageBytes(a.s.accountId)).toBe(100)
    // writing members burden the owner's quota
    const b = await setup('zoe@example.org')
    await h.store.putMember({ spaceId: space, accountId: b.s.accountId, role: 'editor', sealedKey: 'a1.k', keyVersion: 1 })
    expect((await req(b.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e3', body: 'x' }] })).statusCode).toBe(413)
    // … but not their own: in B's own space there is room
    const own = await spaceWithObject(b.s)
    expect((await req(b.s, 'POST', `/v1/objects/${own.object}/log`, { entries: [{ id: 'e1', body: 'x'.repeat(100) }] })).statusCode).toBe(200)

    // counter-check: 0 = unlimited
    await h.close()
    h = await harness(kind, { QUOTA_BYTES: '0' })
    const c = await setup('anton@example.org')
    const o = await spaceWithObject(c.s)
    expect((await req(c.s, 'POST', `/v1/objects/${o.object}/log`, { entries: [{ id: 'gross', body: 'x'.repeat(10_000) }] })).statusCode).toBe(200)
  })

  // ---------- TRUST_PROXY (S-3) ----------
  it('evaluates X-Forwarded-For only with TRUST_PROXY', async () => {
    const run = async (env: Record<string, string>): Promise<number> => {
      await h.close()
      h = await harness(kind, { RATE_LIMITS: 'true', ...env })
      for (let i = 0; i < 10; i++)
        expect((await req(null, 'POST', '/v1/auth/email', { email: `p${i}@example.org` }, { 'x-forwarded-for': '203.0.113.1' })).statusCode).toBe(200)
      return (await req(null, 'POST', '/v1/auth/email', { email: 'p10@example.org' }, { 'x-forwarded-for': '203.0.113.2' })).statusCode
    }
    expect(await run({ TRUST_PROXY: '1' })).toBe(200) // different client address → own counter
    expect(await run({})).toBe(429) // without proxy trust only the peer counts
    expect(await run({ TRUST_PROXY: '127.0.0.1' })).toBe(200) // inject comes from 127.0.0.1
    expect(await run({ TRUST_PROXY: '10.0.0.0/8' })).toBe(429) // peer not in the list
  })

  // ---------- WebSocket (H-7) ----------
  it('limits unauthenticated WebSockets per IP and closes after the auth deadline', async () => {
    await h.close()
    h = await harness(kind, { LIVE_MAX_PENDING_PER_IP: '2', LIVE_AUTH_TIMEOUT_MS: '400' })
    const a = await setup('berta@example.org')
    const port = await listen()
    // authenticated connections no longer count after authentication
    const ok = await openLive(port, a.s.token)
    expect(ok.messages[0]).toMatchObject({ type: 'hello' })
    const p1 = await rawLive(port)
    const p2 = await rawLive(port)
    const p3 = await rawLive(port)
    const c3 = await p3.closed
    expect(c3.code).toBe(4429)
    expect(c3.reason).toBe('Too many open connections')
    // auth deadline: closed without an auth frame
    const c1 = await p1.closed
    expect(c1.code).toBe(4401)
    expect(c1.reason).toBe('Not signed in')
    await p2.closed
    // counter-check: afterwards there is room again
    const p4 = await rawLive(port)
    p4.ws.send(JSON.stringify({ type: 'auth', token: a.s.token }))
    expect(await p4.first).toMatchObject({ type: 'hello' })
    ok.ws.close()
    p4.ws.close()
  })

  it('locks WebSocket sign-ins after too many failed attempts', async () => {
    await h.close()
    h = await harness(kind, { RATE_LIMITS: 'true' })
    const a = await setup('carl@example.org')
    const port = await listen()
    for (let i = 0; i < 30; i++) {
      const w = await rawLive(port)
      w.ws.send(JSON.stringify({ type: 'auth', token: 'falsch' }))
      expect((await w.closed).code).toBe(4401)
    }
    const blocked = await rawLive(port)
    expect((await blocked.closed).code).toBe(4429)
    // even a valid token from this address does not get through for now
    const w = await rawLive(port)
    w.ws.send(JSON.stringify({ type: 'auth', token: a.s.token }))
    expect((await w.closed).code).toBe(4429)
    // counter-check: possible again after the time window
    h.clock.t += 10 * 60_000 + 1
    const again = await openLive(port, a.s.token)
    expect(again.messages[0]).toMatchObject({ type: 'hello' })
    again.ws.close()
  })
}

describe('Sync server (SQLite)', () => suite('sqlite'))
describe.skipIf(!PG_URL)('Sync server (Postgres)', () => suite('postgres'))

describe('Configuration', () => {
  it('TRUST_PROXY: number or address list, `true` is rejected', () => {
    expect(parseTrustProxy(undefined)).toBe(false)
    expect(parseTrustProxy('')).toBe(false)
    expect(parseTrustProxy('false')).toBe(false)
    expect(parseTrustProxy('0')).toBe(false)
    expect(parseTrustProxy('1')).toBe(1)
    expect(parseTrustProxy('127.0.0.1, 10.0.0.0/8,::1,fd00::/8')).toEqual(['127.0.0.1', '10.0.0.0/8', '::1', 'fd00::/8'])
    expect(() => parseTrustProxy('true')).toThrow(/TRUST_PROXY=1/)
    expect(() => parseTrustProxy('yes')).toThrow(/no longer accepted/)
    expect(() => parseTrustProxy('nginx')).toThrow(/neither a number/)
    expect(() => parseTrustProxy('10.0.0.0/33')).toThrow()
    expect(() => loadConfig({ TRUST_PROXY: 'true' })).toThrow(/TRUST_PROXY/)
    expect(loadConfig({ TRUST_PROXY: '2' }).trustProxy).toBe(2)
  })

  it('MAIL_MODE: without value off in production, otherwise log; hosted never log', () => {
    expect(loadConfig({})).toMatchObject({ mailMode: 'log', mailModeDefaulted: true })
    expect(loadConfig({ NODE_ENV: 'production' })).toMatchObject({ mailMode: 'off', mailModeDefaulted: true })
    expect(loadConfig({ NODE_ENV: 'production', MAIL_MODE: '' })).toMatchObject({ mailMode: 'off', mailModeDefaulted: true })
    expect(loadConfig({ NODE_ENV: 'production', MAIL_MODE: 'log' })).toMatchObject({ mailMode: 'log', mailModeDefaulted: false })
    expect(loadConfig({ NODE_ENV: 'production', SMTP_URL: 'smtp://127.0.0.1:1025' }).mailMode).toBe('smtp')
    expect(loadConfig({ HOSTED: 'true' }).mailMode).toBe('off')
    expect(() => loadConfig({ HOSTED: 'true', MAIL_MODE: 'log' })).toThrow(/HOSTED=true/)
    expect(loadConfig({ HOSTED: 'true', MAIL_MODE: 'smtp', SMTP_URL: 'smtp://127.0.0.1:1025' }).mailMode).toBe('smtp')
  })

  it('ALLOWED_EMAILS and QUOTA_BYTES', () => {
    expect(parseAllowedEmails('')).toEqual([])
    expect(parseAllowedEmails(' A@B.de , @Firma.de ')).toEqual(['a@b.de', '@firma.de'])
    expect(() => parseAllowedEmails('kaputt')).toThrow(/ALLOWED_EMAILS/)
    expect(isEmailAllowed([], 'x@y.de')).toBe(true)
    expect(isEmailAllowed(['@firma.de'], 'x@firma.de')).toBe(true)
    expect(isEmailAllowed(['@firma.de'], 'x@nichtfirma.de')).toBe(false)
    expect(isEmailAllowed(['a@b.de'], 'A@B.de')).toBe(true)
    expect(loadConfig({}).quotaBytes).toBe(0) // self-hosting: no limit by default
    expect(loadConfig({ QUOTA_BYTES: '0' }).quotaBytes).toBe(0)
    expect(() => loadConfig({ QUOTA_BYTES: '-1' })).toThrow(/QUOTA_BYTES/)
  })
})
