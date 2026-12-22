// Sync server for Alraune: REST under /v1 and live notifications under /v1/live, as described in
// packages/protocol/src/wire.ts (phase 1) and wire-share.ts (sharing, links, organizations). The server never sees plaintext contents: body, meta, wrappedKey,
// sealedKey and sealed are opaque strings to it, of which only the length is checked.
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
  SERVER_FEATURE_LINK_FILES,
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
/** Session without device (freshly signed in or issued for a device to be paired) */
export const UNBOUND_SESSION_MS = 15 * 60_000
/** Session bound to a registered device */
export const BOUND_SESSION_MS = 180 * 24 * 60 * 60_000
const FEED_MAX = 500
const FEED_DEFAULT = 200
const APPEND_MAX_ENTRIES = 500
const WRITE_ROLES: SpaceRole[] = ['owner', 'admin', 'editor']
/** via POST /v1/spaces; team and org spaces are only created via /v1/orgs */
const SPACE_KINDS: SpaceKind[] = ['private', 'shared']
const OBJECT_KINDS: ObjectKind[] = ['project', 'thread', 'chat', 'artifact']
const PAIRING_ID = /^[A-Za-z0-9_-]{22}$/
/** 32 bytes base64url without padding */
const NONCE = /^[A-Za-z0-9_-]{43}$/
/** Control characters (C0 and DEL) have no place in device names */
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

export interface AppDeps {
  config: Config
  store: Store
  mailer: Mailer
  /** Clock (tests move it) */
  now?: () => number
  /** Fastify logger; default: off */
  logger?: boolean | object
  /** Tier limits (only effective with HOSTED=true); default: from configuration and store */
  limits?: LimitChecker
  /** Tests only: replace hooks for sharing/orgs (default: derived from limits) */
  shareLimits?: LimitsHook
  /** Folder of the web view for links (default: server/web next to src/ or dist/) */
  webDir?: string
  /** Storage for large files (default: from config.blob – folder or S3) */
  blobs?: BlobStore
  /** oldest accepted protocol version (default PROTOCOL_MIN; tests simulate a later raise) */
  protocolMin?: number
  /** Tests only: Stripe calls against a local replica (fetch/base address) */
  stripeHttp?: { fetch?: FetchLike; apiBase?: string }
}


declare module 'fastify' {
  interface FastifyRequest {
    ctx: Ctx | null
  }
  interface FastifyInstance {
    /** remove never completed uploads (runs in the cleanup cycle; tests call it directly) */
    sweepBlobs(): Promise<void>
    /** permanently delete accounts with expired grace period (cleanup cycle; tests call it directly) */
    sweepAccounts(): Promise<number>
  }
}

// ---------- Conversion row → wire ----------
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

/** a result of /readyz is valid this long (S3 is not asked on every query) */
const READY_CACHE_MS = 5_000
const READY_TIMEOUT_MS = 3_000
/** Sign-in codes per address and day (against mail bombing via many IPs) */
export const EMAIL_ADDR_PER_DAY = 20

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('Timeout')), ms).unref())])

/** trusts the first n hops (peer and n−1 entries from X-Forwarded-For from the end) */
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
  // Counters for limits whose tables sharing/orgs create
  // expired links (tombstone until final deletion) do not count
  limits.setCounter('links', async (accountId) => (await store.listLinks(accountId)).filter((l) => l.expires_at === null || Number(l.expires_at) > now()).length)
  limits.setCounter('seats', async (_accountId, orgId) => (orgId ? await store.countOrgMembers(orgId) : 0))
  // Tier of an organization = tier of its paying account (the creator or an owner)
  const orgPayer = async (orgId: string): Promise<string | null> => (await store.orgOwners(orgId))[0] ?? null
  const shareLimits: LimitsHook = deps.shareLimits ?? {
    // Seats count for the organization's paying account (booked seats), not for the inviting admin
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
    // Number = that many proxy hops (Fastify itself rejects plain hop counts, hence as a function), list = trusted addresses
    trustProxy: typeof config.trustProxy === 'number' ? trustHops(config.trustProxy) : config.trustProxy,
    // JSON logs without contents, tokens, email addresses (src/log.ts)
    logger: deps.logger === undefined || deps.logger === false ? false : logOptions(typeof deps.logger === 'object' ? (deps.logger as Record<string, unknown>) : {}),
  })
  app.decorateRequest('ctx', null)

  // ---------- Version compatibility (wire.ts, CLIENT_PROTOCOL_HEADER) ----------
  // Only if the app sends its version; /v1/info stays open so that an app that is too old can show the message.
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/v1/') || req.url.startsWith('/v1/info')) return
    const proto = req.headers[CLIENT_PROTOCOL_HEADER]
    if (typeof proto === 'string' && proto !== '') {
      const n = Number(proto)
      if (!Number.isSafeInteger(n) || n < 1) return reply.status(400).send({ error: 'Invalid protocol version', code: 'invalid' } satisfies ErrorWire)
      if (n < protocolMin) return reply.status(426).send({ error: 'Please update the app – this version is no longer supported by the server', code: 'upgrade' } satisfies ErrorWire)
    }
    const ver = req.headers[CLIENT_VERSION_HEADER]
    if (config.minAppVersion && typeof ver === 'string' && ver !== '') {
      const c = compareVersions(ver, config.minAppVersion)
      if (c !== null && c < 0)
        return reply
          .status(426)
          .send({ error: `Please update the app – the server requires at least version ${config.minAppVersion}`, code: 'upgrade' } satisfies ErrorWire)
    }
  })

  // ---------- Operations: liveness and readiness ----------
  // /healthz: process is alive (without dependencies, for container restarts). /readyz: database and file storage
  // respond (for load balancers). Responses only say ok/fail – error texts appear only in the log.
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
          req.log.error({ err: { message: (e as Error).message } }, `Readiness: ${what} is not responding`)
          return 'fail'
        }
      }
      const [database, storage] = await Promise.all([check('database', () => store.ping()), check('file storage', async () => blobStore.ping?.())])
      ready = { at: t, ok: database === 'ok' && storage === 'ok', checks: { database, storage } }
    }
    return reply
      .status(ready.ok ? 200 : 503)
      .header('cache-control', 'no-store')
      .send({ status: ready.ok ? 'ok' : 'fail', checks: ready.checks })
  })

  app.setErrorHandler((err: Error & { statusCode?: number; code?: string; validation?: unknown }, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ ...err.extra, error: err.message, code: err.code } satisfies ErrorWire)
    if (err.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return reply.status(413).send({ error: 'Request is too large', code: 'limit' } satisfies ErrorWire)
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500)
      return reply.status(err.statusCode).send({ error: 'Invalid request', code: 'invalid' } satisfies ErrorWire)
    req.log.error({ err: { message: err.message, stack: err.stack } }, 'Internal error')
    return reply.status(500).send({ error: 'Internal error' } satisfies ErrorWire)
  })
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'Unknown path', code: 'not_found' } satisfies ErrorWire))

  // ---------- Check authentication ----------
  async function resolveSession(token: string, deviceHeader: string | null): Promise<Ctx> {
    const tokenHash = sha256(token)
    const s = await store.getSession(tokenHash)
    const t = now()
    if (!s || Number(s.expires_at) <= t) throw unauth('Sign-in invalid or expired')
    // bound session: the device must still belong to the account and must not be revoked
    if (s.device_id && (s.device_account_id !== s.account_id || s.device_revoked_at !== null)) throw unauth('Device revoked – please sign in again')
    const deviceId = s.device_id
    // X-Device only checks against an already bound session – only POST /v1/devices with device proof can bind.
    // For an unbound session the header is ignored: device IDs are visible to every session of the account.
    if (deviceHeader && deviceId && deviceHeader !== deviceId) throw forbidden('This sign-in belongs to a different device')
    // Account scheduled for deletion: locked until expiry or undo on the account pages (no reading, no writing)
    if (s.account_delete_after !== null && s.account_delete_after !== undefined) throw deletionPendingError(Number(s.account_delete_after), config.billing.publicUrl)
    // write last_seen only every 60 s
    if (t - Number(s.last_seen_at) > 60_000) {
      await store.touchSession(tokenHash, t)
      if (deviceId) await store.touchDevice(deviceId, t)
    }
    return { accountId: s.account_id, deviceId, tokenHash }
  }

  /** raw bearer token of the request (never stored, only hashed or used for the device proof) */
  function bearerToken(req: FastifyRequest): string {
    const h = req.headers.authorization
    if (!h || !h.startsWith('Bearer ')) throw unauth()
    const token = h.slice(7).trim()
    if (!token || token.length > 256) throw unauth()
    return token
  }

  // Browser session of the account pages: replaces the bearer token only on a fixed list of routes (routes/account.ts)
  const webAuth = createWebAuth({ config, store, now })
  async function requireAuth(req: FastifyRequest): Promise<void> {
    if (!req.headers.authorization && webAuth.accepts(req)) {
      req.ctx = await webAuth.resolve(req)
      return
    }
    const token = bearerToken(req)
    const dev = req.headers['x-device']
    const devHeader = typeof dev === 'string' && dev ? dev : null
    if (devHeader && !ID.test(devHeader)) throw invalid('Invalid X-Device header')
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
  /** Failed attempts: blocked() checks without counting, strike() counts a failure */
  const strikes = {
    check(key: string, max: number): void {
      if (limiter.blocked(key, max)) throw limited()
    },
    hit(key: string, max: number, windowMs: number): void {
      limiter.hit(key, max, windowMs)
    },
  }
  const opaque = (b: Body, key: string, max = config.maxEntryBytes): string => {
    const v = b[key]
    if (typeof v !== 'string' || v.length === 0) throw invalid(`Field "${key}" is missing or empty`)
    if (Buffer.byteLength(v, 'utf8') > max) throw new HttpError(413, 'limit', `Field "${key}" is too large`)
    return v
  }
  /** effective role (S-2): in org spaces capped by the current org role */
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
    if (!m) throw notFound('Space not found') // non-members do not learn whether it exists
    return withEffectiveRole(m, accountId)
  }
  /** new, still unbound session (15 minutes until device registration) */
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
    ({ name: config.name, protocol: PROTOCOL_VERSION, protocolMin, minApp: config.minAppVersion, hosted: config.hosted, auth: authMethods, features: [SERVER_FEATURE_STORE_ADMIN, SERVER_FEATURE_ROOM_RELAY, SERVER_FEATURE_ARTIFACT_LINKS, SERVER_FEATURE_LINK_SCRIPTS, SERVER_FEATURE_LINK_FILES] }) satisfies ServerInfo,
  )

  // ---------- Sign-in ----------
  app.post('/v1/auth/email', async (req, reply) => {
    const b = bodyOf(req)
    const email = str(b, 'email', 254).trim().toLowerCase()
    if (!EMAIL.test(email)) throw invalid('Invalid email address')
    rate(`email-ip:${ip(req)}`, 10, 15 * 60_000)
    rate(`email-addr:${email}`, 5, 15 * 60_000)
    rate(`email-addr-day:${email}`, EMAIL_ADDR_PER_DAY, 24 * 60 * 60_000)
    const code = randomInt(0, 100_000_000).toString().padStart(8, '0')
    const pending = randomBytes(16).toString('base64url')
    const expiresAt = now() + CODE_TTL_MS
    if (!isEmailAllowed(config.allowedEmails, email)) {
      // not allowed: same response as otherwise (no enumeration of allowed addresses), but no sending.
      // The stored hash matches no code, so that /v1/auth/verify behaves the same as well.
      await store.createPending({ id: pending, email, code_hash: sha256(`${config.pepper}:${pending}:${token32()}`), expires_at: expiresAt })
      return { pending, expiresAt: isoReq(expiresAt) } satisfies AuthPending
    }
    await store.createPending({ id: pending, email, code_hash: sha256(`${config.pepper}:${pending}:${code}`), expires_at: expiresAt })
    try {
      await mailer.sendLoginCode(email, code)
    } catch (e) {
      await store.deletePending(pending)
      req.log.error({ err: { message: (e as Error).message } }, 'Could not send the sign-in code')
      return reply.status(503).send({ error: 'Could not send the sign-in code' } satisfies ErrorWire)
    }
    return { pending, expiresAt: isoReq(expiresAt) } satisfies AuthPending
  })

  app.post('/v1/auth/verify', async (req) => {
    const b = bodyOf(req)
    const pending = str(b, 'pending', 64)
    const code = str(b, 'code', 32).replace(/\s+/g, '')
    rate(`verify-ip:${ip(req)}`, 30, 15 * 60_000)
    const p = await store.getPending(pending)
    if (!p || Number(p.expires_at) <= now()) throw unauth('Code expired – please request a new one')
    if (Number(p.attempts) >= CODE_MAX_ATTEMPTS) {
      await store.deletePending(pending)
      throw new HttpError(429, 'limit', 'Too many attempts – please request a new code')
    }
    const want = Buffer.from(p.code_hash, 'hex')
    const got = Buffer.from(sha256(`${config.pepper}:${pending}:${code}`), 'hex')
    if (!/^\d{8}$/.test(code) || !timingSafeEqual(want, got) || !isEmailAllowed(config.allowedEmails, p.email)) {
      const n = await store.bumpPendingAttempts(pending)
      if (n >= CODE_MAX_ATTEMPTS) {
        await store.deletePending(pending)
        throw new HttpError(429, 'limit', 'Too many attempts – please request a new code')
      }
      throw unauth('Incorrect code')
    }
    await store.deletePending(pending)
    const account = await store.ensureAccount(p.email, randomUUID(), now())
    const token = await newSession(account.id, null)
    return { token, account: accountWire(account) } satisfies AuthSession
  })

  // ---------- Sign-in via the company identity provider (OIDC) ----------
  if (config.oidc)
    registerOidcRoutes(app, {
      cfg: config.oidc,
      allowedEmails: config.allowedEmails,
      publicUrl: config.billing.publicUrl!, // parseOidcConfig requires PUBLIC_URL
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
    // only registered devices issue: this way the new session ends when the issuing device is removed
    if (!c.deviceId) throw forbidden('Only a registered device can issue further sign-ins')
    rate(`session-acct:${c.accountId}`, 30, 60 * 60_000)
    const account = await store.getAccount(c.accountId)
    if (!account) throw unauth()
    const token = await newSession(account.id, c.deviceId) // the new device binds itself on registration
    return { token, account: accountWire(account) } satisfies AuthSession
  })

  app.delete('/v1/auth/session', { preHandler: requireAuth }, async (req, reply) => {
    const c = ctx(req)
    await store.deleteSession(c.tokenHash)
    hub.closeSessions([c.tokenHash], 'Abgemeldet')
    return reply.status(204).send()
  })

  // ---------- Account ----------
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
    if ((await identityId(unb64(identity.signPublic))) !== identity.id) throw invalid('Identity ID does not match the signing key')
    if ((await store.setIdentity(ctx(req).accountId, identity)) === 'conflict') throw conflict('A different identity is already set up for this account')
    const a = await store.getAccount(ctx(req).accountId)
    return accountWire(a!)
  })

  // ---------- Devices ----------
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
      throw invalid('Device certificate missing or corrupted')
    }
    if (cert.name.length === 0 || cert.name.length > 100) throw invalid('Device name must be 1–100 characters long')
    if (CONTROL_CHARS.test(cert.name)) throw invalid('Device name must not contain control characters')
    key32(cert.device, 'Device key')
    const account = await store.getAccount(c.accountId)
    if (!account?.sign_public) throw conflict('Set up the account identity first')
    if (cert.person !== account.sign_public) throw forbidden('Certificate does not come from this account\'s identity')
    if (!(await verifyDeviceCertificate(cert))) throw invalid('Device certificate signature is invalid')
    // Device proof: only whoever has the private device key can bind this sign-in to the device
    if (typeof b.proof !== 'string' || b.proof.length === 0 || b.proof.length > 200 || !(await verifyDeviceBindProof(cert.device, bearerToken(req), b.proof)))
      throw forbidden('Device proof missing or invalid')
    if (c.deviceId && c.deviceId !== cert.device) throw forbidden('This sign-in already belongs to a different device')
    // new device: tier limit (known devices may always sign in again)
    if (!(await store.getDevice(cert.device))) await limits.check(c.accountId, 'devices')
    const t = now()
    const certificate = JSON.stringify(cert)
    const row: DeviceRow = { id: cert.device, account_id: c.accountId, name: cert.name, certificate, created_at: t, last_seen_at: t, revoked_at: null }
    const r = await store.insertDevice(row)
    if (r === 'conflict') throw conflict('This device is already taken or has been revoked')
    // Re-sign-in of a known device: only with exactly the stored certificate
    if (r === 'exists' && (await store.getDevice(cert.device))?.certificate !== certificate)
      throw conflict('This device is registered with a different certificate')
    // Bind the sign-in to the device: valid for 180 days from now. If a concurrent request has already bound it to another
    // device, a just-created device is withdrawn again right away
    if (!c.deviceId && !(await store.bindSession(c.tokenHash, cert.device, t + BOUND_SESSION_MS))) {
      if (r === 'created') await store.revokeDevice(c.accountId, cert.device, t)
      throw conflict('This sign-in was just bound to a different device')
    }
    await store.touchDevice(cert.device, t)
    const d = await store.getDevice(cert.device)
    return reply.status(r === 'created' ? 201 : 200).send(deviceWire(d!))
  })

  app.get('/v1/devices', { preHandler: requireAuth }, async (req) => (await store.listDevices(ctx(req).accountId)).map(deviceWire))

  app.delete<{ Params: { id: string } }>('/v1/devices/:id', { preHandler: requireAuth }, async (req, reply) => {
    const deviceId = id(req.params.id, 'device ID')
    const ended = await store.revokeDevice(ctx(req).accountId, deviceId, now())
    if (!ended) throw notFound('Device not found')
    hub.closeDevice(deviceId)
    hub.closeSessions(ended, 'Device revoked')
    return reply.status(204).send()
  })

  // ---------- Spaces ----------
  app.get('/v1/spaces', { preHandler: requireAuth }, async (req) => {
    const accountId = ctx(req).accountId
    const [list, orgs] = await Promise.all([store.listMemberships(accountId), store.listOrgs(accountId)])
    const orgRoles = new Map(orgs.map((o) => [o.id, o.role]))
    return list.map((m) => spaceWire({ ...m, role: capRole(m.role, m.org_id, m.org_id ? (orgRoles.get(m.org_id) ?? null) : null) }))
  })

  app.post('/v1/spaces', { preHandler: requireAuth }, async (req, reply) => {
    const c = ctx(req)
    const b = bodyOf(req)
    const spaceId = id(b.id, 'space ID')
    const kind = oneOf(b.kind, SPACE_KINDS, 'space type')
    const sealedKey = opaque(b, 'sealedKey')
    // sealed name: mandatory for shared spaces, empty for private ones
    const meta = kind === 'shared' ? opaque(b, 'meta') : ''
    const r = await store.createSpace({ id: spaceId, kind, accountId: c.accountId, sealedKey, now: now(), meta })
    const m = await store.getMembership(spaceId, c.accountId)
    if (r === 'exists' && !m) throw conflict('Space ID is already taken')
    return reply.status(r === 'created' ? 201 : 200).send(spaceWire(await withEffectiveRole(m!, c.accountId)))
  })

  app.get<{ Params: { space: string } }>('/v1/spaces/:space', { preHandler: requireAuth }, async (req) =>
    spaceWire(await membership(id(req.params.space, 'space ID'), ctx(req).accountId)),
  )

  app.get<{ Params: { space: string } }>('/v1/spaces/:space/objects', { preHandler: requireAuth }, async (req) => {
    const m = await membership(id(req.params.space, 'space ID'), ctx(req).accountId)
    return (await store.listObjects(m.id)).map(objectWire)
  })

  app.post<{ Params: { space: string } }>('/v1/spaces/:space/objects', { preHandler: requireAuth }, async (req, reply) => {
    const m = await membership(id(req.params.space, 'space ID'), ctx(req).accountId)
    if (!WRITE_ROLES.includes(m.role)) throw forbidden('Read-only access in this space')
    const b = bodyOf(req)
    const row = {
      id: id(b.id, 'object ID'),
      space_id: m.id,
      kind: oneOf(b.kind, OBJECT_KINDS, 'object type'),
      wrapped_key: opaque(b, 'wrappedKey'),
      meta: opaque(b, 'meta'),
      created_at: now(),
    }
    if (await guestBlocksObject(store, m.id, row.id)) throw conflict('There is a guest in this space – they may only see the one shared project')
    const r = await store.createObject(row)
    if (r === 'conflict') throw conflict('Object ID is already taken')
    return reply.status(r === 'created' ? 201 : 200).send(objectWire((await store.getObject(row.id))!))
  })

  // ---------- Log ----------
  async function objectFor(objectId: string, accountId: string): Promise<{ o: ObjectRow; m: MembershipRow }> {
    const o = await store.getObject(objectId)
    const m = o ? await store.getMembership(o.space_id, accountId) : null
    if (!o || !m) throw notFound('Object not found')
    return { o, m: await withEffectiveRole(m, accountId) }
  }

  app.post<{ Params: { id: string } }>('/v1/objects/:id/log', { preHandler: requireAuth }, async (req) => {
    const c = ctx(req)
    const { o, m } = await objectFor(id(req.params.id, 'object ID'), c.accountId)
    // commenter/guest: only comment entries (checked as soon as the identifiers are read); viewer nothing at all
    if (!WRITE_ROLES.includes(m.role)) checkSpaceWrite(m.role, [])
    const b = bodyOf(req)
    if (!Array.isArray(b.entries) || b.entries.length === 0) throw invalid('"entries" must be a non-empty list')
    if (b.entries.length > APPEND_MAX_ENTRIES) throw new HttpError(413, 'limit', `At most ${APPEND_MAX_ENTRIES} entries per request`)
    const entries = b.entries.map((e: unknown) => {
      if (!e || typeof e !== 'object') throw invalid('Invalid entry')
      const eb = e as Body
      const body = opaque(eb, 'body')
      return { id: id(eb.id, 'entry ID'), body, size: Buffer.byteLength(body, 'utf8') }
    })
    // without keyVersion (phase 1 clients) the current version of the space applies
    let keyVersion: number | null = null
    if (b.keyVersion !== undefined && b.keyVersion !== null) {
      if (!Number.isSafeInteger(b.keyVersion) || (b.keyVersion as number) < 1) throw invalid('Invalid key version')
      keyVersion = b.keyVersion as number
    }
    checkSpaceWrite(m.role, entries.map((e) => e.id))
    checkStoreAdminWrite(m.role, entries.map((e) => e.id))
    await checkArtifactWrite(store, o.id, c.accountId, m.role, entries.map((e) => e.id))
    const quota = await limits.storageQuota(o.space_id, config.quotaBytes)
    const seqs = await store.appendLog(o.id, c.deviceId, entries, now(), quota.bytes, keyVersion)
    if (seqs === 'quota' && quota.error) throw quota.error
    if (seqs === 'quota') throw new HttpError(413, 'limit', 'Storage quota exhausted – the space cannot grow any further')
    if (seqs === 'version') throw conflict('The space key has been rotated – please sync again and encrypt with the current version')
    hub.notify(await store.memberAccounts(o.space_id), Math.max(...seqs))
    return { seqs }
  })

  // Compaction (Yjs changes of a doc/design → one snapshot). The server does not know the contents: it only deletes
  // entries with the compactable prefix that the device explicitly names. Permissions as when appending.
  app.post<{ Params: { id: string } }>('/v1/objects/:id/compact', { preHandler: requireAuth }, async (req) => {
    const c = ctx(req)
    const { o, m } = await objectFor(id(req.params.id, 'object ID'), c.accountId)
    if (!WRITE_ROLES.includes(m.role)) throw forbidden('Read-only access in this space')
    const b = bodyOf(req)
    if (!b.entry || typeof b.entry !== 'object') throw invalid('"entry" is missing')
    const eb = b.entry as Body
    const entryId = id(eb.id, 'entry ID')
    if (!entryId.startsWith(COMPACTABLE_PREFIX)) throw invalid('Only compactable entries')
    const body = opaque(eb, 'body')
    if (!Array.isArray(b.remove) || b.remove.length > COMPACT_MAX_REMOVE) throw invalid(`"remove" must be a list with at most ${COMPACT_MAX_REMOVE} entries`)
    const remove = b.remove.map((x: unknown) => {
      const r = id(x, 'entry ID')
      if (!r.startsWith(COMPACTABLE_PREFIX)) throw invalid('Only compactable entries')
      return r
    })
    let keyVersion: number | null = null
    if (b.keyVersion !== undefined && b.keyVersion !== null) {
      if (!Number.isSafeInteger(b.keyVersion) || (b.keyVersion as number) < 1) throw invalid('Invalid key version')
      keyVersion = b.keyVersion as number
    }
    // Snapshot and deleted entries: only on artifacts the account may write to
    checkStoreAdminWrite(m.role, [entryId, ...remove])
    await checkArtifactWrite(store, o.id, c.accountId, m.role, [entryId, ...remove])
    const quota = await limits.storageQuota(o.space_id, config.quotaBytes)
    const r = await store.compactLog(o.id, c.deviceId, { id: entryId, body, size: Buffer.byteLength(body, 'utf8') }, remove, now(), quota.bytes, keyVersion)
    if (r === 'quota' && quota.error) throw quota.error
    if (r === 'quota') throw new HttpError(413, 'limit', 'Storage quota exhausted – the space cannot grow any further')
    if (r === 'version') throw conflict('The space key has been rotated – please sync again and encrypt with the current version')
    hub.notify(await store.memberAccounts(o.space_id), r.seq)
    return r
  })

  // count=1: total only if there is more than one page (otherwise it is the page length – no second access)
  app.get<{ Params: { id: string }; Querystring: { after?: string; limit?: string; count?: string } }>('/v1/objects/:id/log', { preHandler: requireAuth }, async (req) => {
    const { o } = await objectFor(id(req.params.id, 'object ID'), ctx(req).accountId)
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
  // ---------- Sharing, links, organizations ----------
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
  // ---------- Large files (encrypted attachments in parts) ----------
  // the same blob storage as above (created once)
  const blobs = blobStore
  // ---------- Account pages on the web (/konto) ----------
  const accountRoutes = await registerAccountRoutes(app, { config, store, mailer, hub, blobs, now, webDir: rc.webDir, requireAuth, rate, ip }, webAuth)
  app.decorate('sweepAccounts', accountRoutes.sweep)
  const blobRoutes = registerBlobRoutes(app, rc, {
    blobs: blobStore,
    storageQuota: (spaceId) => limits.storageQuota(spaceId, config.quotaBytes),
    fileMax: (spaceId) => limits.fileMax(spaceId),
  })
  app.decorate('sweepBlobs', blobRoutes.sweep)

  // ---------- Pairing ----------
  // All calls authenticated and only for the account that created the pairing. Foreign accounts get 404 –
  // they do not learn whether the pairing exists. Flow see packages/protocol/src/wire.ts (section "Pairing").
  const pairingId = (v: string): string => {
    if (!PAIRING_ID.test(v)) throw invalid('Invalid pairing ID')
    return v
  }
  const pairingGone = (): HttpError => notFound('Pairing not found or expired')

  app.post('/v1/pairing', { preHandler: requireAuth }, async (req, reply) => {
    const c = ctx(req)
    rate(`pair-ip:${ip(req)}`, 30, 10 * 60_000)
    rate(`pair-acct:${c.accountId}`, 30, 10 * 60_000)
    const raw = bodyOf(req).pairingId
    if (typeof raw !== 'string') throw invalid('Invalid pairing ID')
    const t = now()
    if (!(await store.createPairing({ id: pairingId(raw), accountId: c.accountId, createdAt: t, expiresAt: t + PAIRING_TTL_MS })))
      throw conflict('Pairing ID is already taken')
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
        if (!NONCE.test(value)) throw invalid('nonce must be 32 bytes base64url (43 characters)')
      }
      const r = await store.setPairingField(pid, c.accountId, field, value, now())
      if (r === 'not_found') throw pairingGone()
      if (r === 'conflict') throw conflict('This pairing step is already done')
      if (r === 'order') throw conflict('The previous pairing step is still missing')
      return reply.status(204).send()
    }
  const getNonce = (field: 'challenge' | 'reveal') =>
    async function (req: FastifyRequest<{ Params: { id: string } }>): Promise<PairingNonce> {
      const c = ctx(req)
      rate(`pair-poll:${c.accountId}`, 600, 10 * 60_000)
      const p = await store.getPairing(pairingId(req.params.id))
      if (!p || p.account_id !== c.accountId || Number(p.expires_at) <= now()) throw pairingGone()
      const nonce = p[field]
      if (!nonce) throw notFound('Not set yet')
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
    if (!sealed) throw notFound('No answer yet, expired or already picked up')
    return { sealed } satisfies PairingAnswer
  })

  // ---------- Live ----------
  // Room messages (sealed, at most ROOM_BODY_MAX) need more than the auth frame
  await app.register(websocket, { options: { maxPayload: 32 * 1024 } })
  const roomHub = new RoomHub()
  /** May the account enter the room of this object? Member of the space, not a guest, object not deleted */
  const mayRoom = async (object: string, accountId: string): Promise<boolean> => {
    const o = await store.getObject(object)
    if (!o || o.deleted) return false
    const m = await store.getMembership(o.space_id, accountId)
    if (!m) return false
    return (await withEffectiveRole(m, accountId)).role !== 'guest'
  }
  /** not yet authenticated connections per IP */
  const pendingLive = new Map<string, number>()
  const LIVE_FAIL_MAX = 30
  const LIVE_FAIL_WINDOW_MS = 10 * 60_000
  app.get('/v1/live', { websocket: true }, (socket, req) => {
    const addr = ip(req)
    if (limiter.blocked(`live-fail:${addr}`, LIVE_FAIL_MAX)) {
      socket.close(4429, 'Too many failed attempts – please wait a moment')
      return
    }
    const open = pendingLive.get(addr) ?? 0
    if (open >= config.liveMaxPendingPerIp) {
      socket.close(4429, 'Too many open connections')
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
    /** Messages after authentication: only rooms; silently discard everything else and errors */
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
        // join refuses closed connections (socket closed during the check)
        if (await mayRoom(m.object, c.accountId)) roomHub.join(c, m.object, m.tag)
        return
      }
      if (m.type === 'room.leave') return roomHub.leave(c, m.object, m.tag)
      if (m.type !== 'room.send' || typeof m.body !== 'string' || !Number.isSafeInteger(m.kv)) return
      const recheck = roomHub.needsRecheck(c, m.object, m.tag)
      if (recheck === null) return
      if (recheck) {
        // membership revoked: leave the room instead of relaying
        if (!(await mayRoom(m.object, c.accountId))) return roomHub.leave(c, m.object, m.tag)
        roomHub.refresh(c, m.object, m.tag) // never re-enter: the regular check may have removed it in the meantime
      }
      roomHub.send(c, m.object, m.tag, m.kv as number, m.body)
    }
    const timer = setTimeout(() => {
      release()
      socket.close(4401, 'Not signed in')
    }, config.liveAuthTimeoutMs)
    // in order: a hello directly after room.join must not arrive before entering
    let chain: Promise<void> = Promise.resolve()
    let queued = 0
    socket.on('message', async (raw: Buffer) => {
      if (detach) {
        if (queued >= ROOM_LIMITS.queue) return
        queued++
        chain = chain.then(() => onRoom(raw)).catch(() => undefined).finally(() => void queued--)
        return
      }
      if (authing) return // during authentication the server expects nothing
      if (raw.length > 4096) {
        limiter.hit(`live-fail:${addr}`, LIVE_FAIL_MAX, LIVE_FAIL_WINDOW_MS)
        return socket.close(4401, 'Invalid sign-in')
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
        // scheduled account: valid sign-in, but locked – own code, no failed attempt
        if (e instanceof HttpError && e.code === 'deletion_pending') {
          socket.close(LIVE_CLOSE_DELETION_PENDING, 'Account scheduled for deletion')
          return
        }
        limiter.hit(`live-fail:${addr}`, LIVE_FAIL_MAX, LIVE_FAIL_WINDOW_MS)
        socket.close(4401, 'Invalid sign-in')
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

  // ---------- Cleanup ----------
  const sweep = setInterval(() => {
    limiter.sweep()
    store.cleanup(now()).catch((e: Error) => app.log.error({ err: { message: e.message } }, 'Cleanup failed'))
    store.web.cleanup(now()).catch((e: Error) => app.log.error({ err: { message: e.message } }, 'Cleanup of web sessions failed'))
    blobRoutes.sweep().catch((e: Error) => app.log.error({ err: { message: e.message } }, 'Cleanup of uploads failed'))
    accountRoutes.sweep().catch((e: Error) => app.log.error({ err: { message: e.message } }, 'Final deletion of scheduled accounts failed'))
  }, 60_000)
  // Rooms: regularly recheck listeners – whoever was removed from the space no longer listens in
  const roomSweep = setInterval(() => void recheckRooms().catch((e: Error) => app.log.error({ err: { message: e.message } }, 'Room check failed')), 30_000)
  roomSweep.unref()
  // never two runs at once; an error aborts the run – safe, unchecked listeners go deaf after deafMs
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
