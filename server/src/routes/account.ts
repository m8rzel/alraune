// Konto-Seiten im Web (/konto): Anmelden per E-Mail-Link oder Passkey, Abo und Rechnungen (Billing-Routen),
// Organisation und Sitze (Org-Routen), Passkeys, Daten exportieren, Konto löschen.
//
// Konto löschen mit Karenzzeit (ACCOUNT_DELETE_GRACE_DAYS, Standard 14): DELETE /v1/web/account merkt nur vor. Bis
// zum Ablauf ist das Konto für die App gesperrt (403 deletion_pending, Live-Kanal 4403), die Konto-Seiten zeigen
// Datum und „Löschen zurücknehmen“. Nach Ablauf löscht der Aufräum-Lauf endgültig (derselbe Weg wie sofort).
// 0 Tage = sofort wie früher.
//
// Die Browser-Sitzung steckt in einem Cookie (__Host-, HttpOnly, Secure, SameSite=Strict) und gilt 12 Stunden. Sie ist
// bewusst schwächer gestellt als eine App-Sitzung: Mit ihr erreicht man nur die Web-Routen hier und eine feste Liste
// vorhandener Routen (Abo, Organisationen, Einladungen, /v1/me) – nie Bereiche, Log, Geräte oder Kopplung. Gegen CSRF
// verlangt jede Cookie-Anfrage außer dem Export-Download den Kopf X-Alraune-Web: 1 (setzen nur eigene Skripte; fremde
// Seiten bräuchten CORS, das der Server nicht erlaubt) und, falls vorhanden, eine Origin gleich PUBLIC_URL.
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LIVE_CLOSE_DELETION_PENDING } from '@alraune/protocol'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { BlobStore } from '../blob'
import { partKey } from '../blob-routes'
import { isEmailAllowed, type Config } from '../config'
import { EMAIL, HttpError, bodyOf, forbidden, id, invalid, iso, isoReq, notFound, sha256, str, token32, unauth, type Ctx } from '../http'
import type { LiveHub } from '../live'
import { formatDeleteAt, type Mailer } from '../mailer'
import type { Store } from '../store/types'
import type { DeletionBlocker, WebAuthMethod, WebSessionRow } from '../store/web-store'
import { ALGS, WebAuthnError, b64u, rpFromPublicUrl, verifyAssertion, verifyRegistration, type RpInfo } from '../webauthn'
import { zipStream, type ZipEntry } from '../zip'
import { BRAND_ASSETS, BRAND_ASSET_PREFIX } from '../brand-page'

export const WEB_COOKIE = '__Host-alraune_web'
export const WEB_SESSION_MS = 12 * 60 * 60_000
/** Konto löschen nur mit frischer Anmeldung */
export const FRESH_AUTH_MS = 30 * 60_000
export const MAGIC_TTL_MS = 15 * 60_000
export const HANDOFF_TTL_MS = 2 * 60_000
const CHALLENGE_TTL_MS = 5 * 60_000
const MAX_OPEN_CHALLENGES = 10_000
const MAX_PASSKEYS = 10
const LOG_PAGE = 500
const CRED_ID = /^[A-Za-z0-9_-]{16,1400}$/

/** Content-Security-Policy der Konto-Seiten: nur eigene Skripte und Stile, kein WebAssembly, kein Einbetten */
export const ACCOUNT_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; " +
  "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"

/** Konto zum Löschen vorgemerkt: klare Meldung für App und Konto-Seiten (403, Code deletion_pending) */
export function deletionPendingError(deleteAfter: number, publicUrl: string | null): HttpError {
  return new HttpError(
    403,
    'deletion_pending',
    `Account scheduled for deletion on ${formatDeleteAt(deleteAfter)}. To undo: sign in on the account pages${publicUrl ? ` (${publicUrl}/konto)` : ''} and choose "Cancel deletion".`,
    { deleteAt: new Date(deleteAfter).toISOString(), ...(publicUrl ? { undoUrl: `${publicUrl}/konto` } : {}) },
  )
}
const pendingUntil = (v: number | string | null | undefined): number | null => (v === null || v === undefined ? null : Number(v))

/** Vorhandene Routen, die eine Browser-Sitzung erreichen darf (Muster aus routeOptions.url) */
const COOKIE_ROUTES = [/^\/v1\/billing(\/|$)/, /^\/v1\/orgs(\/|$)/, /^\/v1\/invites(\/|$)/, /^\/v1\/me$/]

export interface WebAuth {
  /** trägt die Anfrage eine Browser-Sitzung, die diese Route erreichen darf? (dann ersetzt sie den Bearer-Token) */
  accepts(req: FastifyRequest): boolean
  /** Sitzung prüfen (inkl. CSRF-Schutz) und als Ctx liefern */
  resolve(req: FastifyRequest): Promise<Ctx>
}

export interface AccountRouteDeps {
  config: Config
  store: Store
  mailer: Mailer
  hub: LiveHub
  blobs: BlobStore
  now: () => number
  webDir: string
  requireAuth: (req: FastifyRequest) => Promise<void>
  rate: (key: string, max: number, windowMs: number) => void
  ip: (req: FastifyRequest) => string
}

function cookieOf(req: FastifyRequest): string | null {
  const raw = req.headers.cookie
  if (!raw) return null
  for (const part of raw.split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === WEB_COOKIE) {
      const v = part.slice(i + 1).trim()
      return /^[A-Za-z0-9_-]{43}$/.test(v) ? v : null
    }
  }
  return null
}
const setCookie = (reply: FastifyReply, token: string): FastifyReply =>
  reply.header('Set-Cookie', `${WEB_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${WEB_SESSION_MS / 1000}`)
const clearCookie = (reply: FastifyReply): FastifyReply => reply.header('Set-Cookie', `${WEB_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`)

export function createWebAuth(deps: { config: Config; store: Store; now: () => number }): WebAuth & {
  session(req: FastifyRequest, opts?: { download?: boolean }): Promise<WebSessionRow>
} {
  const { config, store, now } = deps
  const origin = config.billing.publicUrl ? new URL(config.billing.publicUrl).origin : null
  async function session(req: FastifyRequest, opts: { download?: boolean } = {}): Promise<WebSessionRow> {
    const token = cookieOf(req)
    if (!token) throw unauth()
    // CSRF: eigener Kopf (nur der Export-Download kommt als Navigation ohne ihn – er ändert nichts) und Origin
    if (!opts.download && req.headers['x-alraune-web'] !== '1') throw forbidden('Request without the account pages marker')
    const o = req.headers.origin
    if (o !== undefined && o !== origin) throw forbidden('Request from a foreign site')
    const s = await store.web.getSession(sha256(token), now())
    if (!s) throw unauth('Sign-in expired – please sign in again')
    if (now() - Number(s.last_seen_at) > 60_000) await store.web.touchSession(s.token_hash, now())
    return s
  }
  return {
    session,
    accepts(req) {
      if (!cookieOf(req)) return false
      const url = req.routeOptions.url ?? ''
      return COOKIE_ROUTES.some((r) => r.test(url))
    },
    async resolve(req) {
      const s = await session(req)
      // vorgemerkt: Abo, Organisationen, Einladungen gesperrt wie in der App – nur die Konto-Seiten selbst bleiben
      const due = pendingUntil(s.delete_after)
      if (due !== null) throw deletionPendingError(due, config.billing.publicUrl)
      return { accountId: s.account_id, deviceId: null, tokenHash: `web:${s.token_hash}` }
    },
  }
}

const accountView = (s: { account_id: string; email: string }) => ({ id: s.account_id, email: s.email })

export interface AccountRoutes {
  /** Konten mit abgelaufener Karenzzeit endgültig löschen (Aufräum-Lauf); Ergebnis: Zahl der gelöschten Konten */
  sweep(): Promise<number>
}

export async function registerAccountRoutes(app: FastifyInstance, deps: AccountRouteDeps, web: ReturnType<typeof createWebAuth>): Promise<AccountRoutes> {
  const { config, store, mailer, hub, blobs, now, rate, ip } = deps
  const graceMs = config.accountDeleteGraceDays * 24 * 60 * 60_000
  const publicUrl = config.billing.publicUrl
  const rp: RpInfo | null = publicUrl ? rpFromPublicUrl(publicUrl) : null
  const needPublicUrl = (): string => {
    if (!publicUrl) throw new HttpError(503, 'invalid', 'The account pages require PUBLIC_URL (public URL of the server)')
    return publicUrl
  }
  const needRp = (): RpInfo => {
    needPublicUrl()
    return rp!
  }

  async function startSession(reply: FastifyReply, accountId: string, method: WebAuthMethod): Promise<void> {
    const token = token32()
    const t = now()
    await store.web.createSession({ token_hash: sha256(token), account_id: accountId, method, created_at: t, last_seen_at: t, expires_at: t + WEB_SESSION_MS })
    setCookie(reply, token)
  }
  const webPre = async (req: FastifyRequest): Promise<void> => {
    const s = await web.session(req)
    ;(req as FastifyRequest & { web?: WebSessionRow }).web = s
  }
  const sess = (req: FastifyRequest): WebSessionRow => {
    const s = (req as FastifyRequest & { web?: WebSessionRow }).web
    if (!s) throw unauth()
    return s
  }

  // ---------- Seiten ----------
  const files = new Map<string, Buffer>()
  async function webFile(name: string): Promise<Buffer | null> {
    const hit = files.get(name)
    if (hit) return hit
    try {
      const data = await readFile(join(deps.webDir, name))
      files.set(name, data)
      return data
    } catch {
      return null
    }
  }
  const strict = (reply: FastifyReply): FastifyReply =>
    reply
      .header('Content-Security-Policy', ACCOUNT_CSP)
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Content-Type-Options', 'nosniff')
      .header('X-Frame-Options', 'DENY')
      .header('Cross-Origin-Opener-Policy', 'same-origin')
      .header('X-Robots-Tag', 'noindex')
  const serve = (name: string, type: string, cache: string) => async (_req: unknown, reply: FastifyReply) => {
    strict(reply)
    const data = await webFile(name)
    if (!data) return reply.status(404).type('text/plain; charset=utf-8').send('Account pages are missing')
    return reply.type(type).header('Cache-Control', cache).send(data)
  }
  app.get('/konto/assets/account.js', serve('account.js', 'text/javascript; charset=utf-8', 'no-cache'))
  // shared texts (English/German) of the web pages, imported by account.js
  app.get('/konto/assets/i18n.js', serve('i18n.js', 'text/javascript; charset=utf-8', 'no-cache'))
  app.get('/konto/assets/account.css', serve('account.css', 'text/css; charset=utf-8', 'no-cache'))
  app.get('/konto/assets/link.css', serve('link.css', 'text/css; charset=utf-8', 'no-cache'))
  // Look von alraune.work (auch für Bezahl- und Anmeldeseiten); feste Liste, kein Pfad aus der Anfrage
  for (const [name, type] of Object.entries(BRAND_ASSETS)) {
    app.get(`${BRAND_ASSET_PREFIX}${name}`, serve(`brand/${name}`, type, name.endsWith('.css') ? 'no-cache' : 'public, max-age=86400'))
  }
  const page = serve('account.html', 'text/html; charset=utf-8', 'no-store')
  app.get('/konto', page)
  app.get('/konto/', page)
  app.get('/konto/anmelden', page)

  // ---------- Anmelden per E-Mail-Link ----------
  app.post('/v1/web/auth/email', async (req) => {
    const base = needPublicUrl()
    const b = bodyOf(req)
    const email = str(b, 'email', 254).trim().toLowerCase()
    if (!EMAIL.test(email)) throw invalid('Invalid email address')
    rate(`web-email-ip:${ip(req)}`, 10, 15 * 60_000)
    rate(`web-email-addr:${email}`, 5, 15 * 60_000)
    const expiresAt = now() + MAGIC_TTL_MS
    // nicht zugelassene Adressen: gleiche Antwort, kein Versand (keine Aufzählung)
    if (!isEmailAllowed(config.allowedEmails, email)) return { sent: true, expiresAt: isoReq(expiresAt) }
    const token = token32()
    await store.web.createToken({ token_hash: sha256(token), kind: 'magic', email, account_id: null, created_at: now(), expires_at: expiresAt })
    // Adresse immer aus PUBLIC_URL, nie aus dem Host-Kopf (sonst landete der Link auf einer fremden Seite);
    // das Geheimnis steht hinter „#“ und geht so weder in Server-Logs noch in den Referrer
    try {
      await mailer.sendMagicLink(email, `${base}/konto/anmelden#t=${token}`)
    } catch (e) {
      await store.web.takeToken(sha256(token), now())
      req.log.error({ err: { message: (e as Error).message } }, 'Could not send the sign-in link')
      throw new HttpError(503, 'invalid', 'Could not send the sign-in link')
    }
    return { sent: true, expiresAt: isoReq(expiresAt) }
  })

  app.post('/v1/web/auth/verify', async (req, reply) => {
    needPublicUrl()
    rate(`web-verify-ip:${ip(req)}`, 30, 15 * 60_000)
    const token = str(bodyOf(req), 'token', 64)
    const row = await store.web.takeToken(sha256(token), now())
    if (!row) throw unauth('Link expired or already used – please request a new one')
    let accountId: string
    if (row.kind === 'magic' && row.email) {
      if (!isEmailAllowed(config.allowedEmails, row.email)) throw unauth('Link expired or already used – please request a new one')
      accountId = (await store.ensureAccount(row.email, randomUUID(), now())).id
    } else if (row.kind === 'handoff' && row.account_id) {
      const a = await store.getAccount(row.account_id)
      if (!a) throw unauth('Account not found')
      accountId = a.id
    } else throw unauth()
    await startSession(reply, accountId, row.kind)
    const a = (await store.getAccount(accountId))!
    return { account: { id: a.id, email: a.email } }
  })

  // Übergabe aus der App: angemeldete App holt einen Einmal-Link (2 Minuten) und öffnet ihn im Browser
  app.post('/v1/web/auth/handoff', { preHandler: deps.requireAuth }, async (req) => {
    const base = needPublicUrl()
    const c = req.ctx
    if (!c || c.tokenHash.startsWith('web:')) throw unauth()
    rate(`web-handoff:${c.accountId}`, 30, 60 * 60_000)
    const b = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {}
    const section = typeof b.section === 'string' && /^[a-z]{1,20}$/.test(b.section) ? b.section : null
    const token = token32()
    const t = now()
    await store.web.createToken({ token_hash: sha256(token), kind: 'handoff', email: null, account_id: c.accountId, created_at: t, expires_at: t + HANDOFF_TTL_MS })
    return { url: `${base}/konto/anmelden#t=${token}${section ? `&s=${section}` : ''}`, expiresAt: isoReq(t + HANDOFF_TTL_MS) }
  })

  app.post('/v1/web/auth/logout', async (req, reply) => {
    try {
      const s = await web.session(req)
      await store.web.deleteSession(s.token_hash)
    } catch {
      // ohne gültige Sitzung: nur das Cookie entfernen
    }
    clearCookie(reply)
    return reply.status(204).send()
  })

  app.get('/v1/web/session', { preHandler: webPre }, async (req) => {
    const s = sess(req)
    return {
      account: accountView(s),
      method: s.method,
      createdAt: isoReq(s.created_at),
      expiresAt: isoReq(s.expires_at),
      freshUntil: isoReq(Number(s.created_at) + FRESH_AUTH_MS),
      deletion: pendingUntil(s.delete_after) !== null ? { deleteAt: isoReq(pendingUntil(s.delete_after)!) } : null,
      hosted: config.hosted,
      passkeys: rp !== null,
      server: config.name,
    }
  })

  // ---------- Passkeys ----------
  async function newChallenge(kind: 'register' | 'login', accountId: string | null): Promise<{ id: string; challenge: string }> {
    if ((await store.web.countChallenges(now())) >= MAX_OPEN_CHALLENGES) throw new HttpError(429, 'limit', 'Too many requests – please wait a moment')
    const c = { id: randomBytes(16).toString('base64url'), challenge: b64u(randomBytes(32)) }
    const t = now()
    await store.web.createChallenge({ id: c.id, challenge: c.challenge, kind, account_id: accountId, created_at: t, expires_at: t + CHALLENGE_TTL_MS })
    return c
  }
  const credentialOf = (b: Record<string, unknown>): { id: string; response: Record<string, unknown> } => {
    const cred = b.credential
    if (!cred || typeof cred !== 'object' || Array.isArray(cred)) throw invalid('"credential" is missing')
    const c = cred as Record<string, unknown>
    if (typeof c.id !== 'string' || !CRED_ID.test(c.id)) throw invalid('Invalid passkey ID')
    if (!c.response || typeof c.response !== 'object') throw invalid('"credential.response" is missing')
    return { id: c.id, response: c.response as Record<string, unknown> }
  }

  app.post('/v1/web/passkey/login/options', async (req) => {
    const r = needRp()
    rate(`web-pk-ip:${ip(req)}`, 30, 10 * 60_000)
    const c = await newChallenge('login', null)
    return { challengeId: c.id, publicKey: { challenge: c.challenge, rpId: r.id, timeout: CHALLENGE_TTL_MS, userVerification: 'preferred', allowCredentials: [] } }
  })

  app.post('/v1/web/passkey/login/verify', async (req, reply) => {
    const r = needRp()
    rate(`web-pk-ip:${ip(req)}`, 30, 10 * 60_000)
    const b = bodyOf(req)
    const challengeId = str(b, 'challengeId', 64)
    const cred = credentialOf(b)
    const ch = await store.web.takeChallenge(challengeId, 'login', now())
    if (!ch) throw unauth('Sign-in expired – please try again')
    const pk = await store.web.getPasskey(cred.id)
    if (!pk) throw unauth('This passkey is not known here')
    // userHandle = Konto-ID (bei der Registrierung gesetzt); passt sie nicht, gehört der Passkey zu jemand anderem
    if (cred.response.userHandle !== undefined && cred.response.userHandle !== null && cred.response.userHandle !== b64u(Buffer.from(pk.account_id, 'utf8')))
      throw unauth('Passkey does not match the account')
    let signCount: number
    try {
      signCount = verifyAssertion(cred.response as { clientDataJSON: unknown; authenticatorData: unknown; signature: unknown }, { challenge: ch.challenge, rp: r, publicKey: pk.public_key, alg: Number(pk.alg) }).signCount
    } catch (e) {
      if (e instanceof WebAuthnError) throw unauth(`Passkey rejected: ${e.message}`)
      throw e
    }
    // Signaturzähler darf nicht zurückgehen (Hinweis auf einen kopierten Schlüssel); 0 bleibt 0 bei Geräten ohne Zähler
    if (!(await store.web.usePasskey(pk.id, signCount, now()))) throw unauth('Passkey rejected: signature counter does not match')
    await startSession(reply, pk.account_id, 'passkey')
    const a = (await store.getAccount(pk.account_id))!
    return { account: { id: a.id, email: a.email } }
  })

  app.get('/v1/web/passkeys', { preHandler: webPre }, async (req) =>
    (await store.web.listPasskeys(sess(req).account_id)).map((p) => ({ id: p.id, name: p.name, createdAt: isoReq(p.created_at), lastUsedAt: iso(p.last_used_at) })),
  )

  app.post('/v1/web/passkeys/options', { preHandler: webPre }, async (req) => {
    const r = needRp()
    const s = sess(req)
    rate(`web-pk-reg:${s.account_id}`, 20, 60 * 60_000)
    const existing = await store.web.listPasskeys(s.account_id)
    if (existing.length >= MAX_PASSKEYS) throw new HttpError(409, 'conflict', `At most ${MAX_PASSKEYS} passkeys per account`)
    const c = await newChallenge('register', s.account_id)
    return {
      challengeId: c.id,
      publicKey: {
        challenge: c.challenge,
        rp: { id: r.id, name: config.name },
        user: { id: b64u(Buffer.from(s.account_id, 'utf8')), name: s.email, displayName: s.email },
        pubKeyCredParams: ALGS.map((alg) => ({ type: 'public-key', alg })),
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'preferred' },
        excludeCredentials: existing.map((p) => ({ type: 'public-key', id: p.id })),
        attestation: 'none',
        timeout: CHALLENGE_TTL_MS,
      },
    }
  })

  app.post('/v1/web/passkeys', { preHandler: webPre }, async (req, reply) => {
    const r = needRp()
    const s = sess(req)
    const b = bodyOf(req)
    const challengeId = str(b, 'challengeId', 64)
    const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim().slice(0, 60).replace(/[\u0000-\u001f\u007f]/g, '') : 'Passkey'
    const cred = credentialOf(b)
    const ch = await store.web.takeChallenge(challengeId, 'register', now())
    // die Herausforderung gehört zu genau dieser Browser-Sitzung (nicht zu einem anderen Konto)
    if (!ch || ch.account_id !== s.account_id) throw unauth('Registration expired – please try again')
    let v: ReturnType<typeof verifyRegistration>
    try {
      v = verifyRegistration(cred.response as { clientDataJSON: unknown; attestationObject: unknown }, { challenge: ch.challenge, rp: r })
    } catch (e) {
      if (e instanceof WebAuthnError) throw invalid(`Passkey rejected: ${e.message}`)
      throw e
    }
    if (v.id !== cred.id) throw invalid('Passkey ID does not match the response')
    const transports = Array.isArray(cred.response.transports)
      ? (cred.response.transports as unknown[]).filter((x) => typeof x === 'string' && /^[a-z-]{1,20}$/.test(x)).slice(0, 8).join(',')
      : null
    const t = now()
    const r2 = await store.web.insertPasskey({ id: v.id, account_id: s.account_id, public_key: v.publicKey, alg: v.alg, sign_count: v.signCount, name, transports, created_at: t, last_used_at: null })
    if (r2 === 'conflict') throw new HttpError(409, 'conflict', 'This passkey is already registered')
    return reply.status(201).send({ id: v.id, name, createdAt: isoReq(t), lastUsedAt: null })
  })

  app.delete<{ Params: { id: string } }>('/v1/web/passkeys/:id', { preHandler: webPre }, async (req, reply) => {
    if (!CRED_ID.test(req.params.id)) throw invalid('Invalid passkey ID')
    if (!(await store.web.deletePasskey(req.params.id, sess(req).account_id))) throw notFound('Passkey not found')
    return reply.status(204).send()
  })

  // ---------- Konto löschen ----------
  /** Mails nur als Hinweis: ein Fehler beim Versand hält Löschen oder Zurücknehmen nicht auf (nur ins Log) */
  async function mail(what: string, send: () => Promise<void>): Promise<void> {
    try {
      await send()
    } catch (e) {
      app.log.error({ err: { message: (e as Error).message } }, `Could not send mail "${what}"`)
    }
  }

  /** endgültig löschen – sofort (0 Tage) oder aus dem Aufräum-Lauf; null = nichts gelöscht (kein Konto, nicht fällig) */
  async function finalize(accountId: string, opts: { dueBy?: number } = {}): Promise<{ blobParts: number } | { blockers: DeletionBlocker[] } | null> {
    const r = await store.web.deleteAccount(accountId, opts)
    if (!r || 'blockers' in r) return r
    // Live-Verbindungen der App schließen, dann die Dateien im Blob-Speicher (nach dem Commit; Fehler nur ins Log –
    // die Verwaltung ist schon weg, übrig gebliebene Teile sind unerreichbares Chiffrat)
    hub.closeSessions(r.sessionHashes, 'Account deleted')
    for (const p of r.blobParts) {
      try {
        await blobs.delete(partKey(p.blob_id, Number(p.idx)))
      } catch (e) {
        app.log.error({ err: { message: (e as Error).message } }, 'Blob part not removed while deleting the account')
      }
    }
    app.log.info('Account deleted')
    await mail('Account deleted', () => mailer.sendAccountDeleted(r.email))
    return { blobParts: r.blobParts.length }
  }

  app.get('/v1/web/account/deletion', { preHandler: webPre }, async (req) => {
    const s = sess(req)
    const due = pendingUntil(s.delete_after)
    return {
      email: s.email,
      freshUntil: isoReq(Number(s.created_at) + FRESH_AUTH_MS),
      graceDays: config.accountDeleteGraceDays,
      deleteAt: due !== null ? isoReq(due) : null,
      ...(await store.web.deletionPlan(s.account_id)),
    }
  })

  app.delete('/v1/web/account', { preHandler: webPre }, async (req, reply) => {
    const s = sess(req)
    const confirm = str(bodyOf(req), 'confirm', 254).trim().toLowerCase()
    if (confirm !== s.email.toLowerCase()) throw invalid('To confirm, please enter the account\'s email address')
    if (now() - Number(s.created_at) > FRESH_AUTH_MS) throw forbidden('For security, please sign in again – the sign-in must be less than 30 minutes old')
    rate(`web-delete:${s.account_id}`, 5, 60 * 60_000)
    const blocked = (blockers: DeletionBlocker[]) =>
      reply.status(409).send({ error: 'Before deleting, something still needs to be handed over or canceled', code: 'conflict', blockers })
    if (graceMs === 0) {
      const r = await finalize(s.account_id)
      if (!r) throw unauth()
      if ('blockers' in r) return blocked(r.blockers)
      clearCookie(reply)
      return { deleted: true, blobParts: r.blobParts }
    }
    const t = now()
    const r = await store.web.scheduleDeletion(s.account_id, t, t + graceMs)
    if (!r) throw unauth()
    if (r === 'already') throw new HttpError(409, 'conflict', 'The account is already scheduled for deletion')
    if ('blockers' in r) return blocked(r.blockers)
    // App sperren: offene Live-Verbindungen schließen (neue Anfragen bekommen 403 deletion_pending)
    hub.closeAccount(s.account_id, LIVE_CLOSE_DELETION_PENDING, 'Account scheduled for deletion')
    req.log.info('Account scheduled for deletion')
    await mail('Deletion scheduled', () => mailer.sendDeletionScheduled(r.email, formatDeleteAt(r.deleteAfter), publicUrl ? `${publicUrl}/konto` : null))
    return { scheduled: true, deleteAt: isoReq(r.deleteAfter) }
  })

  // Zurücknehmen: nur mit Browser-Sitzung – während der Karenzzeit entsteht die nur über E-Mail-Link oder Passkey
  // (die Übergabe aus der App ist gesperrt)
  app.post('/v1/web/account/restore', { preHandler: webPre }, async (req) => {
    const s = sess(req)
    rate(`web-restore:${s.account_id}`, 10, 60 * 60_000)
    const r = await store.web.cancelDeletion(s.account_id)
    if (!r) throw new HttpError(409, 'conflict', 'The account is not scheduled for deletion')
    req.log.info('Deletion canceled')
    await mail('Deletion canceled', () => mailer.sendDeletionCanceled(r.email))
    return { restored: true }
  })

  // ---------- Daten exportieren ----------
  app.get('/v1/web/account/export', async (req, reply) => {
    const s = await web.session(req, { download: true })
    rate(`web-export:${s.account_id}`, 5, 60 * 60_000)
    const meta = await store.web.exportMeta(s.account_id)
    const spaces = (meta.spaces as { id: string }[]) ?? []
    const at = new Date(now())
    async function* entries(): AsyncGenerator<ZipEntry> {
      yield { name: 'README.txt', data: readme(config.name, at) }
      yield { name: 'konto.json', data: JSON.stringify({ exportedAt: at.toISOString(), server: config.name, ...meta }, null, 2) }
      for (const sp of spaces) {
        const objects = await store.listObjects(sp.id)
        const withKeys = []
        for (const o of objects) withKeys.push({ ...o, keys: await store.getObjectKeys(o.id) })
        yield { name: `bereiche/${sp.id}/objekte.json`, data: JSON.stringify(withKeys, null, 2) }
        for (const o of objects) {
          yield {
            name: `bereiche/${sp.id}/log/${o.id}.jsonl`,
            data: async function* () {
              let after = 0
              for (;;) {
                const rows = await store.readLog(o.id, after, LOG_PAGE)
                if (!rows.length) return
                yield Buffer.from(
                  rows
                    .map((l) => JSON.stringify({ seq: Number(l.seq), id: l.entry_id, body: l.body, device: l.device_id, size: Number(l.size), at: isoReq(l.at), keyVersion: Number(l.key_version) }))
                    .join('\n') + '\n',
                )
                after = Number(rows[rows.length - 1].seq)
                if (rows.length < LOG_PAGE) return
              }
            }(),
          }
        }
        for (const bl of await store.web.spaceBlobs(sp.id)) {
          yield {
            name: `bereiche/${sp.id}/dateien/${bl.id}.bin`,
            data: async function* () {
              for (let i = 0; i < Number(bl.parts); i++) {
                const part = await blobs.get(partKey(bl.id, i))
                if (!part) throw new Error(`Blob part missing: ${bl.id}/${i}`)
                yield part
              }
            }(),
          }
        }
      }
    }
    const stream = zipStream(entries(), at)
    stream.on('error', (e) => req.log.error({ err: { message: e.message } }, 'Export aborted'))
    strict(reply)
    return reply
      .type('application/zip')
      .header('Cache-Control', 'no-store')
      .header('Content-Disposition', `attachment; filename="alraune-export-${at.toISOString().slice(0, 10)}.zip"`)
      .send(stream)
  })

  return {
    async sweep() {
      let deleted = 0
      for (const a of await store.web.dueDeletions(now())) {
        const r = await finalize(a.id, { dueBy: now() })
        if (r && 'blockers' in r) {
          // selten (z. B. jemand hat dem Konto während der Karenzzeit einen Bereich übergeben): bleibt gesperrt und
          // vorgemerkt, der nächste Lauf versucht es wieder – Betrieb sieht die Warnung
          app.log.warn({ blockers: r.blockers.map((b) => b.kind) }, 'Account deletion blocked after the grace period – account stays scheduled')
        } else if (r) deleted++
      }
      return deleted
    },
  }
}

function readme(server: string, at: Date): string {
  return `Export of the server data of your account at ${server} (${at.toISOString()})

What's inside
- konto.json: account, devices, sessions (without tokens), passkeys (without keys), spaces with role,
  organizations, links, subscription.
- bereiche/<space>/objekte.json: objects (projects, chats …) with encrypted name and keys.
- bereiche/<space>/log/<object>.jsonl: all entries of the object, one line per entry.
- bereiche/<space>/dateien/<blob>.bin: large files (attachments) in one piece.

Important: contents are ciphertext
Alraune encrypts end to end. The server does not know your keys – everything in "body", "meta",
"sealed_key", "wrapped_key" and in the .bin files is encrypted and unreadable without your keys.
The app creates a plain-text export: Settings → Storage & keys → Export.
This export serves as a copy of what the server stores about you (GDPR Art. 15 and 20).
`
}
