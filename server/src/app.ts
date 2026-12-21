// Sync-Server für Alraune: REST unter /v1 und Live-Meldungen unter /v1/live, wie in
// packages/protocol/src/wire.ts (Phase 1) und wire-share.ts (Teilen, Links, Organisationen) beschrieben. Der Server sieht nie Klartext-Inhalte: body, meta, wrappedKey,
// sealedKey und sealed sind für ihn undurchsichtige Zeichenketten, von denen nur die Länge geprüft wird.
import { randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import websocket from '@fastify/websocket'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import {
  CLIENT_PROTOCOL_HEADER,
  CLIENT_VERSION_HEADER,
  PAIRING_TTL_MS,
  PROTOCOL_MIN,
  LIVE_CLOSE_DELETION_PENDING,
  PROTOCOL_VERSION,
  SERVER_FEATURE_STORE_ADMIN,
  SERVER_FEATURE_ROOM_RELAY,
  SERVER_FEATURE_ARTIFACT_LINKS,
  SERVER_FEATURE_LINK_SCRIPTS,
  appOutdatedMessage,
  compareVersions,
  identityId,
  unb64,
  verifyDeviceBindProof,
  verifyDeviceCertificate,
  type Account,
  COMPACT_MAX_REMOVE,
  COMPACTABLE_PREFIX,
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
  type ServerInfo,
  type SpaceKind,
  type SpaceRole,
  type SpaceShareInfo,
  type SpaceWire,
} from '@alraune/protocol'
import { LimitChecker } from './billing/limits'
import { openBlobStore, type BlobStore } from './blob'
import { registerBlobRoutes } from './blob-routes'
import { isEmailAllowed, type Config } from './config'
import {
  HttpError,
  ID,
  EMAIL,
  bodyOf,
  capRole,
  conflict,
  forbidden,
  id,
  intParam,
  invalid,
  iso,
  isoReq,
  key32,
  limited,
  notFound,
  objectWire,
  oneOf,
  sha256,
  str,
  token32,
  unauth,
  type Body,
  type Ctx,
  type LimitsHook,
  type RouteContext,
} from './http'
import { LiveHub } from './live'
import { ROOM_LIMITS, RoomHub, TAG_RE, type RoomConn } from './live-rooms'
import { logOptions } from './log'
import type { Mailer } from './mailer'
import { registerOidcRoutes } from './oidc'
import { registerOrgRoutes } from './org-routes'
import { RateLimiter } from './ratelimit'
import { createWebAuth, deletionPendingError, registerAccountRoutes } from './routes/account'
import { registerBillingRoutes } from './routes/billing'
import type { FetchLike } from './billing/stripe-api'
import { guestBlocksObject, parseGrant, registerShareRoutes } from './share-routes'
import { checkArtifactWrite, checkSpaceWrite, checkStoreAdminWrite, registerRightsRoutes } from './rights'
import type { AccountRow, DeviceRow, LogRow, MembershipRow, ObjectRow, PairingField, Store } from './store/types'

export { HttpError, limitReached, type LimitKind, type LimitsHook } from './http'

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
/** über POST /v1/spaces; Team- und Org-Bereiche entstehen nur über /v1/orgs */
const SPACE_KINDS: SpaceKind[] = ['private', 'shared']
const OBJECT_KINDS: ObjectKind[] = ['project', 'thread', 'chat', 'artifact']
const PAIRING_ID = /^[A-Za-z0-9_-]{22}$/
/** 32 Byte base64url ohne Auffüllung */
const NONCE = /^[A-Za-z0-9_-]{43}$/
/** Steuerzeichen (C0 und DEL) haben in Gerätenamen nichts zu suchen */
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

export interface AppDeps {
  config: Config
  store: Store
  mailer: Mailer
  /** Uhr (Tests verschieben sie) */
  now?: () => number
  /** Fastify-Logger; Standard: aus */
  logger?: boolean | object
  /** Grenzen der Stufen (nur HOSTED=true wirksam); Standard: aus Konfiguration und Store */
  limits?: LimitChecker
  /** Nur für Tests: Haken für Teilen/Orgs ersetzen (Standard: aus limits abgeleitet) */
  shareLimits?: LimitsHook
  /** Ordner der Web-Ansicht für Links (Standard: server/web neben src/ bzw. dist/) */
  webDir?: string
  /** Speicher für große Dateien (Standard: aus config.blob – Ordner oder S3) */
  blobs?: BlobStore
  /** älteste angenommene Protokollversion (Standard PROTOCOL_MIN; Tests spielen eine spätere Anhebung durch) */
  protocolMin?: number
  /** Nur für Tests: Stripe-Aufrufe gegen einen lokalen Nachbau (fetch/Basis-Adresse) */
  stripeHttp?: { fetch?: FetchLike; apiBase?: string }
}


declare module 'fastify' {
  interface FastifyRequest {
    ctx: Ctx | null
  }
  interface FastifyInstance {
    /** nie abgeschlossene Uploads entfernen (läuft im Aufräum-Takt; Tests rufen es direkt) */
    sweepBlobs(): Promise<void>
    /** Konten mit abgelaufener Karenzzeit endgültig löschen (Aufräum-Takt; Tests rufen es direkt) */
    sweepAccounts(): Promise<number>
  }
}

// ---------- Umwandlung Zeile → Wire ----------
const accountWire = (a: AccountRow): Account => ({
  id: a.id,
  email: a.email,
  identity: a.identity_id && a.box_public && a.sign_public ? { id: a.identity_id, boxPublic: a.box_public, signPublic: a.sign_public } : null,
})
const deviceWire = (d: DeviceRow): DeviceWire => ({ id: d.id, name: d.name, certificate: d.certificate, createdAt: isoReq(d.created_at), lastSeenAt: iso(d.last_seen_at) })
const spaceWire = (m: MembershipRow): SpaceWire & SpaceShareInfo => ({
  id: m.id,
  kind: m.kind,
  role: m.role,
  sealedKey: m.sealed_key,
  keyVersion: Number(m.member_key_version),
  createdAt: isoReq(m.created_at),
  meta: m.meta ?? '',
  grant: parseGrant(m.grant_json),
  memberCount: Number(m.member_count),
  org: m.org_id ?? null,
})
const logWire = (l: LogRow): LogEntryWire => ({
  seq: Number(l.seq),
  object: l.object_id,
  id: l.entry_id,
  body: l.body,
  device: l.device_id,
  size: Number(l.size),
  at: isoReq(l.at),
  keyVersion: Number(l.key_version),
})

/** so lange gilt ein Ergebnis von /readyz (S3 wird nicht bei jeder Abfrage gefragt) */
const READY_CACHE_MS = 5_000
const READY_TIMEOUT_MS = 3_000
/** Anmeldecodes je Adresse und Tag (gegen Mail-Bombing über viele IPs) */
export const EMAIL_ADDR_PER_DAY = 20

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('Zeitüberschreitung')), ms).unref())])

/** vertraut den ersten n Stationen (Gegenstelle und n−1 Einträge aus X-Forwarded-For von hinten) */
const trustHops =
  (n: number) =>
  (_addr: string, hop: number): boolean =>
    hop < n

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, store, mailer } = deps
  const now = deps.now ?? Date.now
  const limiter = new RateLimiter(config.rateLimits, now)
  const blobStore = deps.blobs ?? openBlobStore(config.blob)
  const protocolMin = deps.protocolMin ?? PROTOCOL_MIN
  const hub = new LiveHub()
  const limits = deps.limits ?? new LimitChecker({ hosted: config.hosted, plans: config.billing.plans, store, now })
  // Zähler für Grenzen, deren Tabellen Teilen/Orgs anlegen
  // abgelaufene Links (Grabstein bis zum endgültigen Löschen) zählen nicht
  limits.setCounter('links', async (accountId) => (await store.listLinks(accountId)).filter((l) => l.expires_at === null || Number(l.expires_at) > now()).length)
  limits.setCounter('seats', async (_accountId, orgId) => (orgId ? await store.countOrgMembers(orgId) : 0))
  // Stufe einer Organisation = Stufe ihres zahlenden Kontos (des Anlegenden bzw. eines owners)
  const orgPayer = async (orgId: string): Promise<string | null> => (await store.orgOwners(orgId))[0] ?? null
  const shareLimits: LimitsHook = deps.shareLimits ?? {
    // Plätze zählen beim zahlenden Konto der Organisation (gebuchte Plätze), nicht beim einladenden Admin
    check: async (accountId, kind, scopeId) => limits.check(kind === 'seats' && scopeId ? ((await orgPayer(scopeId)) ?? accountId) : accountId, kind, scopeId),
    async orgTier(orgId) {
      const payer = await orgPayer(orgId)
      return payer ? (await limits.effective(payer)).tier : 'free'
    },
    async seats(orgId) {
      const payer = await orgPayer(orgId)
      return payer ? (await limits.limitsOf(payer)).seats : null
    }
  }

  const app = Fastify({
    bodyLimit: config.bodyLimit,
    // Zahl = so viele Proxy-Stufen (Fastify selbst lehnt reine Stufenzahlen ab, daher als Funktion), Liste = vertraute Adressen
    trustProxy: typeof config.trustProxy === 'number' ? trustHops(config.trustProxy) : config.trustProxy,
    // JSON-Logs ohne Inhalte, Tokens, E-Mail-Adressen (src/log.ts)
    logger: deps.logger === undefined || deps.logger === false ? false : logOptions(typeof deps.logger === 'object' ? (deps.logger as Record<string, unknown>) : {}),
  })
  app.decorateRequest('ctx', null)

  // ---------- Versionsverträglichkeit (wire.ts, CLIENT_PROTOCOL_HEADER) ----------
  // Nur wenn die App ihre Version mitschickt; /v1/info bleibt offen, damit eine zu alte App die Meldung zeigen kann.
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/v1/') || req.url.startsWith('/v1/info')) return
    const proto = req.headers[CLIENT_PROTOCOL_HEADER]
    if (typeof proto === 'string' && proto !== '') {
      const n = Number(proto)
      if (!Number.isSafeInteger(n) || n < 1) return reply.status(400).send({ error: 'Ungültige Protokollversion', code: 'invalid' } satisfies ErrorWire)
      if (n < protocolMin) return reply.status(426).send({ error: appOutdatedMessage(), code: 'upgrade' } satisfies ErrorWire)
    }
    const ver = req.headers[CLIENT_VERSION_HEADER]
    if (config.minAppVersion && typeof ver === 'string' && ver !== '') {
      const c = compareVersions(ver, config.minAppVersion)
      if (c !== null && c < 0)
        return reply
          .status(426)
          .send({ error: appOutdatedMessage(undefined, `der Server verlangt mindestens Version ${config.minAppVersion}`), code: 'upgrade' } satisfies ErrorWire)
    }
  })

  // ---------- Betrieb: Lebenszeichen und Bereitschaft ----------
  // /healthz: Prozess lebt (ohne Abhängigkeiten, für Container-Neustarts). /readyz: Datenbank und Dateispeicher
  // antworten (für Lastverteiler). Antworten nennen nur ok/fail – Fehlertexte stehen allein im Log.
  app.get('/healthz', async (_req, reply) => reply.header('cache-control', 'no-store').send({ status: 'ok' }))
  let ready: { at: number; ok: boolean; checks: { database: 'ok' | 'fail'; storage: 'ok' | 'fail' } } | null = null
  app.get('/readyz', async (req, reply) => {
    const t = Date.now()
    if (!ready || t - ready.at > READY_CACHE_MS) {
      const check = async (what: string, fn: () => Promise<void>): Promise<'ok' | 'fail'> => {
        try {
          await withTimeout(fn(), READY_TIMEOUT_MS)
          return 'ok'
        } catch (e) {
          req.log.error({ err: { message: (e as Error).message } }, `Bereitschaft: ${what} antwortet nicht`)
          return 'fail'
        }
      }
      const [database, storage] = await Promise.all([check('Datenbank', () => store.ping()), check('Dateispeicher', async () => blobStore.ping?.())])
      ready = { at: t, ok: database === 'ok' && storage === 'ok', checks: { database, storage } }
    }
    return reply
      .status(ready.ok ? 200 : 503)
      .header('cache-control', 'no-store')
      .send({ status: ready.ok ? 'ok' : 'fail', checks: ready.checks })
  })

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
    // Konto zum Löschen vorgemerkt: gesperrt bis zum Ablauf oder Zurücknehmen auf den Konto-Seiten (kein Lesen, kein Schreiben)
    if (s.account_delete_after !== null && s.account_delete_after !== undefined) throw deletionPendingError(Number(s.account_delete_after), config.billing.publicUrl)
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

  // Browser-Sitzung der Konto-Seiten: ersetzt den Bearer-Token nur auf einer festen Liste von Routen (routes/account.ts)
  const webAuth = createWebAuth({ config, store, now })
  async function requireAuth(req: FastifyRequest): Promise<void> {
    if (!req.headers.authorization && webAuth.accepts(req)) {
      req.ctx = await webAuth.resolve(req)
      return
    }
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
  /** Fehlversuche: blocked() prüft ohne zu zählen, strike() zählt einen Fehlschlag */
  const strikes = {
    check(key: string, max: number): void {
      if (limiter.blocked(key, max)) throw limited()
    },
    hit(key: string, max: number, windowMs: number): void {
      limiter.hit(key, max, windowMs)
    },
  }
  const opaque = (b: Body, key: string): string => {
    const v = b[key]
    if (typeof v !== 'string' || v.length === 0) throw invalid(`Feld „${key}“ fehlt oder ist leer`)
    if (Buffer.byteLength(v, 'utf8') > config.maxEntryBytes) throw new HttpError(413, 'limit', `Feld „${key}“ ist zu groß`)
    return v
  }
  /** wirksame Rolle (S-2): in Org-Bereichen gedeckelt durch die aktuelle Org-Rolle */
  async function effectiveRole(space: { org_id: string | null }, role: SpaceRole, accountId: string): Promise<SpaceRole> {
    if (!space.org_id) return role
    return capRole(role, space.org_id, await store.getOrgRole(space.org_id, accountId))
  }
  async function withEffectiveRole(m: MembershipRow, accountId: string): Promise<MembershipRow> {
    const role = await effectiveRole(m, m.role, accountId)
    return role === m.role ? m : { ...m, role }
  }
  async function membership(spaceId: string, accountId: string): Promise<MembershipRow> {
    const m = await store.getMembership(spaceId, accountId)
    if (!m) throw notFound('Bereich nicht gefunden') // Nicht-Mitglieder erfahren nicht, ob es ihn gibt
    return withEffectiveRole(m, accountId)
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
  const authMethods: ServerInfo['auth'] = config.oidc ? ['email', 'oidc'] : ['email']
  app.get('/v1/info', async () =>
    ({ name: config.name, protocol: PROTOCOL_VERSION, protocolMin, minApp: config.minAppVersion, hosted: config.hosted, auth: authMethods, features: [SERVER_FEATURE_STORE_ADMIN, SERVER_FEATURE_ROOM_RELAY, SERVER_FEATURE_ARTIFACT_LINKS, SERVER_FEATURE_LINK_SCRIPTS] }) satisfies ServerInfo,
  )

  // ---------- Anmeldung ----------
  app.post('/v1/auth/email', async (req, reply) => {
    const b = bodyOf(req)
    const email = str(b, 'email', 254).trim().toLowerCase()
    if (!EMAIL.test(email)) throw invalid('Ungültige E-Mail-Adresse')
    rate(`email-ip:${ip(req)}`, 10, 15 * 60_000)
    rate(`email-addr:${email}`, 5, 15 * 60_000)
    rate(`email-addr-day:${email}`, EMAIL_ADDR_PER_DAY, 24 * 60 * 60_000)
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

  // ---------- Anmeldung über den Firmen-Identitätsanbieter (OIDC) ----------
  if (config.oidc)
    registerOidcRoutes(app, {
      cfg: config.oidc,
      allowedEmails: config.allowedEmails,
      publicUrl: config.billing.publicUrl!, // parseOidcConfig verlangt PUBLIC_URL
      store,
      now,
      rate,
      ip,
      log: (m) => app.log.warn(m),
      async issueSession(email) {
        const account = await store.ensureAccount(email, randomUUID(), now())
        const token = await newSession(account.id, null)
        return { token, account: accountWire(account) }
      },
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
    // neues Gerät: Grenze der Stufe (bekannte Geräte dürfen sich immer wieder anmelden)
    if (!(await store.getDevice(cert.device))) await limits.check(c.accountId, 'devices')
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
  app.get('/v1/spaces', { preHandler: requireAuth }, async (req) => {
    const accountId = ctx(req).accountId
    const [list, orgs] = await Promise.all([store.listMemberships(accountId), store.listOrgs(accountId)])
    const orgRoles = new Map(orgs.map((o) => [o.id, o.role]))
    return list.map((m) => spaceWire({ ...m, role: capRole(m.role, m.org_id, m.org_id ? (orgRoles.get(m.org_id) ?? null) : null) }))
  })

  app.post('/v1/spaces', { preHandler: requireAuth }, async (req, reply) => {
    const c = ctx(req)
    const b = bodyOf(req)
    const spaceId = id(b.id, 'Bereichs-ID')
    const kind = oneOf(b.kind, SPACE_KINDS, 'Bereichstyp')
    const sealedKey = opaque(b, 'sealedKey')
    // verschlossener Name: bei geteilten Bereichen Pflicht, bei privaten leer
    const meta = kind === 'shared' ? opaque(b, 'meta') : ''
    const r = await store.createSpace({ id: spaceId, kind, accountId: c.accountId, sealedKey, now: now(), meta })
    const m = await store.getMembership(spaceId, c.accountId)
    if (r === 'exists' && !m) throw conflict('Bereichs-ID ist schon vergeben')
    return reply.status(r === 'created' ? 201 : 200).send(spaceWire(await withEffectiveRole(m!, c.accountId)))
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
    if (await guestBlocksObject(store, m.id, row.id)) throw conflict('In diesem Bereich ist ein Gast – er darf nur das eine geteilte Projekt sehen')
    const r = await store.createObject(row)
    if (r === 'conflict') throw conflict('Objekt-ID ist schon vergeben')
    return reply.status(r === 'created' ? 201 : 200).send(objectWire((await store.getObject(row.id))!))
  })

  // ---------- Log ----------
  async function objectFor(objectId: string, accountId: string): Promise<{ o: ObjectRow; m: MembershipRow }> {
    const o = await store.getObject(objectId)
    const m = o ? await store.getMembership(o.space_id, accountId) : null
    if (!o || !m) throw notFound('Objekt nicht gefunden')
    return { o, m: await withEffectiveRole(m, accountId) }
  }

  app.post<{ Params: { id: string } }>('/v1/objects/:id/log', { preHandler: requireAuth }, async (req) => {
    const c = ctx(req)
    const { o, m } = await objectFor(id(req.params.id, 'Objekt-ID'), c.accountId)
    // commenter/guest: nur Kommentar-Einträge (geprüft, sobald die Kennungen gelesen sind); viewer gar nichts
    if (!WRITE_ROLES.includes(m.role)) checkSpaceWrite(m.role, [])
    const b = bodyOf(req)
    if (!Array.isArray(b.entries) || b.entries.length === 0) throw invalid('„entries“ muss eine nicht-leere Liste sein')
    if (b.entries.length > APPEND_MAX_ENTRIES) throw new HttpError(413, 'limit', `Höchstens ${APPEND_MAX_ENTRIES} Einträge je Anfrage`)
    const entries = b.entries.map((e: unknown) => {
      if (!e || typeof e !== 'object') throw invalid('Ungültiger Eintrag')
      const eb = e as Body
      const body = opaque(eb, 'body')
      return { id: id(eb.id, 'Eintrags-ID'), body, size: Buffer.byteLength(body, 'utf8') }
    })
    // ohne keyVersion (Phase-1-Clients) gilt die aktuelle Version des Bereichs
    let keyVersion: number | null = null
    if (b.keyVersion !== undefined && b.keyVersion !== null) {
      if (!Number.isSafeInteger(b.keyVersion) || (b.keyVersion as number) < 1) throw invalid('Ungültige Schlüssel-Version')
      keyVersion = b.keyVersion as number
    }
    checkSpaceWrite(m.role, entries.map((e) => e.id))
    checkStoreAdminWrite(m.role, entries.map((e) => e.id))
    await checkArtifactWrite(store, o.id, c.accountId, m.role, entries.map((e) => e.id))
    const quota = await limits.storageQuota(o.space_id, config.quotaBytes)
    const seqs = await store.appendLog(o.id, c.deviceId, entries, now(), quota.bytes, keyVersion)
    if (seqs === 'quota' && quota.error) throw quota.error
    if (seqs === 'quota') throw new HttpError(413, 'limit', 'Speicherkontingent ist erschöpft – der Bereich kann nicht weiter wachsen')
    if (seqs === 'version') throw conflict('Der Schlüssel des Bereichs wurde gewechselt – bitte neu abgleichen und mit der aktuellen Version verschließen')
    hub.notify(await store.memberAccounts(o.space_id), Math.max(...seqs))
    return { seqs }
  })

  // Verdichten (Yjs-Änderungen eines Docs/Designs → eine Momentaufnahme). Der Server kennt die Inhalte nicht: er löscht
  // nur Einträge mit dem verdichtbaren Präfix, die das Gerät ausdrücklich nennt. Rechte wie beim Anhängen.
  app.post<{ Params: { id: string } }>('/v1/objects/:id/compact', { preHandler: requireAuth }, async (req) => {
    const c = ctx(req)
    const { o, m } = await objectFor(id(req.params.id, 'Objekt-ID'), c.accountId)
    if (!WRITE_ROLES.includes(m.role)) throw forbidden('Nur Lesezugriff in diesem Bereich')
    const b = bodyOf(req)
    if (!b.entry || typeof b.entry !== 'object') throw invalid('„entry“ fehlt')
    const eb = b.entry as Body
    const entryId = id(eb.id, 'Eintrags-ID')
    if (!entryId.startsWith(COMPACTABLE_PREFIX)) throw invalid('Nur verdichtbare Einträge')
    const body = opaque(eb, 'body')
    if (!Array.isArray(b.remove) || b.remove.length > COMPACT_MAX_REMOVE) throw invalid(`„remove“ muss eine Liste mit höchstens ${COMPACT_MAX_REMOVE} Einträgen sein`)
    const remove = b.remove.map((x: unknown) => {
      const r = id(x, 'Eintrags-ID')
      if (!r.startsWith(COMPACTABLE_PREFIX)) throw invalid('Nur verdichtbare Einträge')
      return r
    })
    let keyVersion: number | null = null
    if (b.keyVersion !== undefined && b.keyVersion !== null) {
      if (!Number.isSafeInteger(b.keyVersion) || (b.keyVersion as number) < 1) throw invalid('Ungültige Schlüssel-Version')
      keyVersion = b.keyVersion as number
    }
    // Momentaufnahme und gelöschte Einträge: nur an Artefakten, an denen das Konto schreiben darf
    checkStoreAdminWrite(m.role, [entryId, ...remove])
    await checkArtifactWrite(store, o.id, c.accountId, m.role, [entryId, ...remove])
    const quota = await limits.storageQuota(o.space_id, config.quotaBytes)
    const r = await store.compactLog(o.id, c.deviceId, { id: entryId, body, size: Buffer.byteLength(body, 'utf8') }, remove, now(), quota.bytes, keyVersion)
    if (r === 'quota' && quota.error) throw quota.error
    if (r === 'quota') throw new HttpError(413, 'limit', 'Speicherkontingent ist erschöpft – der Bereich kann nicht weiter wachsen')
    if (r === 'version') throw conflict('Der Schlüssel des Bereichs wurde gewechselt – bitte neu abgleichen und mit der aktuellen Version verschließen')
    hub.notify(await store.memberAccounts(o.space_id), r.seq)
    return r
  })

  // count=1: Gesamtzahl nur, wenn es mehr als eine Seite gibt (sonst ist sie die Seitenlänge – kein zweiter Zugriff)
  app.get<{ Params: { id: string }; Querystring: { after?: string; limit?: string; count?: string } }>('/v1/objects/:id/log', { preHandler: requireAuth }, async (req) => {
    const { o } = await objectFor(id(req.params.id, 'Objekt-ID'), ctx(req).accountId)
    const after = intParam(req.query.after, 0, 0, Number.MAX_SAFE_INTEGER)
    const limit = intParam(req.query.limit, FEED_DEFAULT, 1, FEED_MAX)
    const rows = await store.readLog(o.id, after, limit + 1)
    const more = rows.length > limit
    const entries = rows.slice(0, limit).map(logWire)
    const total = req.query.count === '1' ? (more ? await store.countLog(o.id, after) : entries.length) : undefined
    return { entries, last: entries.length ? entries[entries.length - 1].seq : after, more, ...(total !== undefined ? { total } : {}) }
  })

  app.get<{ Querystring: { after?: string; limit?: string; count?: string } }>('/v1/feed', { preHandler: requireAuth }, async (req) => {
    const after = intParam(req.query.after, 0, 0, Number.MAX_SAFE_INTEGER)
    const limit = intParam(req.query.limit, FEED_DEFAULT, 1, FEED_MAX)
    const rows = await store.feed(ctx(req).accountId, after, limit + 1)
    const more = rows.length > limit
    const entries = rows.slice(0, limit).map(logWire)
    const objects = (await store.getObjects([...new Set(entries.map((e) => e.object))])).map(objectWire)
    const total = req.query.count === '1' ? (more ? await store.countFeed(ctx(req).accountId, after) : entries.length) : undefined
    return { entries, objects, last: entries.length ? entries[entries.length - 1].seq : after, more, ...(total !== undefined ? { total } : {}) } satisfies FeedPage
  })

  await registerBillingRoutes(app, { config, store, limits, hub, now, requireAuth, stripeHttp: deps.stripeHttp })
  // ---------- Teilen, Links, Organisationen ----------
  const rc: RouteContext = {
    config,
    store,
    mailer,
    hub,
    now,
    limits: shareLimits,
    webDir: deps.webDir ?? resolve(dirname(fileURLToPath(import.meta.url)), '../web'),
    requireAuth,
    ctx,
    rate,
    strikes,
    ip,
    opaque,
    membership,
    objectFor,
    effectiveRole,
  }
  registerShareRoutes(app, rc)
  registerRightsRoutes(app, rc)
  registerOrgRoutes(app, rc)
  // ---------- Große Dateien (verschlüsselte Anhänge in Teilen) ----------
  // derselbe Blob-Speicher wie oben (einmal erzeugt)
  const blobs = blobStore
  // ---------- Konto-Seiten im Web (/konto) ----------
  const accountRoutes = await registerAccountRoutes(app, { config, store, mailer, hub, blobs, now, webDir: rc.webDir, requireAuth, rate, ip }, webAuth)
  app.decorate('sweepAccounts', accountRoutes.sweep)
  const blobRoutes = registerBlobRoutes(app, rc, {
    blobs: blobStore,
    storageQuota: (spaceId) => limits.storageQuota(spaceId, config.quotaBytes),
    fileMax: (spaceId) => limits.fileMax(spaceId),
  })
  app.decorate('sweepBlobs', blobRoutes.sweep)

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
  // Raum-Nachrichten (verschlossen, höchstens ROOM_BODY_MAX) brauchen mehr als die Anmeldung
  await app.register(websocket, { options: { maxPayload: 32 * 1024 } })
  const roomHub = new RoomHub()
  /** Darf das Konto den Raum dieses Objekts betreten? Mitglied im Bereich, kein Gast, Objekt nicht gelöscht */
  const mayRoom = async (object: string, accountId: string): Promise<boolean> => {
    const o = await store.getObject(object)
    if (!o || o.deleted) return false
    const m = await store.getMembership(o.space_id, accountId)
    if (!m) return false
    return (await withEffectiveRole(m, accountId)).role !== 'guest'
  }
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
    let room: RoomConn | null = null
    /** Nachrichten nach der Anmeldung: nur Räume; alles andere und Fehler still verwerfen */
    const onRoom = async (raw: Buffer): Promise<void> => {
      if (!room) return
      let m: { type?: unknown; object?: unknown; tag?: unknown; kv?: unknown; body?: unknown }
      try {
        m = JSON.parse(raw.toString('utf8')) as typeof m
      } catch {
        return
      }
      if (typeof m.object !== 'string' || !ID.test(m.object) || typeof m.tag !== 'string' || !TAG_RE.test(m.tag)) return
      const c = room
      if (m.type === 'room.join') {
        // join verweigert geschlossene Verbindungen (Socket während der Prüfung zu)
        if (await mayRoom(m.object, c.accountId)) roomHub.join(c, m.object, m.tag)
        return
      }
      if (m.type === 'room.leave') return roomHub.leave(c, m.object, m.tag)
      if (m.type !== 'room.send' || typeof m.body !== 'string' || !Number.isSafeInteger(m.kv)) return
      const recheck = roomHub.needsRecheck(c, m.object, m.tag)
      if (recheck === null) return
      if (recheck) {
        // Mitgliedschaft entzogen: Raum verlassen statt weiterreichen
        if (!(await mayRoom(m.object, c.accountId))) return roomHub.leave(c, m.object, m.tag)
        roomHub.refresh(c, m.object, m.tag) // nie neu betreten: die regelmäßige Prüfung kann inzwischen entfernt haben
      }
      roomHub.send(c, m.object, m.tag, m.kv as number, m.body)
    }
    const timer = setTimeout(() => {
      release()
      socket.close(4401, 'Keine Anmeldung')
    }, config.liveAuthTimeoutMs)
    // der Reihe nach: ein hello direkt nach room.join darf nicht vor dem Betreten ankommen
    let chain: Promise<void> = Promise.resolve()
    let queued = 0
    socket.on('message', async (raw: Buffer) => {
      if (detach) {
        if (queued >= ROOM_LIMITS.queue) return
        queued++
        chain = chain.then(() => onRoom(raw)).catch(() => undefined).finally(() => void queued--)
        return
      }
      if (authing) return // während der Anmeldung erwartet der Server nichts
      if (raw.length > 4096) {
        limiter.hit(`live-fail:${addr}`, LIVE_FAIL_MAX, LIVE_FAIL_WINDOW_MS)
        return socket.close(4401, 'Anmeldung ungültig')
      }
      authing = true
      try {
        const msg = JSON.parse(raw.toString('utf8')) as { type?: string; token?: string }
        if (msg.type !== 'auth' || typeof msg.token !== 'string' || msg.token.length > 256) throw unauth()
        const c = await resolveSession(msg.token, null)
        clearTimeout(timer)
        release()
        if (socket.readyState !== 1) return
        detach = hub.add(socket, c.accountId, c.deviceId, c.tokenHash)
        room = roomHub.conn(socket, c.accountId)
        socket.send(JSON.stringify({ type: 'hello', account: c.accountId, features: [SERVER_FEATURE_ROOM_RELAY] } satisfies LiveMessage))
      } catch (e) {
        clearTimeout(timer)
        release()
        // vorgemerktes Konto: gültige Anmeldung, aber gesperrt – eigener Code, kein Fehlversuch
        if (e instanceof HttpError && e.code === 'deletion_pending') {
          socket.close(LIVE_CLOSE_DELETION_PENDING, 'Konto zum Löschen vorgemerkt')
          return
        }
        limiter.hit(`live-fail:${addr}`, LIVE_FAIL_MAX, LIVE_FAIL_WINDOW_MS)
        socket.close(4401, 'Anmeldung ungültig')
      }
    })
    socket.on('close', () => {
      clearTimeout(timer)
      release()
      if (room) roomHub.drop(room)
      room = null
      detach?.()
    })
  })

  // ---------- Aufräumen ----------
  const sweep = setInterval(() => {
    limiter.sweep()
    store.cleanup(now()).catch((e: Error) => app.log.error({ err: { message: e.message } }, 'Aufräumen fehlgeschlagen'))
    store.web.cleanup(now()).catch((e: Error) => app.log.error({ err: { message: e.message } }, 'Aufräumen der Web-Sitzungen fehlgeschlagen'))
    blobRoutes.sweep().catch((e: Error) => app.log.error({ err: { message: e.message } }, 'Aufräumen der Uploads fehlgeschlagen'))
    accountRoutes.sweep().catch((e: Error) => app.log.error({ err: { message: e.message } }, 'Endgültiges Löschen vorgemerkter Konten fehlgeschlagen'))
  }, 60_000)
  // Räume: Zuhörer regelmäßig neu prüfen – wer aus dem Bereich entfernt wurde, hört nicht weiter mit
  const roomSweep = setInterval(() => void recheckRooms().catch((e: Error) => app.log.error({ err: { message: e.message } }, 'Prüfung der Räume fehlgeschlagen')), 30_000)
  roomSweep.unref()
  // nie zwei Läufe zugleich; ein Fehler bricht den Lauf ab – sicher, ungeprüfte Zuhörer werden nach deafMs taub
  let rechecking = false
  async function recheckRooms(): Promise<void> {
    if (rechecking) return
    rechecking = true
    try {
      const seen = new Map<string, boolean>()
      for (const { conn, object, tag } of roomHub.stale()) {
        const k = `${object}/${conn.accountId}`
        let ok = seen.get(k)
        if (ok === undefined) seen.set(k, (ok = await mayRoom(object, conn.accountId)))
        if (ok) roomHub.refresh(conn, object, tag)
        else roomHub.leave(conn, object, tag)
      }
    } finally {
      rechecking = false
    }
  }
  sweep.unref()
  app.addHook('preClose', async () => hub.closeAll())
  app.addHook('onClose', async () => {
    clearInterval(sweep)
    clearInterval(roomSweep)
  })

  return app
}
