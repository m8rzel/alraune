// Sync-Server für Alraune (Phase 1): REST unter /v1 und Live-Meldungen unter /v1/live, wie in
// packages/protocol/src/wire.ts beschrieben. Der Server sieht nie Klartext-Inhalte: body, meta, wrappedKey,
// sealedKey und sealed sind für ihn undurchsichtige Zeichenketten, von denen nur die Länge geprüft wird.
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import websocket from '@fastify/websocket'
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import {
  PAIRING_TTL_MS,
  PROTOCOL_VERSION,
  identityId,
  unb64,
  verifyDeviceBindProof,
  verifyDeviceCertificate,
  type Account,
  type AuthPending,
  type AuthSession,
  type DeviceCertificate,
  type DeviceWire,
  type ErrorWire,
  type FeedPage,
  type LiveMessage,
  type LogEntryWire,
  type ObjectKind,
  type PairingAnswer,
  type PairingNonce,
  type ObjectWire,
  type ServerInfo,
  type SpaceKind,
  type SpaceRole,
  type SpaceWire,
} from '@alraune/protocol'
import { isEmailAllowed, type Config } from './config'
import { LiveHub } from './live'
import type { Mailer } from './mailer'
import { RateLimiter } from './ratelimit'
import type { AccountRow, DeviceRow, LogRow, MembershipRow, ObjectRow, PairingField, Store } from './store/types'

export const CODE_TTL_MS = 15 * 60_000
export const CODE_MAX_ATTEMPTS = 5
/** Sitzung ohne Gerät (frisch angemeldet oder für ein zu koppelndes Gerät ausgestellt) */
export const UNBOUND_SESSION_MS = 15 * 60_000
/** Sitzung, die an ein registriertes Gerät gebunden ist */
export const BOUND_SESSION_MS = 180 * 24 * 60 * 60_000
const FEED_MAX = 500
const FEED_DEFAULT = 200
const APPEND_MAX_ENTRIES = 500
const WRITE_ROLES: SpaceRole[] = ['owner', 'admin', 'editor']
const SPACE_KINDS: SpaceKind[] = ['private', 'shared', 'team', 'org']
const OBJECT_KINDS: ObjectKind[] = ['project', 'thread', 'chat', 'artifact']
const ID = /^[A-Za-z0-9_-]{1,128}$/
const PAIRING_ID = /^[A-Za-z0-9_-]{22}$/
/** 32 Byte base64url ohne Auffüllung */
const NONCE = /^[A-Za-z0-9_-]{43}$/
/** Steuerzeichen (C0 und DEL) haben in Gerätenamen nichts zu suchen */
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export interface AppDeps {
  config: Config
  store: Store
  mailer: Mailer
  /** Uhr (Tests verschieben sie) */
  now?: () => number
  /** Fastify-Logger; Standard: aus */
  logger?: boolean | object
}

interface Ctx {
  accountId: string
  deviceId: string | null
  tokenHash: string
}

declare module 'fastify' {
  interface FastifyRequest {
    ctx: Ctx | null
  }
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: NonNullable<ErrorWire['code']>,
    message: string,
  ) {
    super(message)
  }
}
const invalid = (msg: string): HttpError => new HttpError(400, 'invalid', msg)
const notFound = (msg = 'Nicht gefunden'): HttpError => new HttpError(404, 'not_found', msg)
const forbidden = (msg = 'Keine Berechtigung'): HttpError => new HttpError(403, 'forbidden', msg)
const conflict = (msg: string): HttpError => new HttpError(409, 'conflict', msg)
const limited = (): HttpError => new HttpError(429, 'limit', 'Zu viele Anfragen – bitte kurz warten')
const unauth = (msg = 'Nicht angemeldet'): HttpError => new HttpError(401, 'auth', msg)

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex')
const token32 = (): string => randomBytes(32).toString('base64url')
const iso = (ms: number | null): string | null => (ms === null || ms === undefined ? null : new Date(Number(ms)).toISOString())
const isoReq = (ms: number): string => new Date(Number(ms)).toISOString()

// ---------- Eingaben prüfen ----------
type Body = Record<string, unknown>
function bodyOf(req: FastifyRequest): Body {
  const b = req.body
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw invalid('JSON-Objekt erwartet')
  return b as Body
}
function str(b: Body, key: string, max = 1024): string {
  const v = b[key]
  if (typeof v !== 'string' || v.length === 0) throw invalid(`Feld „${key}“ fehlt oder ist leer`)
  if (v.length > max) throw invalid(`Feld „${key}“ ist zu lang`)
  return v
}
function id(v: unknown, what: string): string {
  if (typeof v !== 'string' || !ID.test(v)) throw invalid(`Ungültige ${what}`)
  return v
}
function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== 'string' || !list.includes(v as T)) throw invalid(`Ungültiger ${what}`)
  return v as T
}
function intParam(v: unknown, def: number, min: number, max: number): number {
  if (v === undefined || v === '') return def
  const n = Number(v)
  if (!Number.isSafeInteger(n) || n < min) throw invalid('Ungültige Zahl in der Anfrage')
  return Math.min(n, max)
}
function key32(v: string, what: string): void {
  let ok = false
  try {
    ok = unb64(v).length === 32
  } catch {
    ok = false
  }
  if (!ok) throw invalid(`${what} ist kein gültiger Schlüssel`)
}

// ---------- Umwandlung Zeile → Wire ----------
const accountWire = (a: AccountRow): Account => ({
  id: a.id,
  email: a.email,
  identity: a.identity_id && a.box_public && a.sign_public ? { id: a.identity_id, boxPublic: a.box_public, signPublic: a.sign_public } : null,
})
const deviceWire = (d: DeviceRow): DeviceWire => ({ id: d.id, name: d.name, certificate: d.certificate, createdAt: isoReq(d.created_at), lastSeenAt: iso(d.last_seen_at) })
const spaceWire = (m: MembershipRow): SpaceWire => ({
  id: m.id,
  kind: m.kind,
  role: m.role,
  sealedKey: m.sealed_key,
  keyVersion: Number(m.member_key_version),
  createdAt: isoReq(m.created_at),
})
const objectWire = (o: ObjectRow): ObjectWire => ({
  id: o.id,
  space: o.space_id,
  kind: o.kind,
  wrappedKey: o.wrapped_key,
  meta: o.meta,
  createdAt: isoReq(o.created_at),
  deleted: Boolean(Number(o.deleted)),
})
const logWire = (l: LogRow): LogEntryWire => ({
  seq: Number(l.seq),
  object: l.object_id,
  id: l.entry_id,
  body: l.body,
  device: l.device_id,
  size: Number(l.size),
  at: isoReq(l.at),
})

/** vertraut den ersten n Stationen (Gegenstelle und n−1 Einträge aus X-Forwarded-For von hinten) */
const trustHops =
  (n: number) =>
  (_addr: string, hop: number): boolean =>
    hop < n

/** Pfade ohne Kopplungs-IDs und Query fürs Log */
const safeUrl = (url: string): string => url.split('?')[0].replace(/\/pairing\/[^/]+/, '/pairing/:id')

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, store, mailer } = deps
  const now = deps.now ?? Date.now
  const limiter = new RateLimiter(config.rateLimits, now)
  const hub = new LiveHub()

  const app = Fastify({
    bodyLimit: config.bodyLimit,
    // Zahl = so viele Proxy-Stufen (Fastify selbst lehnt reine Stufenzahlen ab, daher als Funktion), Liste = vertraute Adressen
    trustProxy: typeof config.trustProxy === 'number' ? trustHops(config.trustProxy) : config.trustProxy,
    logger:
      deps.logger === undefined || deps.logger === false
        ? false
        : {
            ...(typeof deps.logger === 'object' ? deps.logger : {}),
            // keine Geheimnisse ins Log: Tokens, Cookies; Bodies werden ohnehin nicht geloggt
            redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-device"]'],
            serializers: {
              req: (r: { method: string; url: string }) => ({ method: r.method, url: safeUrl(r.url) }),
            },
          },
  })
  app.decorateRequest('ctx', null)

  app.setErrorHandler((err: Error & { statusCode?: number; code?: string; validation?: unknown }, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message, code: err.code } satisfies ErrorWire)
    if (err.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return reply.status(413).send({ error: 'Anfrage ist zu groß', code: 'limit' } satisfies ErrorWire)
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500)
      return reply.status(err.statusCode).send({ error: 'Ungültige Anfrage', code: 'invalid' } satisfies ErrorWire)
    req.log.error({ err: { message: err.message, stack: err.stack } }, 'Interner Fehler')
    return reply.status(500).send({ error: 'Interner Fehler' } satisfies ErrorWire)
  })
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'Unbekannter Pfad', code: 'not_found' } satisfies ErrorWire))

  // ---------- Anmeldung prüfen ----------
  async function resolveSession(token: string, deviceHeader: string | null): Promise<Ctx> {
    const tokenHash = sha256(token)
    const s = await store.getSession(tokenHash)
    const t = now()
    if (!s || Number(s.expires_at) <= t) throw unauth('Anmeldung ungültig oder abgelaufen')
    // gebundene Sitzung: das Gerät muss noch zum Konto gehören und darf nicht widerrufen sein
    if (s.device_id && (s.device_account_id !== s.account_id || s.device_revoked_at !== null)) throw unauth('Gerät widerrufen – bitte neu anmelden')
    const deviceId = s.device_id
    // X-Device prüft nur gegen eine schon gebundene Sitzung – binden kann allein POST /v1/devices mit Gerätenachweis.
    // Bei ungebundener Sitzung wird der Kopf ignoriert: Geräte-IDs sind für jede Sitzung des Kontos sichtbar.
    if (deviceHeader && deviceId && deviceHeader !== deviceId) throw forbidden('Diese Anmeldung gehört zu einem anderen Gerät')
    // last_seen nur alle 60 s schreiben
    if (t - Number(s.last_seen_at) > 60_000) {
      await store.touchSession(tokenHash, t)
      if (deviceId) await store.touchDevice(deviceId, t)
    }
    return { accountId: s.account_id, deviceId, tokenHash }
  }

  /** roher Bearer-Token der Anfrage (wird nie gespeichert, nur gehasht oder für den Gerätenachweis gebraucht) */
  function bearerToken(req: FastifyRequest): string {
    const h = req.headers.authorization
    if (!h || !h.startsWith('Bearer ')) throw unauth()
    const token = h.slice(7).trim()
    if (!token || token.length > 256) throw unauth()
    return token
  }

  async function requireAuth(req: FastifyRequest): Promise<void> {
    const token = bearerToken(req)
    const dev = req.headers['x-device']
    const devHeader = typeof dev === 'string' && dev ? dev : null
    if (devHeader && !ID.test(devHeader)) throw invalid('Ungültiger X-Device-Kopf')
    req.ctx = await resolveSession(token, devHeader)
  }
  const ctx = (req: FastifyRequest): Ctx => {
    if (!req.ctx) throw unauth()
    return req.ctx
  }
  const ip = (req: FastifyRequest): string => req.ip
  const rate = (key: string, max: number, windowMs: number): void => {
    if (!limiter.hit(key, max, windowMs)) throw limited()
  }
  const opaque = (b: Body, key: string): string => {
    const v = b[key]
    if (typeof v !== 'string' || v.length === 0) throw invalid(`Feld „${key}“ fehlt oder ist leer`)
    if (Buffer.byteLength(v, 'utf8') > config.maxEntryBytes) throw new HttpError(413, 'limit', `Feld „${key}“ ist zu groß`)
    return v
  }
  async function membership(spaceId: string, accountId: string): Promise<MembershipRow> {
    const m = await store.getMembership(spaceId, accountId)
    if (!m) throw notFound('Bereich nicht gefunden') // Nicht-Mitglieder erfahren nicht, ob es ihn gibt
    return m
  }
  /** neue, noch ungebundene Sitzung (15 Minuten bis zur Geräte-Registrierung) */
  async function newSession(accountId: string, issuedByDevice: string | null): Promise<string> {
    const token = token32()
    const t = now()
    await store.createSession({
      token_hash: sha256(token),
      account_id: accountId,
      device_id: null,
      issued_by_device: issuedByDevice,
      created_at: t,
      last_seen_at: t,
      expires_at: t + UNBOUND_SESSION_MS,
    })
    return token
  }

  // ---------- Info ----------
  app.get('/v1/info', async () => ({ name: config.name, protocol: PROTOCOL_VERSION, hosted: config.hosted, auth: ['email'] }) satisfies ServerInfo)

  // ---------- Anmeldung ----------
  app.post('/v1/auth/email', async (req, reply) => {
    const b = bodyOf(req)
    const email = str(b, 'email', 254).trim().toLowerCase()
    if (!EMAIL.test(email)) throw invalid('Ungültige E-Mail-Adresse')
    rate(`email-ip:${ip(req)}`, 10, 15 * 60_000)
    rate(`email-addr:${email}`, 5, 15 * 60_000)
    const code = randomInt(0, 100_000_000).toString().padStart(8, '0')
    const pending = randomBytes(16).toString('base64url')
    const expiresAt = now() + CODE_TTL_MS
    if (!isEmailAllowed(config.allowedEmails, email)) {
      // nicht zugelassen: gleiche Antwort wie sonst (keine Aufzählung erlaubter Adressen), aber kein Versand.
      // Der gespeicherte Hash passt zu keinem Code, damit auch /v1/auth/verify sich gleich verhält.
      await store.createPending({ id: pending, email, code_hash: sha256(`${config.pepper}:${pending}:${token32()}`), expires_at: expiresAt })
      return { pending, expiresAt: isoReq(expiresAt) } satisfies AuthPending
    }
    await store.createPending({ id: pending, email, code_hash: sha256(`${config.pepper}:${pending}:${code}`), expires_at: expiresAt })
    try {
      await mailer.sendLoginCode(email, code)
    } catch (e) {
      await store.deletePending(pending)
      req.log.error({ err: { message: (e as Error).message } }, 'Anmeldecode konnte nicht verschickt werden')
      return reply.status(503).send({ error: 'Anmeldecode konnte nicht verschickt werden' } satisfies ErrorWire)
    }
    return { pending, expiresAt: isoReq(expiresAt) } satisfies AuthPending
  })

  app.post('/v1/auth/verify', async (req) => {
    const b = bodyOf(req)
    const pending = str(b, 'pending', 64)
    const code = str(b, 'code', 32).replace(/\s+/g, '')
    rate(`verify-ip:${ip(req)}`, 30, 15 * 60_000)
    const p = await store.getPending(pending)
    if (!p || Number(p.expires_at) <= now()) throw unauth('Code abgelaufen – bitte neu anfordern')
    if (Number(p.attempts) >= CODE_MAX_ATTEMPTS) {
      await store.deletePending(pending)
      throw new HttpError(429, 'limit', 'Zu viele Versuche – bitte neuen Code anfordern')
    }
    const want = Buffer.from(p.code_hash, 'hex')
    const got = Buffer.from(sha256(`${config.pepper}:${pending}:${code}`), 'hex')
    if (!/^\d{8}$/.test(code) || !timingSafeEqual(want, got) || !isEmailAllowed(config.allowedEmails, p.email)) {
      const n = await store.bumpPendingAttempts(pending)
      if (n >= CODE_MAX_ATTEMPTS) {
        await store.deletePending(pending)
        throw new HttpError(429, 'limit', 'Zu viele Versuche – bitte neuen Code anfordern')
      }
      throw unauth('Code stimmt nicht')
    }
    await store.deletePending(pending)
    const account = await store.ensureAccount(p.email, randomUUID(), now())
    const token = await newSession(account.id, null)
    return { token, account: accountWire(account) } satisfies AuthSession
  })

  app.post('/v1/auth/session', { preHandler: requireAuth }, async (req) => {
    const c = ctx(req)
    // nur registrierte Geräte stellen aus: so endet die neue Sitzung, wenn das ausstellende Gerät entfernt wird
    if (!c.deviceId) throw forbidden('Weitere Anmeldungen kann nur ein registriertes Gerät ausstellen')
    rate(`session-acct:${c.accountId}`, 30, 60 * 60_000)
    const account = await store.getAccount(c.accountId)
    if (!account) throw unauth()
    const token = await newSession(account.id, c.deviceId) // das neue Gerät bindet sich beim Registrieren selbst
    return { token, account: accountWire(account) } satisfies AuthSession
  })

  app.delete('/v1/auth/session', { preHandler: requireAuth }, async (req, reply) => {
    const c = ctx(req)
    await store.deleteSession(c.tokenHash)
    hub.closeSessions([c.tokenHash], 'Abgemeldet')
    return reply.status(204).send()
  })

  // ---------- Konto ----------
  app.get('/v1/me', { preHandler: requireAuth }, async (req) => {
    const a = await store.getAccount(ctx(req).accountId)
    if (!a) throw unauth()
    return accountWire(a)
  })

  app.put('/v1/me/identity', { preHandler: requireAuth }, async (req) => {
    const b = bodyOf(req)
    const identity = { id: str(b, 'id', 64), boxPublic: str(b, 'boxPublic', 64), signPublic: str(b, 'signPublic', 64) }
    key32(identity.boxPublic, 'boxPublic')
    key32(identity.signPublic, 'signPublic')
    if ((await identityId(unb64(identity.signPublic))) !== identity.id) throw invalid('Identitäts-ID passt nicht zum Signatur-Schlüssel')
    if ((await store.setIdentity(ctx(req).accountId, identity)) === 'conflict') throw conflict('Für dieses Konto ist bereits eine andere Identität hinterlegt')
    const a = await store.getAccount(ctx(req).accountId)
    return accountWire(a!)
  })

  // ---------- Geräte ----------
  app.post('/v1/devices', { preHandler: requireAuth }, async (req, reply) => {
    const c = ctx(req)
    const b = bodyOf(req)
    let cert: DeviceCertificate
    try {
      const raw = typeof b.certificate === 'string' ? JSON.parse(b.certificate) : b.certificate
      if (!raw || typeof raw !== 'object') throw new Error()
      const r = raw as Record<string, unknown>
      for (const k of ['person', 'device', 'name', 'createdAt', 'sig']) if (typeof r[k] !== 'string') throw new Error()
      cert = { v: r.v as 1, person: r.person as string, device: r.device as string, name: r.name as string, createdAt: r.createdAt as string, sig: r.sig as string }
    } catch {
      throw invalid('Gerätezertifikat fehlt oder ist beschädigt')
    }
    if (cert.name.length === 0 || cert.name.length > 100) throw invalid('Gerätename muss 1–100 Zeichen lang sein')
    if (CONTROL_CHARS.test(cert.name)) throw invalid('Gerätename darf keine Steuerzeichen enthalten')
    key32(cert.device, 'Geräteschlüssel')
    const account = await store.getAccount(c.accountId)
    if (!account?.sign_public) throw conflict('Erst die Identität des Kontos hinterlegen')
    if (cert.person !== account.sign_public) throw forbidden('Zertifikat stammt nicht von der Identität dieses Kontos')
    if (!(await verifyDeviceCertificate(cert))) throw invalid('Signatur des Gerätezertifikats ist ungültig')
    // Gerätenachweis: nur wer den privaten Geräteschlüssel hat, kann diese Anmeldung an das Gerät binden
    if (typeof b.proof !== 'string' || b.proof.length === 0 || b.proof.length > 200 || !(await verifyDeviceBindProof(cert.device, bearerToken(req), b.proof)))
      throw forbidden('Gerätenachweis fehlt oder ist ungültig')
    if (c.deviceId && c.deviceId !== cert.device) throw forbidden('Diese Anmeldung gehört schon zu einem anderen Gerät')
    const t = now()
    const certificate = JSON.stringify(cert)
    const row: DeviceRow = { id: cert.device, account_id: c.accountId, name: cert.name, certificate, created_at: t, last_seen_at: t, revoked_at: null }
    const r = await store.insertDevice(row)
    if (r === 'conflict') throw conflict('Dieses Gerät ist schon vergeben oder wurde widerrufen')
    // Wiederanmeldung eines bekannten Geräts: nur mit genau dem hinterlegten Zertifikat
    if (r === 'exists' && (await store.getDevice(cert.device))?.certificate !== certificate)
      throw conflict('Dieses Gerät ist mit einem anderen Zertifikat registriert')
    // Anmeldung an das Gerät binden: gilt ab jetzt 180 Tage. Hat eine gleichzeitige Anfrage sie schon an ein anderes
    // Gerät gebunden, wird ein eben angelegtes Gerät gleich wieder zurückgezogen
    if (!c.deviceId && !(await store.bindSession(c.tokenHash, cert.device, t + BOUND_SESSION_MS))) {
      if (r === 'created') await store.revokeDevice(c.accountId, cert.device, t)
      throw conflict('Diese Anmeldung wurde gerade an ein anderes Gerät gebunden')
    }
    await store.touchDevice(cert.device, t)
    const d = await store.getDevice(cert.device)
    return reply.status(r === 'created' ? 201 : 200).send(deviceWire(d!))
  })

  app.get('/v1/devices', { preHandler: requireAuth }, async (req) => (await store.listDevices(ctx(req).accountId)).map(deviceWire))

  app.delete<{ Params: { id: string } }>('/v1/devices/:id', { preHandler: requireAuth }, async (req, reply) => {
    const deviceId = id(req.params.id, 'Geräte-ID')
    const ended = await store.revokeDevice(ctx(req).accountId, deviceId, now())
    if (!ended) throw notFound('Gerät nicht gefunden')
    hub.closeDevice(deviceId)
    hub.closeSessions(ended, 'Gerät widerrufen')
    return reply.status(204).send()
  })

  // ---------- Bereiche ----------
  app.get('/v1/spaces', { preHandler: requireAuth }, async (req) => (await store.listMemberships(ctx(req).accountId)).map(spaceWire))

  app.post('/v1/spaces', { preHandler: requireAuth }, async (req, reply) => {
    const c = ctx(req)
    const b = bodyOf(req)
    const spaceId = id(b.id, 'Bereichs-ID')
    const kind = oneOf(b.kind, SPACE_KINDS, 'Bereichstyp')
    const sealedKey = opaque(b, 'sealedKey')
    const r = await store.createSpace({ id: spaceId, kind, accountId: c.accountId, sealedKey, now: now() })
    const m = await store.getMembership(spaceId, c.accountId)
    if (r === 'exists' && !m) throw conflict('Bereichs-ID ist schon vergeben')
    return reply.status(r === 'created' ? 201 : 200).send(spaceWire(m!))
  })

  app.get<{ Params: { space: string } }>('/v1/spaces/:space', { preHandler: requireAuth }, async (req) =>
    spaceWire(await membership(id(req.params.space, 'Bereichs-ID'), ctx(req).accountId)),
  )

  app.get<{ Params: { space: string } }>('/v1/spaces/:space/objects', { preHandler: requireAuth }, async (req) => {
    const m = await membership(id(req.params.space, 'Bereichs-ID'), ctx(req).accountId)
    return (await store.listObjects(m.id)).map(objectWire)
  })

  app.post<{ Params: { space: string } }>('/v1/spaces/:space/objects', { preHandler: requireAuth }, async (req, reply) => {
    const m = await membership(id(req.params.space, 'Bereichs-ID'), ctx(req).accountId)
    if (!WRITE_ROLES.includes(m.role)) throw forbidden('Nur Lesezugriff in diesem Bereich')
    const b = bodyOf(req)
    const row = {
      id: id(b.id, 'Objekt-ID'),
      space_id: m.id,
      kind: oneOf(b.kind, OBJECT_KINDS, 'Objekttyp'),
      wrapped_key: opaque(b, 'wrappedKey'),
      meta: opaque(b, 'meta'),
      created_at: now(),
    }
    const r = await store.createObject(row)
    if (r === 'conflict') throw conflict('Objekt-ID ist schon vergeben')
    return reply.status(r === 'created' ? 201 : 200).send(objectWire((await store.getObject(row.id))!))
  })

  // ---------- Log ----------
  async function objectFor(objectId: string, accountId: string): Promise<{ o: ObjectRow; m: MembershipRow }> {
    const o = await store.getObject(objectId)
    const m = o ? await store.getMembership(o.space_id, accountId) : null
    if (!o || !m) throw notFound('Objekt nicht gefunden')
    return { o, m }
  }

  app.post<{ Params: { id: string } }>('/v1/objects/:id/log', { preHandler: requireAuth }, async (req) => {
    const c = ctx(req)
    const { o, m } = await objectFor(id(req.params.id, 'Objekt-ID'), c.accountId)
    if (!WRITE_ROLES.includes(m.role)) throw forbidden('Nur Lesezugriff in diesem Bereich')
    const b = bodyOf(req)
    if (!Array.isArray(b.entries) || b.entries.length === 0) throw invalid('„entries“ muss eine nicht-leere Liste sein')
    if (b.entries.length > APPEND_MAX_ENTRIES) throw new HttpError(413, 'limit', `Höchstens ${APPEND_MAX_ENTRIES} Einträge je Anfrage`)
    const entries = b.entries.map((e: unknown) => {
      if (!e || typeof e !== 'object') throw invalid('Ungültiger Eintrag')
      const eb = e as Body
      const body = opaque(eb, 'body')
      return { id: id(eb.id, 'Eintrags-ID'), body, size: Buffer.byteLength(body, 'utf8') }
    })
    const seqs = await store.appendLog(o.id, c.deviceId, entries, now(), config.quotaBytes)
    if (seqs === 'quota') throw new HttpError(413, 'limit', 'Speicherkontingent ist erschöpft – der Bereich kann nicht weiter wachsen')
    hub.notify(await store.memberAccounts(o.space_id), Math.max(...seqs))
    return { seqs }
  })

  app.get<{ Params: { id: string }; Querystring: { after?: string; limit?: string } }>('/v1/objects/:id/log', { preHandler: requireAuth }, async (req) => {
    const { o } = await objectFor(id(req.params.id, 'Objekt-ID'), ctx(req).accountId)
    const after = intParam(req.query.after, 0, 0, Number.MAX_SAFE_INTEGER)
    const limit = intParam(req.query.limit, FEED_DEFAULT, 1, FEED_MAX)
    const rows = await store.readLog(o.id, after, limit + 1)
    const more = rows.length > limit
    const entries = rows.slice(0, limit).map(logWire)
    return { entries, last: entries.length ? entries[entries.length - 1].seq : after, more }
  })

  app.get<{ Querystring: { after?: string; limit?: string } }>('/v1/feed', { preHandler: requireAuth }, async (req) => {
    const after = intParam(req.query.after, 0, 0, Number.MAX_SAFE_INTEGER)
    const limit = intParam(req.query.limit, FEED_DEFAULT, 1, FEED_MAX)
    const rows = await store.feed(ctx(req).accountId, after, limit + 1)
    const more = rows.length > limit
    const entries = rows.slice(0, limit).map(logWire)
    const objects = (await store.getObjects([...new Set(entries.map((e) => e.object))])).map(objectWire)
    return { entries, objects, last: entries.length ? entries[entries.length - 1].seq : after, more } satisfies FeedPage
  })

  // ---------- Kopplung ----------
  // Alle Aufrufe angemeldet und nur für das Konto, das die Kopplung angelegt hat. Fremde Konten bekommen 404 –
  // sie erfahren nicht, ob es die Kopplung gibt. Ablauf siehe packages/protocol/src/wire.ts (Abschnitt Kopplung).
  const pairingId = (v: string): string => {
    if (!PAIRING_ID.test(v)) throw invalid('Ungültige Kopplungs-ID')
    return v
  }
  const pairingGone = (): HttpError => notFound('Kopplung nicht gefunden oder abgelaufen')

  app.post('/v1/pairing', { preHandler: requireAuth }, async (req, reply) => {
    const c = ctx(req)
    rate(`pair-ip:${ip(req)}`, 30, 10 * 60_000)
    rate(`pair-acct:${c.accountId}`, 30, 10 * 60_000)
    const raw = bodyOf(req).pairingId
    if (typeof raw !== 'string') throw invalid('Ungültige Kopplungs-ID')
    const t = now()
    if (!(await store.createPairing({ id: pairingId(raw), accountId: c.accountId, createdAt: t, expiresAt: t + PAIRING_TTL_MS })))
      throw conflict('Kopplungs-ID ist schon vergeben')
    return reply.status(201).send({ expiresAt: isoReq(t + PAIRING_TTL_MS) })
  })

  const putField = (field: PairingField) =>
    async function (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) {
      const c = ctx(req)
      rate(`pair-put:${c.accountId}`, 120, 10 * 60_000)
      const pid = pairingId(req.params.id)
      const b = bodyOf(req)
      let value: string
      if (field === 'answer') value = opaque(b, 'sealed')
      else {
        value = str(b, 'nonce', 64)
        if (!NONCE.test(value)) throw invalid('nonce muss 32 Byte base64url sein (43 Zeichen)')
      }
      const r = await store.setPairingField(pid, c.accountId, field, value, now())
      if (r === 'not_found') throw pairingGone()
      if (r === 'conflict') throw conflict('Dieser Schritt der Kopplung ist schon erledigt')
      if (r === 'order') throw conflict('Der vorherige Schritt der Kopplung fehlt noch')
      return reply.status(204).send()
    }
  const getNonce = (field: 'challenge' | 'reveal') =>
    async function (req: FastifyRequest<{ Params: { id: string } }>): Promise<PairingNonce> {
      const c = ctx(req)
      rate(`pair-poll:${c.accountId}`, 600, 10 * 60_000)
      const p = await store.getPairing(pairingId(req.params.id))
      if (!p || p.account_id !== c.accountId || Number(p.expires_at) <= now()) throw pairingGone()
      const nonce = p[field]
      if (!nonce) throw notFound('Noch nicht gesetzt')
      return { nonce }
    }

  app.put<{ Params: { id: string } }>('/v1/pairing/:id/challenge', { preHandler: requireAuth }, putField('challenge'))
  app.get<{ Params: { id: string } }>('/v1/pairing/:id/challenge', { preHandler: requireAuth }, getNonce('challenge'))
  app.put<{ Params: { id: string } }>('/v1/pairing/:id/reveal', { preHandler: requireAuth }, putField('reveal'))
  app.get<{ Params: { id: string } }>('/v1/pairing/:id/reveal', { preHandler: requireAuth }, getNonce('reveal'))
  app.put<{ Params: { id: string } }>('/v1/pairing/:id/answer', { preHandler: requireAuth }, putField('answer'))

  app.get<{ Params: { id: string } }>('/v1/pairing/:id/answer', { preHandler: requireAuth }, async (req) => {
    const c = ctx(req)
    rate(`pair-poll:${c.accountId}`, 600, 10 * 60_000)
    const sealed = await store.takePairingAnswer(pairingId(req.params.id), c.accountId, now())
    if (!sealed) throw notFound('Noch keine Antwort, abgelaufen oder schon abgeholt')
    return { sealed } satisfies PairingAnswer
  })

  // ---------- Live ----------
  await app.register(websocket, { options: { maxPayload: 4096 } })
  /** noch nicht angemeldete Verbindungen je IP */
  const pendingLive = new Map<string, number>()
  const LIVE_FAIL_MAX = 30
  const LIVE_FAIL_WINDOW_MS = 10 * 60_000
  app.get('/v1/live', { websocket: true }, (socket, req) => {
    const addr = ip(req)
    if (limiter.blocked(`live-fail:${addr}`, LIVE_FAIL_MAX)) {
      socket.close(4429, 'Zu viele Fehlversuche – bitte kurz warten')
      return
    }
    const open = pendingLive.get(addr) ?? 0
    if (open >= config.liveMaxPendingPerIp) {
      socket.close(4429, 'Zu viele offene Verbindungen')
      return
    }
    pendingLive.set(addr, open + 1)
    let counted = true
    const release = (): void => {
      if (!counted) return
      counted = false
      const n = (pendingLive.get(addr) ?? 1) - 1
      if (n <= 0) pendingLive.delete(addr)
      else pendingLive.set(addr, n)
    }
    let detach: (() => void) | null = null
    let authing = false
    const timer = setTimeout(() => {
      release()
      socket.close(4401, 'Keine Anmeldung')
    }, config.liveAuthTimeoutMs)
    socket.on('message', async (raw: Buffer) => {
      if (detach || authing) return // nach (oder während) der Anmeldung erwartet der Server nichts mehr
      authing = true
      try {
        const msg = JSON.parse(raw.toString('utf8')) as { type?: string; token?: string }
        if (msg.type !== 'auth' || typeof msg.token !== 'string' || msg.token.length > 256) throw unauth()
        const c = await resolveSession(msg.token, null)
        clearTimeout(timer)
        release()
        if (socket.readyState !== 1) return
        detach = hub.add(socket, c.accountId, c.deviceId, c.tokenHash)
        socket.send(JSON.stringify({ type: 'hello', account: c.accountId } satisfies LiveMessage))
      } catch {
        clearTimeout(timer)
        release()
        limiter.hit(`live-fail:${addr}`, LIVE_FAIL_MAX, LIVE_FAIL_WINDOW_MS)
        socket.close(4401, 'Anmeldung ungültig')
      }
    })
    socket.on('close', () => {
      clearTimeout(timer)
      release()
      detach?.()
    })
  })

  // ---------- Aufräumen ----------
  const sweep = setInterval(() => {
    limiter.sweep()
    store.cleanup(now()).catch((e: Error) => app.log.error({ err: { message: e.message } }, 'Aufräumen fehlgeschlagen'))
  }, 60_000)
  sweep.unref()
  app.addHook('preClose', async () => hub.closeAll())
  app.addHook('onClose', async () => clearInterval(sweep))

  return app
}
