// Anmeldung über den Firmen-Identitätsanbieter: OpenID Connect, Authorization Code mit PKCE (S256).
// Ohne Bibliothek: Discovery, Token-Tausch über fetch, id_token-Prüfung (JWKS) mit node:crypto.
//
// Ablauf für die Desktop-App (kein lokaler Port):
//   1. App: POST /v1/auth/oidc/begin → { url, poll, userCode }. App öffnet url im System-Browser, zeigt userCode.
//   2. Browser: GET /v1/auth/oidc/start?flow=… → Cookie (Bindung an diesen Browser) + Weiterleitung zum Anbieter.
//   3. Anbieter → GET /v1/auth/oidc/callback?code&state → Code tauschen, id_token prüfen, Konto per E-Mail,
//      Eingabeseite: die Person tippt den userCode aus IHRER App ein. Die Seite zeigt ihn nicht – wer einen fremd
//      gestarteten Link untergeschoben bekommt, kennt den Code nicht, und ein Klick allein gibt nichts frei.
//   4. Browser: POST /v1/auth/oidc/confirm { code } → bei passendem Code freigegeben; nach 5 Fehlversuchen beendet.
// Vorgänge liegen in der Datenbank (Tabelle oidc_flows, Ablauf 10 Minuten): ein Neustart mitten im Ablauf verliert nichts.
//   5. App: POST /v1/auth/oidc/poll { poll } → Sitzung (wie nach dem E-Mail-Code), danach ist der Vorgang verbraucht.
import { constants, createHash, createPublicKey, randomBytes, timingSafeEqual, verify as cryptoVerify, type JsonWebKey, type KeyObject } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { AuthSession, OidcBegin, OidcPollResult } from '@alraune/protocol'
import { isEmailAllowed, type OidcConfig } from './config'
import { EMAIL, bodyOf, invalid, isoReq, limited, sha256, str, unauth } from './http'
import type { OidcFlowPatch, OidcFlowRow, Store } from './store/types'

export const OIDC_FLOW_TTL_MS = 10 * 60_000
const CLOCK_SKEW_S = 60
const DISCOVERY_TTL_MS = 60 * 60_000
const JWKS_MIN_REFRESH_MS = 60_000
const FETCH_TIMEOUT_MS = 10_000
const COOKIE = 'alraune_oidc'
const B64URL = /^[A-Za-z0-9_-]+$/
const FLOW_ID = /^[A-Za-z0-9_-]{22}$/
const SECRET43 = /^[A-Za-z0-9_-]{43}$/

const rand = (bytes: number): string => randomBytes(bytes).toString('base64url')
const s256 = (v: string): string => createHash('sha256').update(v).digest('base64url')
const safeEq = (a: string, b: string): boolean => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

// ---------- Anbieter: Discovery, JWKS, Token-Tausch, id_token ----------

interface Discovery {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  jwks_uri: string
  token_endpoint_auth_methods_supported?: string[]
}

export interface IdTokenClaims {
  iss: string
  sub: string
  aud: string | string[]
  exp: number
  iat?: number
  nbf?: number
  nonce?: string
  azp?: string
  email?: string
  email_verified?: boolean | string
}

type Alg = 'RS256' | 'RS384' | 'RS512' | 'PS256' | 'PS384' | 'PS512' | 'ES256' | 'ES384' | 'ES512'
const ALGS: Record<Alg, { hash: string; kty: 'RSA' | 'EC'; pss?: number; crv?: string }> = {
  RS256: { hash: 'sha256', kty: 'RSA' },
  RS384: { hash: 'sha384', kty: 'RSA' },
  RS512: { hash: 'sha512', kty: 'RSA' },
  PS256: { hash: 'sha256', kty: 'RSA', pss: 32 },
  PS384: { hash: 'sha384', kty: 'RSA', pss: 48 },
  PS512: { hash: 'sha512', kty: 'RSA', pss: 64 },
  ES256: { hash: 'sha256', kty: 'EC', crv: 'P-256' },
  ES384: { hash: 'sha384', kty: 'EC', crv: 'P-384' },
  ES512: { hash: 'sha512', kty: 'EC', crv: 'P-521' },
}

type Jwk = JsonWebKey & { kid?: string; use?: string; alg?: string; kty?: string; crv?: string }

export class OidcProvider {
  private discovery: { doc: Discovery; at: number } | null = null
  private jwks: { keys: Jwk[]; at: number } | null = null

  constructor(
    readonly cfg: OidcConfig,
    private readonly clock: () => number,
  ) {}

  /** Adressen des Anbieters: https, beim lokalen Test-Anbieter auch http://localhost */
  private checkUrl(raw: unknown, what: string): string {
    if (typeof raw !== 'string') throw new Error(`Discovery: ${what} fehlt`)
    let u: URL
    try {
      u = new URL(raw)
    } catch {
      throw new Error(`Discovery: ${what} ist keine Adresse`)
    }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
    const issuerLocal = new URL(this.cfg.issuer).protocol === 'http:'
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local && issuerLocal)) throw new Error(`Discovery: ${what} muss https verwenden`)
    return u.toString()
  }

  private async getJson(url: string, init?: RequestInit): Promise<unknown> {
    const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    const text = await res.text()
    if (text.length > 1_000_000) throw new Error('Antwort des Anbieters ist zu groß')
    let data: unknown = null
    try {
      data = JSON.parse(text)
    } catch {
      /* unten */
    }
    if (!res.ok) {
      const err = data && typeof data === 'object' ? (data as { error?: unknown }).error : null
      throw new Error(`Anbieter antwortet mit HTTP ${res.status}${typeof err === 'string' ? ` (${err.slice(0, 64)})` : ''}`)
    }
    if (!data || typeof data !== 'object') throw new Error('Anbieter liefert kein JSON')
    return data
  }

  async metadata(): Promise<Discovery> {
    if (this.discovery && this.clock() - this.discovery.at < DISCOVERY_TTL_MS) return this.discovery.doc
    const url = `${this.cfg.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`
    const d = (await this.getJson(url)) as Record<string, unknown>
    // OpenID Connect Discovery 1.0, Abschnitt 4.3: issuer muss exakt übereinstimmen
    if (d.issuer !== this.cfg.issuer) throw new Error('Discovery: issuer stimmt nicht mit OIDC_ISSUER überein')
    const doc: Discovery = {
      issuer: this.cfg.issuer,
      authorization_endpoint: this.checkUrl(d.authorization_endpoint, 'authorization_endpoint'),
      token_endpoint: this.checkUrl(d.token_endpoint, 'token_endpoint'),
      jwks_uri: this.checkUrl(d.jwks_uri, 'jwks_uri'),
      token_endpoint_auth_methods_supported: Array.isArray(d.token_endpoint_auth_methods_supported)
        ? d.token_endpoint_auth_methods_supported.filter((m): m is string => typeof m === 'string')
        : undefined,
    }
    this.discovery = { doc, at: this.clock() }
    return doc
  }

  private async loadJwks(force: boolean): Promise<Jwk[]> {
    const t = this.clock()
    if (this.jwks && (!force || t - this.jwks.at < JWKS_MIN_REFRESH_MS) && t - this.jwks.at < DISCOVERY_TTL_MS) return this.jwks.keys
    const { jwks_uri } = await this.metadata()
    const d = (await this.getJson(jwks_uri)) as { keys?: unknown }
    if (!Array.isArray(d.keys)) throw new Error('JWKS ohne keys')
    this.jwks = { keys: d.keys.filter((k): k is Jwk => !!k && typeof k === 'object'), at: t }
    return this.jwks.keys
  }

  private pick(keys: Jwk[], kid: string | undefined, alg: Alg): Jwk | null {
    const spec = ALGS[alg]
    const fits = keys.filter(
      (k) => k.kty === spec.kty && (!k.use || k.use === 'sig') && (!k.alg || k.alg === alg) && (!spec.crv || k.crv === spec.crv) && (kid === undefined || k.kid === kid),
    )
    // ohne kid nur eindeutig
    if (kid === undefined) return fits.length === 1 ? fits[0] : null
    return fits[0] ?? null
  }

  /** prüft Signatur (JWKS), iss, aud/azp, exp/nbf/iat und nonce; wirft bei jeder Abweichung */
  async verifyIdToken(token: string, nonce: string): Promise<IdTokenClaims> {
    const parts = token.split('.')
    if (parts.length !== 3 || !parts.every((p) => B64URL.test(p))) throw new Error('id_token ist kein JWS')
    let header: { alg?: unknown; kid?: unknown; crit?: unknown }
    let claims: IdTokenClaims
    try {
      header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
      claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    } catch {
      throw new Error('id_token ist nicht lesbar')
    }
    // nur asymmetrische Verfahren aus der Liste: kein „none“, kein HS256 mit dem öffentlichen Schlüssel als Geheimnis
    if (typeof header.alg !== 'string' || !(header.alg in ALGS)) throw new Error('id_token: Signaturverfahren nicht erlaubt')
    if (header.crit !== undefined) throw new Error('id_token: kritische Erweiterungen werden nicht unterstützt')
    const alg = header.alg as Alg
    const kid = typeof header.kid === 'string' ? header.kid : undefined
    let jwk = this.pick(await this.loadJwks(false), kid, alg)
    // Schlüsselwechsel beim Anbieter: einmal neu laden (höchstens einmal je Minute)
    if (!jwk) jwk = this.pick(await this.loadJwks(true), kid, alg)
    if (!jwk) throw new Error('id_token: passender Schlüssel fehlt im JWKS')
    let key: KeyObject
    try {
      const { kid: _k, use: _u, alg: _a, key_ops: _o, ...material } = jwk as Jwk & { key_ops?: unknown }
      key = createPublicKey({ key: material as JsonWebKey, format: 'jwk' })
    } catch {
      throw new Error('id_token: Schlüssel im JWKS ist unbrauchbar')
    }
    const spec = ALGS[alg]
    const data = Buffer.from(`${parts[0]}.${parts[1]}`)
    const sig = Buffer.from(parts[2], 'base64url')
    const ok =
      spec.kty === 'EC'
        ? cryptoVerify(spec.hash, data, { key, dsaEncoding: 'ieee-p1363' }, sig)
        : spec.pss
          ? cryptoVerify(spec.hash, data, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: spec.pss }, sig)
          : cryptoVerify(spec.hash, data, key, sig)
    if (!ok) throw new Error('id_token: Signatur ungültig')

    const now = Math.floor(this.clock() / 1000)
    if (claims.iss !== this.cfg.issuer) throw new Error('id_token: falscher Aussteller')
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
    if (!aud.includes(this.cfg.clientId)) throw new Error('id_token: nicht für diesen Client ausgestellt')
    if ((aud.length > 1 || claims.azp !== undefined) && claims.azp !== this.cfg.clientId) throw new Error('id_token: azp passt nicht')
    if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_S <= now) throw new Error('id_token ist abgelaufen')
    if (typeof claims.nbf === 'number' && claims.nbf - CLOCK_SKEW_S > now) throw new Error('id_token ist noch nicht gültig')
    if (typeof claims.iat === 'number' && claims.iat - CLOCK_SKEW_S > now) throw new Error('id_token stammt aus der Zukunft')
    if (typeof claims.nonce !== 'string' || !safeEq(claims.nonce, nonce)) throw new Error('id_token: nonce passt nicht')
    if (typeof claims.sub !== 'string' || !claims.sub) throw new Error('id_token ohne sub')
    return claims
  }

  authorizeUrl(p: { state: string; nonce: string; challenge: string }, meta: Discovery): string {
    const u = new URL(meta.authorization_endpoint)
    u.searchParams.set('response_type', 'code')
    u.searchParams.set('client_id', this.cfg.clientId)
    u.searchParams.set('redirect_uri', this.cfg.redirectUri)
    u.searchParams.set('scope', this.cfg.scopes)
    u.searchParams.set('state', p.state)
    u.searchParams.set('nonce', p.nonce)
    u.searchParams.set('code_challenge', p.challenge)
    u.searchParams.set('code_challenge_method', 'S256')
    return u.toString()
  }

  /** Code gegen Tokens tauschen (direkt, TLS) und das id_token prüfen */
  async exchange(code: string, verifier: string, nonce: string): Promise<IdTokenClaims> {
    const meta = await this.metadata()
    const form = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: this.cfg.redirectUri, code_verifier: verifier, client_id: this.cfg.clientId })
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }
    if (this.cfg.clientSecret) {
      const methods = meta.token_endpoint_auth_methods_supported
      if (methods && !methods.includes('client_secret_basic') && methods.includes('client_secret_post')) form.set('client_secret', this.cfg.clientSecret)
      else headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(this.cfg.clientId)}:${encodeURIComponent(this.cfg.clientSecret)}`).toString('base64')}`
    }
    const d = (await this.getJson(meta.token_endpoint, { method: 'POST', headers, body: form.toString() })) as { id_token?: unknown }
    if (typeof d.id_token !== 'string' || d.id_token.length > 16_384) throw new Error('Anbieter liefert kein id_token')
    return this.verifyIdToken(d.id_token, nonce)
  }
}

// ---------- Vorgänge (in der Datenbank, siehe Store.createOidcFlow) ----------

/** so viele offene Vorgänge höchstens; darüber lehnt /begin ab, statt laufende fremde Vorgänge zu verdrängen */
const MAX_FLOWS = 5000
/** so oft darf der Code auf der Server-Seite falsch eingetippt werden, dann ist der Vorgang beendet */
export const OIDC_MAX_CODE_ATTEMPTS = 5
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** Eingabe der Person normalisieren: Großbuchstaben, ohne Leerzeichen und Bindestriche */
export function normalizeUserCode(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]+/g, '')
}

export interface OidcRouteDeps {
  cfg: OidcConfig
  allowedEmails: string[]
  publicUrl: string
  store: Store
  now: () => number
  rate: (key: string, max: number, windowMs: number) => void
  ip: (req: FastifyRequest) => string
  /** Konto anlegen bzw. finden und neue Sitzung ausstellen – dieselbe Art wie nach dem E-Mail-Code */
  issueSession: (email: string) => Promise<AuthSession>
  log: (msg: string) => void
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function page(reply: FastifyReply, status: number, title: string, body: string): FastifyReply {
  return reply
    .status(status)
    .type('text/html; charset=utf-8')
    .header('cache-control', 'no-store')
    .header('referrer-policy', 'no-referrer')
    .header('x-frame-options', 'DENY') // Formular nicht in fremde Rahmen (Clickjacking)
    .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
    .header('x-robots-tag', 'noindex')
    .send(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>` +
        `<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5;color:#1d2a20}` +
        `input.code{font:600 1.4rem ui-monospace,monospace;letter-spacing:.15em;padding:.4rem .8rem;border:1px solid #9bb3a0;border-radius:.5rem;width:12rem;text-transform:uppercase}` +
        `.err{color:#a3261b}` +
        `button{font:inherit;padding:.5rem 1.2rem;border-radius:.4rem;border:1px solid #2f6b3c;background:#2f6b3c;color:#fff;cursor:pointer;margin:.8rem .5rem 0 0}` +
        `button.secondary{background:#fff;color:#2f6b3c}</style></head><body><h1>${esc(title)}</h1>${body}</body></html>`,
    )
}

/** Eingabeseite nach dem Anbieter: Code aus der App abtippen (nicht nur „Bestätigen“ klicken) */
function codePage(reply: FastifyReply, status: number, f: { id: string; email: string; confirm: string }, error: string | null): FastifyReply {
  return page(
    reply,
    status,
    'Code aus der App eingeben',
    `<p>Angemeldet beim Identitätsanbieter als <strong>${esc(f.email)}</strong>.</p>` +
      `<p>Tippe den Code ein, den die App gerade anzeigt. Hast du die Anmeldung nicht selbst in der App gestartet, ` +
      `brich ab – auch wenn dich jemand bittet, einen Code einzugeben.</p>` +
      (error ? `<p class="err">${esc(error)}</p>` : '') +
      `<form method="post" action="confirm"><input type="hidden" name="flow" value="${esc(f.id)}"><input type="hidden" name="confirm" value="${esc(f.confirm)}">` +
      `<p><label>Code aus der App<br><input class="code" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="16" placeholder="XXXX-XXXX" autofocus></label></p>` +
      `<button type="submit" name="answer" value="yes">App anmelden</button><button class="secondary" type="submit" name="answer" value="no">Abbrechen</button></form>`,
  )
}

function cookieOf(req: FastifyRequest): string | null {
  const raw = req.headers.cookie
  if (!raw) return null
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === COOKIE) return v.join('=')
  }
  return null
}

export function registerOidcRoutes(app: FastifyInstance, deps: OidcRouteDeps): OidcProvider {
  const provider = new OidcProvider(deps.cfg, deps.now)
  const store = deps.store
  const secure = deps.cfg.redirectUri.startsWith('https:')
  // Pfad aus PUBLIC_URL: hinter einem Proxy mit Präfix (https://host/sync) gilt das Cookie für /sync/v1/auth/oidc
  const cookiePath = `${new URL(deps.publicUrl).pathname.replace(/\/+$/, '')}/v1/auth/oidc`
  const cookieAttrs = `Path=${cookiePath}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
  const clearCookie = `${COOKIE}=; Max-Age=0; ${cookieAttrs}`

  /** Vorgang mit Fehler beenden: die App erfährt ihn beim nächsten Abholen */
  const failFlow = (f: OidcFlowRow, error: string, extra: OidcFlowPatch = {}): Promise<boolean> =>
    store.updateOidcFlow(f.id, { error, confirm_hash: null, nonce: null, verifier: null, ...extra }, { error: null }, deps.now())
  const boundTo = (f: OidcFlowRow, req: FastifyRequest): boolean => {
    const c = cookieOf(req)
    return !!c && !!f.binding_hash && SECRET43.test(c) && safeEq(sha256(c), f.binding_hash)
  }
  const failPage = (reply: FastifyReply, msg: string): FastifyReply =>
    page(reply, 400, 'Anmeldung nicht möglich', `<p>${esc(msg)}</p><p>Bitte in der App erneut „Mit Firmenkonto anmelden“ wählen.</p>`)

  // 1. App startet den Vorgang
  app.post('/v1/auth/oidc/begin', async (req) => {
    deps.rate(`oidc-begin:${deps.ip(req)}`, 20, 15 * 60_000)
    const t = deps.now()
    if ((await store.countOidcFlows(t)) >= MAX_FLOWS) throw limited()
    const id = rand(16)
    const poll = rand(32)
    // 8 Zeichen ohne verwechselbare Zeichen; die Person tippt sie auf der Server-Seite ein
    const raw = Array.from(randomBytes(8), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')
    const userCode = `${raw.slice(0, 4)}-${raw.slice(4)}`
    const expiresAt = t + OIDC_FLOW_TTL_MS
    await store.createOidcFlow({ id, poll_hash: sha256(poll), user_code_hash: sha256(raw), created_at: t, expires_at: expiresAt })
    return { url: `${deps.publicUrl}/v1/auth/oidc/start?flow=${id}`, poll, userCode, expiresAt: isoReq(expiresAt) } satisfies OidcBegin
  })

  // 2. Browser: Bindung setzen, zum Anbieter
  app.get('/v1/auth/oidc/start', async (req, reply) => {
    deps.rate(`oidc-start:${deps.ip(req)}`, 30, 15 * 60_000)
    const q = req.query as Record<string, unknown>
    const flowId = typeof q.flow === 'string' && FLOW_ID.test(q.flow) ? q.flow : undefined
    const f = flowId ? await store.findOidcFlow('id', flowId, deps.now()) : null
    if (!f || f.error) return failPage(reply, 'Dieser Anmeldelink ist abgelaufen oder unbekannt.')
    // nur einmal: ein zweiter Aufruf (z. B. weitergeleiteter Link) bekommt keine neue Bindung
    if (f.binding_hash) return failPage(reply, 'Dieser Anmeldelink wurde schon geöffnet.')
    let meta
    try {
      meta = await provider.metadata()
    } catch (e) {
      deps.log(`OIDC-Discovery fehlgeschlagen: ${(e as Error).message}`)
      return page(reply, 502, 'Anbieter nicht erreichbar', '<p>Der Identitätsanbieter antwortet gerade nicht. Bitte später erneut versuchen.</p>')
    }
    const binding = rand(32)
    const state = rand(32)
    const nonce = rand(32)
    const verifier = rand(32)
    // nur, wenn noch niemand anders gebunden hat (zwei Aufrufe gleichzeitig)
    const ok = await store.updateOidcFlow(f.id, { binding_hash: sha256(binding), state_hash: sha256(state), nonce, verifier }, { binding_hash: null, error: null }, deps.now())
    if (!ok) return failPage(reply, 'Dieser Anmeldelink wurde schon geöffnet.')
    const maxAge = Math.max(1, Math.floor((f.expires_at - deps.now()) / 1000))
    return reply
      .header('set-cookie', `${COOKIE}=${binding}; Max-Age=${maxAge}; ${cookieAttrs}`)
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .redirect(provider.authorizeUrl({ state, nonce, challenge: s256(verifier) }, meta), 302)
  })

  // 3. Rückkehr vom Anbieter
  app.get('/v1/auth/oidc/callback', async (req, reply) => {
    deps.rate(`oidc-callback:${deps.ip(req)}`, 30, 15 * 60_000)
    const q = req.query as Record<string, unknown>
    const state = typeof q.state === 'string' && q.state.length <= 128 ? q.state : ''
    const stateHash = state ? sha256(state) : ''
    const f = stateHash ? await store.findOidcFlow('state_hash', stateHash, deps.now()) : null
    if (!f || !f.nonce || !f.verifier || f.error) return failPage(reply, 'Unbekannter oder abgelaufener Anmeldevorgang.')
    // state ist nur einmal einlösbar, gleich ob es klappt – wer die Spalte leert, darf weiter
    if (!(await store.updateOidcFlow(f.id, { state_hash: null, nonce: null, verifier: null }, { state_hash: stateHash }, deps.now())))
      return failPage(reply, 'Unbekannter oder abgelaufener Anmeldevorgang.')
    // Login-CSRF: der Rücksprung muss in dem Browser landen, der den Vorgang gestartet hat
    if (!boundTo(f, req)) {
      await failFlow(f, 'Die Anmeldung wurde in einem anderen Browser abgeschlossen als begonnen')
      return failPage(reply, 'Die Anmeldung muss im selben Browser abgeschlossen werden, in dem sie begonnen wurde.')
    }
    if (typeof q.error === 'string') {
      await failFlow(f, 'Der Identitätsanbieter hat die Anmeldung abgelehnt')
      return failPage(reply, 'Der Identitätsanbieter hat die Anmeldung abgelehnt oder abgebrochen.')
    }
    const code = typeof q.code === 'string' && q.code.length > 0 && q.code.length <= 4096 ? q.code : null
    if (!code) {
      await failFlow(f, 'Antwort des Identitätsanbieters ohne Code')
      return failPage(reply, 'Antwort des Anbieters ohne Code.')
    }
    let claims: IdTokenClaims
    try {
      claims = await provider.exchange(code, f.verifier, f.nonce)
    } catch (e) {
      deps.log(`OIDC-Anmeldung abgelehnt: ${(e as Error).message}`)
      await failFlow(f, 'Die Antwort des Identitätsanbieters war ungültig')
      return failPage(reply, 'Die Antwort des Identitätsanbieters ließ sich nicht prüfen.')
    }
    const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : ''
    const verified = claims.email_verified === true || claims.email_verified === 'true'
    if (!email || email.length > 254 || !EMAIL.test(email)) {
      await failFlow(f, 'Der Identitätsanbieter liefert keine E-Mail-Adresse')
      return failPage(reply, 'Der Identitätsanbieter liefert keine E-Mail-Adresse (Scope „email“ freigeben).')
    }
    // Konto hängt an der E-Mail: nur vom Anbieter bestätigte Adressen, sonst könnte man fremde Konten übernehmen.
    // Ausnahme OIDC_TRUST_UNVERIFIED_EMAIL – laut Konfiguration nur zusammen mit OIDC_ALLOWED_DOMAINS (unten geprüft).
    if (!verified && !deps.cfg.trustUnverifiedEmail) {
      await failFlow(f, 'Die E-Mail-Adresse ist beim Identitätsanbieter nicht bestätigt')
      return failPage(reply, 'Die E-Mail-Adresse ist beim Identitätsanbieter nicht bestätigt.')
    }
    const domain = email.slice(email.lastIndexOf('@') + 1)
    if ((deps.cfg.allowedDomains.length > 0 && !deps.cfg.allowedDomains.includes(domain)) || !isEmailAllowed(deps.allowedEmails, email)) {
      await failFlow(f, 'Diese E-Mail-Adresse ist auf diesem Server nicht zugelassen')
      return failPage(reply, 'Diese E-Mail-Adresse ist auf diesem Server nicht zugelassen.')
    }
    const confirm = rand(32)
    if (!(await store.updateOidcFlow(f.id, { account_email: email, confirm_hash: sha256(confirm) }, { error: null, account_email: null }, deps.now())))
      return failPage(reply, 'Unbekannter oder abgelaufener Anmeldevorgang.')
    // Den Code der App zeigt diese Seite nicht: die Person muss ihn aus der eigenen App abtippen
    return codePage(reply, 200, { id: f.id, email, confirm }, null)
  })

  // 4. Code-Eingabe im selben Browser (Formular, daher eigener Parser nur in diesem Bereich)
  void app.register(async (sub) => {
    sub.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 4096 }, (_req, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(body as string)))
    })
    sub.post('/v1/auth/oidc/confirm', async (req, reply) => {
      deps.rate(`oidc-confirm:${deps.ip(req)}`, 30, 15 * 60_000)
      const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
      const flowId = typeof b.flow === 'string' && FLOW_ID.test(b.flow) ? b.flow : undefined
      const f = flowId ? await store.findOidcFlow('id', flowId, deps.now()) : null
      const confirm = typeof b.confirm === 'string' ? b.confirm : ''
      if (!f || f.error || !f.confirm_hash || f.confirmed || !f.account_email || !SECRET43.test(confirm) || !safeEq(sha256(confirm), f.confirm_hash) || !boundTo(f, req))
        return failPage(reply, 'Unbekannter oder abgelaufener Anmeldevorgang.')
      if (b.answer !== 'yes') {
        await failFlow(f, 'Die Anmeldung wurde im Browser abgebrochen')
        reply.header('set-cookie', clearCookie)
        return page(reply, 200, 'Abgebrochen', '<p>Die Anmeldung wurde abgebrochen. Du kannst dieses Fenster schließen.</p>')
      }
      const typed = typeof b.code === 'string' && b.code.length <= 32 ? normalizeUserCode(b.code) : ''
      if (!/^[A-Z2-9]{8}$/.test(typed) || !safeEq(sha256(typed), f.user_code_hash)) {
        const attempts = await store.bumpOidcAttempts(f.id)
        if (attempts >= OIDC_MAX_CODE_ATTEMPTS) {
          await failFlow(f, 'Der Code wurde zu oft falsch eingegeben')
          reply.header('set-cookie', clearCookie)
          return failPage(reply, 'Der Code wurde zu oft falsch eingegeben. Die Anmeldung ist beendet.')
        }
        const left = OIDC_MAX_CODE_ATTEMPTS - attempts
        return codePage(reply, 400, { id: f.id, email: f.account_email, confirm }, `Der Code stimmt nicht. Noch ${left} ${left === 1 ? 'Versuch' : 'Versuche'}.`)
      }
      // genau einmal freigeben: nur, wenn der Bestätigungswert noch der gelesene ist
      if (!(await store.updateOidcFlow(f.id, { confirmed: 1, confirm_hash: null }, { confirm_hash: f.confirm_hash, error: null }, deps.now())))
        return failPage(reply, 'Unbekannter oder abgelaufener Anmeldevorgang.')
      reply.header('set-cookie', clearCookie)
      return page(reply, 200, 'Angemeldet', '<p>Fertig. Du kannst dieses Fenster schließen und zur App zurückkehren.</p>')
    })
  })

  // 5. App holt die Sitzung ab
  app.post('/v1/auth/oidc/poll', async (req) => {
    deps.rate(`oidc-poll:${deps.ip(req)}`, 300, 15 * 60_000)
    const poll = str(bodyOf(req), 'poll', 64)
    if (!SECRET43.test(poll)) throw invalid('Ungültiger Abholcode')
    const f = await store.findOidcFlow('poll_hash', sha256(poll), deps.now())
    if (!f) throw unauth('Anmeldevorgang abgelaufen – bitte neu starten')
    if (f.error) {
      await store.deleteOidcFlow(f.id)
      throw unauth(f.error)
    }
    if (!f.confirmed || !f.account_email) return { status: 'pending' } satisfies OidcPollResult
    // einmal einlösbar: nur wer den Vorgang tatsächlich löscht, bekommt die Sitzung
    if (!(await store.deleteOidcFlow(f.id))) throw unauth('Anmeldevorgang abgelaufen – bitte neu starten')
    const s = await deps.issueSession(f.account_email)
    return { status: 'done', ...s } satisfies OidcPollResult
  })

  // 6. App bricht ab („Abbrechen“ im Anmeldedialog): Vorgang löschen. Danach führen Startlink, Rücksprung und
  // Bestätigung ins Leere – auch wenn der Browser-Tab noch offen ist oder der Link weitergegeben wurde.
  // Antwortet immer gleich (auch bei unbekanntem oder schon abgelaufenem Vorgang): verrät nichts über fremde Vorgänge.
  app.post('/v1/auth/oidc/cancel', async (req) => {
    deps.rate(`oidc-cancel:${deps.ip(req)}`, 60, 15 * 60_000)
    const poll = str(bodyOf(req), 'poll', 64)
    if (!SECRET43.test(poll)) throw invalid('Ungültiger Abholcode')
    const f = await store.findOidcFlow('poll_hash', sha256(poll), deps.now())
    if (f) await store.deleteOidcFlow(f.id)
    return { ok: true }
  })

  return provider
}
