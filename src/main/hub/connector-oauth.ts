// OAuth für entfernte Connectors (MCP-Autorisierung): Discovery über Protected-Resource- und Authorization-Server-
// Metadaten, dynamische Client-Registrierung (falls angeboten), PKCE S256, Rückleitung auf einen 127.0.0.1-Loopback-Port.
// Die eigentliche Logik steckt in auth() aus @modelcontextprotocol/sdk; hier nur der Speicher (safeStorage über
// connectors.ts), die Loopback-Rückleitung und das Auffrischen vor Ablauf. Die Anmeldung macht der Nutzer im Browser.
// Token/Client-Daten nie loggen, nie an die Oberfläche geben.
import { PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'
import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { auth, extractWWWAuthenticateParams, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js'
import { CONNECTOR_CLIENT_METADATA_URL_KEY, type ConnectorView } from '@shared/api/hub'
import { getRepo } from '../context'
import { nowIso } from '../db/db'
import {
  checkConnector,
  clearOAuth,
  connectorRow,
  getAuthMeta,
  getConnector,
  getConnectorSecret,
  OAUTH_FIXED_REDIRECT_PORT,
  redact,
  setAuthMeta,
  setConnectorSecret
} from './connectors'

const SIGN_IN_TIMEOUT_MS = 5 * 60_000
/** Zugriffstoken auffrischen, wenn es in weniger als so vielen ms abläuft. */
export const REFRESH_MARGIN_MS = 5 * 60_000

type StoredTokens = OAuthTokens & { issuer?: string; expires_at?: number }

/**
 * Unangemeldete MCP-Anfrage (initialize) an den Server: bei 401 die Angaben aus WWW-Authenticate (resource_metadata,
 * scope). Nur dieselbe Herkunft wie der Server oder https – sonst wird der Hinweis ignoriert.
 */
export async function probeChallenge(serverUrl: string, fetchFn: typeof fetch = fetch): Promise<{ resourceMetadataUrl?: URL; scope?: string }> {
  try {
    const res = await fetchFn(serverUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: PRODUCT_NAME, version: '1' } } }),
      signal: AbortSignal.timeout(15_000)
    })
    await res.body?.cancel().catch(() => undefined)
    if (res.status !== 401) return {}
    const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(res)
    const server = new URL(serverUrl)
    const okMeta = resourceMetadataUrl && (resourceMetadataUrl.protocol === 'https:' || resourceMetadataUrl.origin === server.origin) ? resourceMetadataUrl : undefined
    return { ...(okMeta ? { resourceMetadataUrl: okMeta } : {}), ...(scope && /^[\x21-\x7e ]{1,500}$/.test(scope) ? { scope } : {}) }
  } catch {
    return {}
  }
}

/** Adresse des Client-ID-Metadaten-Dokuments (veröffentlichte Identität). Leer = dieser Schritt wird übersprungen. */
export function getClientMetadataUrl(): string {
  return getRepo().getSetting<string>(CONNECTOR_CLIENT_METADATA_URL_KEY, '')
}

export function setClientMetadataUrl(raw: string): string {
  const url = String(raw ?? '').trim()
  if (url) {
    let u: URL
    try {
      u = new URL(url)
    } catch {
      throw new Error(t('Please enter a valid https address'))
    }
    // Vorgabe der Spezifikation: https und ein Pfad (die Adresse ist zugleich die Client-ID)
    if (u.protocol !== 'https:' || u.pathname === '/' || u.username || u.password || u.hash) throw new Error(t('The address must be https and have a path, e.g. https://example.com/alraune/client.json'))
  }
  getRepo().setSetting(CONNECTOR_CLIENT_METADATA_URL_KEY, url)
  return url
}

/** Eigene Client-ID (beim Anbieter angelegt), mit Secret, falls hinterlegt (vertraulicher Client). */
function ownClient(id: string): OAuthClientInformationMixed | undefined {
  const clientId = getAuthMeta(id).clientId
  if (!clientId) return undefined
  const secret = getConnectorSecret(id, 'client', 'secret')
  return secret ? { client_id: clientId, client_secret: secret } : { client_id: clientId }
}

/** Öffnet die Anmeldeseite (im Hauptprozess shell.openExternal, in Tests ein fetch). */
export type OpenUrl = (url: string) => void | Promise<void>
let defaultOpenUrl: OpenUrl = () => {
  throw new Error(t('No browser available'))
}
export function setOAuthUrlOpener(fn: OpenUrl): void {
  defaultOpenUrl = fn
}

/** Token speichern (verschlüsselt) und den nicht geheimen Zustand nachführen. */
function persistTokens(id: string, tokens: OAuthTokens): void {
  const raw = getConnectorSecret(id, 'oauth', 'tokens')
  const prev = raw ? (JSON.parse(raw) as StoredTokens) : undefined
  const expires_at = typeof tokens.expires_in === 'number' ? Date.now() + tokens.expires_in * 1000 : undefined
  // Manche Server schicken beim Auffrischen kein neues Refresh-Token → altes behalten
  const next: StoredTokens = { ...tokens, refresh_token: tokens.refresh_token ?? prev?.refresh_token, expires_at }
  setConnectorSecret(id, 'oauth', 'tokens', JSON.stringify(next))
  setAuthMeta(id, {
    signedInAt: nowIso(),
    expiresAt: expires_at ? new Date(expires_at).toISOString() : null,
    hasRefreshToken: !!next.refresh_token,
    issuer: (tokens as StoredTokens).issuer ?? getAuthMeta(id).issuer ?? null,
    error: null
  })
}

class ConnectorOAuthProvider implements OAuthClientProvider {
  private verifier: string | null = null
  readonly expectedState: string
  /**
   * Anmeldung „vorgemerkt“: neue Client-Daten und Token bleiben im Speicher, bis die Anmeldung gelungen ist (commit()).
   * Gespeicherte Token werden dabei nicht benutzt und nie gelöscht – ein Abbruch lässt die alte Anmeldung stehen.
   */
  private staged: { client?: OAuthClientInformationMixed; tokens?: OAuthTokens } | null = null
  /** interactive false = Hintergrund: nie eine Anmeldeseite öffnen, sondern als Fehler melden. */
  constructor(
    private id: string,
    private redirect: string | undefined,
    private interactive: boolean,
    private open: OpenUrl,
    stage = false,
    expectedState = randomBytes(16).toString('base64url')
  ) {
    this.expectedState = expectedState
    if (stage) this.staged = {}
  }

  /** Vorgemerkte Client-Daten und Token übernehmen (nach erfolgreicher Anmeldung). */
  commit(): void {
    if (!this.staged) return
    if (this.staged.client) setConnectorSecret(this.id, 'oauth', 'client', JSON.stringify(this.staged.client))
    // Eigener Client: Registrierung ist gesperrt, die Bindung an den Aussteller merken wir selbst. Die veröffentlichte
    // Identität (Adresse) gilt bei jedem Aussteller – keine Bindung, sonst hinge „neu anmelden“ nach einem Wechsel fest.
    const issuer = (this.staged.tokens as StoredTokens | undefined)?.issuer
    const own = getAuthMeta(this.id).clientId
    if (!this.staged.client && own && issuer) setConnectorSecret(this.id, 'oauth', 'client', JSON.stringify({ client_id: own, issuer }))
    // Veröffentlichte Identität (Speichern war abgeschaltet): fürs Auffrischen merken, ohne Aussteller
    else if (!this.staged.client && !own && this.sentClientId) setConnectorSecret(this.id, 'oauth', 'client', JSON.stringify({ client_id: this.sentClientId }))
    if (this.staged.tokens) persistTokens(this.id, this.staged.tokens)
    this.staged = null
  }

  /** Client-ID, die nie durch eine Registrierung ersetzt werden darf: eigene, oder die Adresse der veröffentlichten Identität. */
  fixedClientId(): string | undefined {
    const m = getAuthMeta(this.id)
    if (m.clientId) return m.clientId
    if (m.clientMode === 'published') return getClientMetadataUrl() || undefined
    return undefined
  }

  get redirectUrl(): string | undefined {
    return this.redirect
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: PRODUCT_NAME,
      redirect_uris: this.redirect ? [this.redirect] : [],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      // Desktop-App mit Loopback-Weiterleitung (RFC 8252)
      application_type: 'native'
    } as OAuthClientMetadata
  }

  /** Veröffentlichte Identität: nur, wenn eine Adresse eingestellt ist und die Client-Art sie erlaubt. */
  get clientMetadataUrl(): string | undefined {
    const m = getAuthMeta(this.id)
    if (m.clientId || m.clientMode === 'dynamic') return undefined
    return getClientMetadataUrl() || undefined
  }

  state(): string {
    return this.expectedState
  }

  /** Veröffentlichte Identität, mit der diese Anmeldung gestartet wurde (nur während des Ablaufs). */
  private sentClientId: string | undefined
  clientInformation(): OAuthClientInformationMixed | undefined {
    if (this.staged?.client) return this.staged.client
    const own = ownClient(this.id)
    const raw = getConnectorSecret(this.id, 'oauth', 'client')
    const stored = raw ? (JSON.parse(raw) as OAuthClientInformationMixed & { redirect_uris?: string[] }) : undefined
    // Eigener Client: der gespeicherte Aussteller (nach der ersten Anmeldung) bindet ihn – ein anderer Server bekommt ihn nicht
    if (own) {
      if (!stored || stored.client_id !== own.client_id) return own
      // Secret nur aus dem eigenen Eintrag (gelöscht = weg), vom Gespeicherten bleibt nur die Bindung an den Aussteller
      const issuer = (stored as { issuer?: string }).issuer
      // Altbestand: eine frühere Bindung hat das Secret mitgespeichert – einmalig entfernen
      if ('client_secret' in stored) setConnectorSecret(this.id, 'oauth', 'client', JSON.stringify(issuer ? { client_id: own.client_id, issuer } : { client_id: own.client_id }))
      return issuer ? { ...own, issuer } : own
    }
    // Veröffentlichte Identität erzwungen (Speichern abgeschaltet): für den Code-Tausch die Adresse, mit der wir eben
    // zur Anmeldung geschickt haben – vorher nicht, sonst hielte das SDK sie für einen vorab registrierten Client
    if (!stored) return this.sentClientId ? { client_id: this.sentClientId } : undefined
    // Veröffentlichte Identität mit inzwischen geänderter oder geleerter Adresse: nicht mehr verwenden
    if (/^https:\/\//.test(stored.client_id) && stored.client_id !== getClientMetadataUrl()) return undefined
    // Veröffentlichte Identität: ohne Bindung an einen Aussteller (ältere Stände haben eine gespeichert)
    if (/^https:\/\//.test(stored.client_id)) return { client_id: stored.client_id }
    // Dynamisch registrierte Clients gelten nur für ihre Weiterleitung (Loopback-Port wechselt je Anmeldung)
    if (this.redirect && Array.isArray(stored.redirect_uris) && !stored.redirect_uris.includes(this.redirect)) return undefined
    return stored
  }

  saveClientInformation(info: OAuthClientInformationMixed): void {
    const m = getAuthMeta(this.id)
    const own = m.clientId
    // Absicherung: doSignIn/doRefresh nehmen diese Methode bei fester Client-ID heraus; falls ein künftiger Aufrufer das
    // vergisst, wird eine eigene bzw. veröffentlichte ID trotzdem nie still durch eine Registrierung ersetzt
    if (own && info.client_id !== own)
      {
        const issuer = (this.clientInformation() as { issuer?: string } | undefined)?.issuer
        throw new Error(
          issuer
            ? t('Your own client ID is for {issuer}, but the server now uses a different issuer. Create a client ID with the new provider and enter it.', { issuer })
            : t('Your own client ID is for a different provider, but the server now uses a different issuer. Create a client ID with the new provider and enter it.')
        )
      }
    if (m.clientMode === 'published' && info.client_id !== getClientMetadataUrl())
      throw new Error(t('The provider does not accept a published identity. Choose another type under “OAuth client”'))
    // Beim eigenen Client nur die Bindung merken, das Secret liegt schon verschlüsselt beim Connector
    if (own) info = { client_id: info.client_id, ...((info as { issuer?: string }).issuer ? { issuer: (info as { issuer?: string }).issuer } : {}) } as OAuthClientInformationMixed
    if (this.staged) this.staged.client = info
    else setConnectorSecret(this.id, 'oauth', 'client', JSON.stringify(info))
  }

  tokens(): OAuthTokens | undefined {
    // Neuanmeldung: alte Token nicht benutzen (sonst würde auth() nur auffrischen)
    if (this.staged) return this.staged.tokens
    const raw = getConnectorSecret(this.id, 'oauth', 'tokens')
    return raw ? (JSON.parse(raw) as StoredTokens) : undefined
  }

  saveTokens(tokens: OAuthTokens): void {
    if (this.staged) this.staged.tokens = tokens
    else persistTokens(this.id, tokens)
  }

  async redirectToAuthorization(url: URL): Promise<void> {
    if (!this.interactive) throw new NeedsSignInError()
    const cid = url.searchParams.get('client_id')
    if (cid && cid === getClientMetadataUrl()) this.sentClientId = cid
    await this.open(url.toString())
  }

  saveCodeVerifier(v: string): void {
    this.verifier = v
  }

  codeVerifier(): string {
    if (!this.verifier) throw new Error(t('PKCE verifier missing'))
    return this.verifier
  }

  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    if (this.staged) {
      // Während der Neuanmeldung nur Vorgemerktes verwerfen, Gespeichertes bleibt
      if (scope === 'all' || scope === 'tokens') delete this.staged.tokens
      if (scope === 'all' || scope === 'client') delete this.staged.client
      if (scope === 'all' || scope === 'verifier') this.verifier = null
      return
    }
    if (scope === 'all' || scope === 'tokens') setConnectorSecret(this.id, 'oauth', 'tokens', null)
    if (scope === 'all' || scope === 'client') setConnectorSecret(this.id, 'oauth', 'client', null)
    if (scope === 'all' || scope === 'verifier') this.verifier = null
  }
}

export class NeedsSignInError extends Error {
  constructor() {
    super(t('Sign-in expired. Please sign in again on the connector'))
  }
}

/**
 * Loopback-Empfänger: wartet auf ?code=…&state=… (oder ?error=…). Nur eine Rückleitung mit dem erwarteten state beendet
 * das Warten; alles andere (fremder/fehlender state, kein Code) bekommt 400 und wird gezählt – sonst könnte ein beliebiger
 * lokaler Aufruf die Anmeldung abbrechen.
 */
async function startLoopback(
  port: number,
  expectedState: string
): Promise<{ url: string; wait: Promise<{ code: string; state: string | null }>; close: () => void; rejectedCount: () => number }> {
  let rejected = 0
  let resolve!: (v: { code: string; state: string | null }) => void
  let reject!: (e: Error) => void
  const wait = new Promise<{ code: string; state: string | null }>((res, rej) => {
    resolve = res
    reject = rej
  })
  const page = (title: string, text: string) =>
    `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:15px -apple-system,sans-serif;padding:48px;color:#222"><h2 style="font-weight:500">${title}</h2><p>${text}</p></body>`
  const srv: Server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (u.pathname !== '/callback') {
      res.writeHead(404).end()
      return
    }
    const err = u.searchParams.get('error')
    const code = u.searchParams.get('code')
    if (u.searchParams.get('state') !== expectedState || (!err && !code)) {
      rejected++
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' })
      res.end(page(t('Invalid redirect'), t('This response does not belong to the sign-in in progress. {product} keeps waiting.', { product: PRODUCT_NAME })))
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    if (err) {
      res.end(page(t('Sign-in canceled'), t('The provider rejected the sign-in. You can close this window.')))
      // Fehlertext des Anbieters gekürzt, ohne Query (kann Werte enthalten)
      reject(new Error(t('Sign-in rejected: {error}', { error: err.slice(0, 80) })))
      return
    }
    res.end(page(t('Sign-in complete'), t('{product} is now signed in. You can close this window.', { product: PRODUCT_NAME })))
    resolve({ code: code!, state: u.searchParams.get('state') })
  })
  await new Promise<void>((res, rej) => {
    srv.once('error', rej)
    srv.listen(port, '127.0.0.1', () => res())
  })
  const p = (srv.address() as AddressInfo).port
  return { url: `http://127.0.0.1:${p}/callback`, wait, close: () => srv.close(), rejectedCount: () => rejected }
}

const running = new Map<string, Promise<ConnectorView>>()

/**
 * Anmeldung im Browser: Discovery, ggf. Registrierung, PKCE, Rückleitung auf den Loopback-Port, Token tauschen und
 * speichern; danach Status prüfen. Liefert den Connector.
 */
export function signInConnector(id: string, opts: { open?: OpenUrl; timeoutMs?: number } = {}): Promise<ConnectorView> {
  const cur = running.get(id)
  if (cur) return cur
  const p = doSignIn(id, opts).finally(() => running.delete(id))
  running.set(id, p)
  return p
}

async function doSignIn(id: string, opts: { open?: OpenUrl; timeoutMs?: number }): Promise<ConnectorView> {
  const r = connectorRow(id)
  if (r.transport !== 'http' || r.auth !== 'oauth') throw new Error(t('OAuth sign-in is only available for HTTP connectors with “Sign-in: OAuth”'))
  const meta = getAuthMeta(id)
  if (!meta.clientId && meta.clientMode === 'published' && !getClientMetadataUrl())
    throw new Error(t('No address is set for “Published identity” yet. Enter one in the connector under “OAuth client” or choose another type'))
  // Feste Weiterleitung, wo sie beim Anbieter eingetragen sein muss (eigener Client, veröffentlichtes Dokument)
  const own = !!meta.clientId || (meta.clientMode !== 'dynamic' && !!getClientMetadataUrl())
  const state = randomBytes(16).toString('base64url')
  let lb: Awaited<ReturnType<typeof startLoopback>>
  try {
    lb = await startLoopback(own ? OAUTH_FIXED_REDIRECT_PORT : 0, state)
  } catch (err) {
    if (own) throw new Error(t('Port {port} for the redirect is in use. Finish the other sign-in and try again', { port: OAUTH_FIXED_REDIRECT_PORT }))
    throw new Error(t('Could not start the redirect: {error}', { error: (err as Error).message.slice(0, 120) }))
  }
  // vorgemerkt: alte Token bleiben gültig, bis die neue Anmeldung gelungen ist
  const provider = new ConnectorOAuthProvider(id, lb.url, true, opts.open ?? defaultOpenUrl, true, state)
  // Eigener Client / veröffentlichte Identität: nie registrieren (auch nicht nach einem Ausstellerwechsel) – ohne
  // saveClientInformation bricht das SDK vorher ab, statt beim neuen Anbieter einen verwaisten Client anzulegen
  const fixed = provider.fixedClientId() ?? (meta.clientMode === 'published' ? '' : undefined)
  if (fixed !== undefined) (provider as { saveClientInformation?: unknown }).saveClientInformation = undefined
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    // Reihenfolge nach MCP-Autorisierung: erst ohne Token fragen; die 401-Antwort nennt im WWW-Authenticate die
    // Protected-Resource-Metadaten (RFC 9728) und den nötigen scope. Fehlt das, sucht auth() unter /.well-known/.
    const challenge = await probeChallenge(r.url)
    const first = await auth(provider, { serverUrl: r.url, ...challenge })
    if (first === 'REDIRECT') {
      const timeout = new Promise<never>((_, rej) => {
        timer = setTimeout(() => {
          const n = lb.rejectedCount()
          rej(new Error(n ? t('Sign-in not completed (5 min time limit). {count} redirect(s) with the wrong state rejected', { count: n }) : t('Sign-in not completed (5 min time limit)')))
        }, opts.timeoutMs ?? SIGN_IN_TIMEOUT_MS)
      })
      const cb = await Promise.race([lb.wait, timeout])
      if (cb.state !== provider.expectedState) throw new Error(t('Sign-in rejected: state does not match (possible forged request)'))
      const second = await auth(provider, { serverUrl: r.url, authorizationCode: cb.code, ...challenge })
      if (second !== 'AUTHORIZED') throw new Error(t('Sign-in not completed'))
    }
    provider.commit()
    getRepo().addEvent('connector.oauth', { connectorId: id, name: r.name, action: 'signed_in' })
  } catch (err) {
    let msg = safeMessage(err, id)
    // Weder eigene Client-Daten noch veröffentlichte Identität, und der Anbieter registriert nicht selbst: nachfragen
    if (fixed !== undefined && /is bound to authorization server/i.test(msg))
      msg = meta.clientId
        ? t('Your own client ID is for a different authorization server, and the server now uses another one. Create a client ID with the new provider and enter it, or, if it is still valid there, sign out and sign in again.')
        : t('The published identity was bound to a different authorization server. Please sign in again')
    else if (meta.clientMode === 'published' && !meta.clientId && /must be saveable/i.test(msg))
      msg = t('The provider does not accept a published identity. Choose another type under “OAuth client”')
    else if (fixed === undefined && /does not support dynamic client registration/i.test(msg))
      msg = t('The provider does not support automatic registration. Enter your own client with a client ID under “Advanced settings → OAuth client”')
    setAuthMeta(id, { error: msg })
    throw new Error(msg)
  } finally {
    if (timer) clearTimeout(timer)
    lb.close()
  }
  return checkConnector(id)
}

/** Fehlertext ohne Token/Codes (falls ein Server sie spiegelt). */
function safeMessage(err: unknown, id?: string): string {
  const raw = err instanceof Error ? err.message : String(err)
  const secrets: string[] = []
  if (id) {
    try {
      const t = JSON.parse(getConnectorSecret(id, 'oauth', 'tokens') ?? '{}') as StoredTokens
      for (const v of [t.access_token, t.refresh_token]) if (v) secrets.push(v)
      const cs = getConnectorSecret(id, 'client', 'secret')
      if (cs) secrets.push(cs)
    } catch {
      /* egal */
    }
  }
  return redact(raw, secrets).replace(/(code|token|verifier|secret)=[^&\s]+/gi, '$1=••••').slice(0, 300)
}

export function signOutConnector(id: string): ConnectorView {
  connectorRow(id)
  clearOAuth(id)
  getRepo().addEvent('connector.oauth', { connectorId: id, action: 'signed_out' })
  return getConnector(id)
}

/** Läuft das Zugriffstoken bald ab (oder ist es abgelaufen)? */
export function needsRefresh(id: string, marginMs = REFRESH_MARGIN_MS): boolean {
  const raw = getConnectorSecret(id, 'oauth', 'tokens')
  if (!raw) return false
  const t = JSON.parse(raw) as StoredTokens
  return typeof t.expires_at === 'number' && t.expires_at - Date.now() < marginMs && !!t.refresh_token
}

const refreshing = new Map<string, Promise<void>>()

/**
 * Frischt das Token eines Connectors auf (ohne Browser). Wirft NeedsSignInError, wenn nur eine neue Anmeldung hilft.
 * Je Connector läuft höchstens eine Auffrischung; weitere Aufrufer teilen sie (ein zweites Refresh mit dem schon
 * verbrauchten Refresh-Token würde invalid_grant liefern und die Anmeldung löschen).
 */
export function refreshConnectorToken(id: string): Promise<void> {
  const cur = refreshing.get(id)
  if (cur) return cur
  const p = doRefresh(id).finally(() => refreshing.delete(id))
  refreshing.set(id, p)
  return p
}

async function doRefresh(id: string): Promise<void> {
  const r = connectorRow(id)
  if (r.auth !== 'oauth' || r.transport !== 'http') return
  // Nicht interaktiv: Weiterleitung gesetzt (sonst versucht auth() client_credentials), Browser aber nie öffnen
  const provider = new ConnectorOAuthProvider(id, 'http://127.0.0.1/unused', false, defaultOpenUrl)
  const tokens = provider.tokens() as StoredTokens | undefined
  const rawClient = getConnectorSecret(id, 'oauth', 'client')
  const own = ownClient(id)
  // eigener Client mit seiner Bindung an den Aussteller, sonst der gespeicherte
  const client = own ? provider.clientInformation() : rawClient ? (JSON.parse(rawClient) as OAuthClientInformationMixed) : undefined
  // Ohne Refresh-Token oder Client-Daten würde auth() neu registrieren → nur eine neue Anmeldung hilft
  if (!tokens?.refresh_token || !client) throw new NeedsSignInError()
  // Der gespeicherte Client gilt für eine frühere Loopback-Adresse – fürs Auffrischen egal
  provider.clientInformation = () => client
  // Im Hintergrund nie neu registrieren: hat der Server den Aussteller gewechselt, hilft nur „Neu anmelden“
  ;(provider as { saveClientInformation?: unknown }).saveClientInformation = undefined
  try {
    const res = await auth(provider, { serverUrl: r.url })
    if (res !== 'AUTHORIZED') throw new NeedsSignInError()
  } catch (err) {
    const moved = err instanceof Error && /is bound to authorization server|must be saveable/i.test(err.message)
    const msg =
      err instanceof NeedsSignInError
        ? err.message
        : moved
          ? t('The server now uses a different authorization server. Please sign in again')
          : t('Refresh failed: {error}', { error: safeMessage(err, id) })
    setAuthMeta(id, { error: msg })
    throw err instanceof NeedsSignInError ? err : new Error(msg)
  }
}

/** Alle OAuth-Connectors, deren Token bald ablaufen, auffrischen. Fehler landen im Zustand (auth_meta.error), nicht im Log. */
export async function refreshExpiringTokens(marginMs = REFRESH_MARGIN_MS): Promise<void> {
  const rows = getRepo().db.prepare("SELECT id FROM hub_connectors WHERE auth = 'oauth' AND transport = 'http' AND enabled = 1").all() as { id: string }[]
  await Promise.all(
    rows
      .filter((x) => {
        try {
          return needsRefresh(x.id, marginMs)
        } catch {
          return false
        }
      })
      .map((x) => refreshConnectorToken(x.id).catch(() => undefined))
  )
}
