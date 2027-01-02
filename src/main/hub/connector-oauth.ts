// OAuth for remote connectors (MCP authorization): discovery via protected resource and authorization server
// metadata, dynamic client registration (if offered), PKCE S256, redirect to a 127.0.0.1 loopback port.
// The actual logic lives in auth() from @modelcontextprotocol/sdk; here only the storage (safeStorage via
// connectors.ts), the loopback redirect and refreshing before expiry. The user signs in in the browser.
// Never log token/client data, never pass it to the UI.
// Sign-ins for the user's other computers: nobody should have to go to each of them. Tokens that renew themselves cannot be
// copied (the second renewal with the same one signs both out), so after the sign-in here a second, independent one follows for
// every other computer the connector goes to. It is stored under its own name ("slot"), handed over and then deleted here.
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
import { builtInClient, googleScope, requestOfflineAccess } from './google-connectors'
import { nowIso } from '../db/db'
import { beginConfirming, doneAsking, dropSignIns, dropUnclaimed, endedBySignOut, isSingleSignIn, kickOutbox, noteSingleSignIn, queuedDevices, signInSlot, stopConfirming } from './connector-outbox'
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
/** Refresh the access token if it expires in less than this many ms. */
export const REFRESH_MARGIN_MS = 5 * 60_000

type StoredTokens = OAuthTokens & { issuer?: string; expires_at?: number }

/** First MCP request to the server; only status and headers matter here. */
async function initialize(serverUrl: string, fetchFn: typeof fetch, headers: Record<string, string> = {}): Promise<Response> {
  const res = await fetchFn(serverUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: PRODUCT_NAME, version: '1' } } }),
    signal: AbortSignal.timeout(15_000)
  })
  await res.body?.cancel().catch(() => undefined)
  return res
}

/**
 * Unauthenticated MCP request (initialize) to the server: on 401 the details from WWW-Authenticate (resource_metadata,
 * scope). Only the same origin as the server or https – otherwise the hint is ignored.
 */
export async function probeChallenge(serverUrl: string, fetchFn: typeof fetch = fetch): Promise<{ resourceMetadataUrl?: URL; scope?: string }> {
  try {
    const res = await initialize(serverUrl, fetchFn)
    if (res.status !== 401) return {}
    const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(res)
    const server = new URL(serverUrl)
    const okMeta = resourceMetadataUrl && (resourceMetadataUrl.protocol === 'https:' || resourceMetadataUrl.origin === server.origin) ? resourceMetadataUrl : undefined
    return { ...(okMeta ? { resourceMetadataUrl: okMeta } : {}), ...(scope && /^[\x21-\x7e ]{1,500}$/.test(scope) ? { scope } : {}) }
  } catch {
    return {}
  }
}

/** Address of the client ID metadata document (published identity). Empty = this step is skipped. */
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
    // Required by the specification: https and a path (the address is also the client ID)
    if (u.protocol !== 'https:' || u.pathname === '/' || u.username || u.password || u.hash) throw new Error(t('The address must be https and have a path, e.g. https://example.com/alraune/client.json'))
  }
  getRepo().setSetting(CONNECTOR_CLIENT_METADATA_URL_KEY, url)
  return url
}

/**
 * Client created at the provider: the user's own (with secret if stored), otherwise the one Alraune ships for this
 * server. The shipped one is only used on "automatic" and never written to the connector.
 */
function ownClient(id: string): OAuthClientInformationMixed | undefined {
  const { clientId, clientMode } = getAuthMeta(id)
  if (!clientId) return !clientMode || clientMode === 'auto' ? builtInClient(connectorRow(id).url) : undefined
  const secret = getConnectorSecret(id, 'client', 'secret')
  return secret ? { client_id: clientId, client_secret: secret } : { client_id: clientId }
}

/** Opens the sign-in page (in the main process shell.openExternal, in tests a fetch). */
export type OpenUrl = (url: string) => void | Promise<void>
let defaultOpenUrl: OpenUrl = () => {
  throw new Error(t('No browser available'))
}
export function setOAuthUrlOpener(fn: OpenUrl): void {
  defaultOpenUrl = fn
}

/** A complete sign-in: tokens and the client they belong to (null = the client is part of the connector or the app). */
export interface SignIn {
  tokens: StoredTokens
  client: OAuthClientInformationMixed | null
}

/** slot: '' = this computer, otherwise signInSlot(deviceId) */
export function readSignIn(id: string, slot = ''): SignIn | null {
  const tokens = getConnectorSecret(id, 'oauth', `tokens${slot}`)
  const client = getConnectorSecret(id, 'oauth', `client${slot}`)
  return tokens ? { tokens: JSON.parse(tokens) as StoredTokens, client: client ? (JSON.parse(client) as OAuthClientInformationMixed) : null } : null
}

function writeSignIn(id: string, s: SignIn | null, slot: string): void {
  setConnectorSecret(id, 'oauth', `tokens${slot}`, s && JSON.stringify(s.tokens))
  setConnectorSecret(id, 'oauth', `client${slot}`, s?.client ? JSON.stringify(s.client) : null)
}

const noteTokens = (id: string, t: StoredTokens): void =>
  setAuthMeta(id, { signedInAt: nowIso(), expiresAt: t.expires_at ? new Date(t.expires_at).toISOString() : null, hasRefreshToken: !!t.refresh_token, issuer: t.issuer ?? getAuthMeta(id).issuer ?? null, error: null })

/** A finished sign-in becomes the one of this computer. */
export function adoptSignIn(id: string, s: SignIn): void {
  writeSignIn(id, s, '')
  noteTokens(id, s.tokens)
}

/** Store the token (encrypted) and update the non-secret state. */
function persistTokens(id: string, tokens: OAuthTokens, slot: string): void {
  const raw = getConnectorSecret(id, 'oauth', `tokens${slot}`)
  const prev = raw ? (JSON.parse(raw) as StoredTokens) : undefined
  const expires_at = typeof tokens.expires_in === 'number' ? Date.now() + tokens.expires_in * 1000 : undefined
  // Some servers send no new refresh token on refresh → keep the old one
  const next: StoredTokens = { ...tokens, refresh_token: tokens.refresh_token ?? prev?.refresh_token, expires_at }
  setConnectorSecret(id, 'oauth', `tokens${slot}`, JSON.stringify(next))
  if (!slot) noteTokens(id, next)
}

/** Ask for the account chooser where the provider documents it; others may reject an unknown prompt value. */
export function offerAccountChoice(url: URL): void {
  if (!['accounts.google.com', 'login.microsoftonline.com'].includes(url.hostname)) return
  const prompt = (url.searchParams.get('prompt') ?? '').split(' ').filter(Boolean)
  // Microsoft only takes a single value: the choice of account matters more than asking for consent again
  const next = url.hostname === 'accounts.google.com' ? [...new Set([...prompt.filter((p) => p !== 'none'), 'select_account'])] : ['select_account']
  url.searchParams.set('prompt', next.join(' '))
}

class ConnectorOAuthProvider implements OAuthClientProvider {
  private verifier: string | null = null
  readonly expectedState: string
  /**
   * Sign-in "staged": new client data and tokens stay in memory until the sign-in succeeds (commit()).
   * Stored tokens are not used meanwhile and never deleted – an abort leaves the old sign-in in place.
   */
  private staged: { client?: OAuthClientInformationMixed; tokens?: OAuthTokens } | null = null
  /** interactive false = background: never open a sign-in page, report it as an error instead. */
  constructor(
    private id: string,
    private redirect: string | undefined,
    private interactive: boolean,
    private open: OpenUrl,
    stage = false,
    expectedState = randomBytes(16).toString('base64url'),
    private slot = ''
  ) {
    this.expectedState = expectedState
    if (stage) this.staged = {}
  }

  /** Take over the staged client data and tokens (after a successful sign-in). */
  commit(): void {
    if (!this.staged) return
    if (this.staged.client) setConnectorSecret(this.id, 'oauth', `client${this.slot}`, JSON.stringify(this.staged.client))
    // Own client: registration is blocked, we remember the binding to the issuer ourselves. The published
    // identity (address) applies to every issuer – no binding, otherwise "sign in again" would get stuck after a change.
    const issuer = (this.staged.tokens as StoredTokens | undefined)?.issuer
    const own = ownClient(this.id)?.client_id
    if (!this.staged.client && own && issuer) setConnectorSecret(this.id, 'oauth', `client${this.slot}`, JSON.stringify({ client_id: own, issuer }))
    // Published identity (storing was switched off): remember it for refreshing, without issuer
    else if (!this.staged.client && !own && this.sentClientId) setConnectorSecret(this.id, 'oauth', `client${this.slot}`, JSON.stringify({ client_id: this.sentClientId }))
    if (this.staged.tokens) persistTokens(this.id, this.staged.tokens, this.slot)
    this.staged = null
  }

  /** Client ID that must never be replaced by a registration: own, or the address of the published identity. */
  fixedClientId(): string | undefined {
    const m = getAuthMeta(this.id)
    const own = ownClient(this.id)
    if (own) return own.client_id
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
      // Desktop app with loopback redirect (RFC 8252)
      application_type: 'native'
    } as OAuthClientMetadata
  }

  /** Published identity: only if an address is configured and the client kind allows it. */
  get clientMetadataUrl(): string | undefined {
    const m = getAuthMeta(this.id)
    if (ownClient(this.id) || m.clientMode === 'dynamic') return undefined
    return getClientMetadataUrl() || undefined
  }

  state(): string {
    return this.expectedState
  }

  /** Published identity this sign-in was started with (only during the flow). */
  private sentClientId: string | undefined
  clientInformation(): OAuthClientInformationMixed | undefined {
    if (this.staged?.client) return this.staged.client
    const own = ownClient(this.id)
    const raw = getConnectorSecret(this.id, 'oauth', `client${this.slot}`)
    const stored = raw ? (JSON.parse(raw) as OAuthClientInformationMixed & { redirect_uris?: string[] }) : undefined
    // Own client: the stored issuer (after the first sign-in) binds it – another server does not get it
    if (own) {
      if (!stored || stored.client_id !== own.client_id) return own
      // Secret only from its own entry (deleted = gone), of the stored data only the binding to the issuer remains
      const issuer = (stored as { issuer?: string }).issuer
      // Legacy data: an earlier binding stored the secret along with it – remove it once
      if ('client_secret' in stored) setConnectorSecret(this.id, 'oauth', `client${this.slot}`, JSON.stringify(issuer ? { client_id: own.client_id, issuer } : { client_id: own.client_id }))
      return issuer ? { ...own, issuer } : own
    }
    // Published identity enforced (storing switched off): for the code exchange the address we just used
    // to send the user to sign in – not before, otherwise the SDK would take it for a pre-registered client
    if (!stored) return this.sentClientId ? { client_id: this.sentClientId } : undefined
    // Published identity with an address that has since changed or been cleared: no longer use it
    if (/^https:\/\//.test(stored.client_id) && stored.client_id !== getClientMetadataUrl()) return undefined
    // Published identity: without binding to an issuer (older versions stored one)
    if (/^https:\/\//.test(stored.client_id)) return { client_id: stored.client_id }
    // Dynamically registered clients only apply to their redirect (the loopback port changes per sign-in)
    if (this.redirect && Array.isArray(stored.redirect_uris) && !stored.redirect_uris.includes(this.redirect)) return undefined
    return stored
  }

  saveClientInformation(info: OAuthClientInformationMixed): void {
    const m = getAuthMeta(this.id)
    const own = ownClient(this.id)?.client_id
    // Safeguard: doSignIn/doRefresh remove this method for a fixed client ID; in case a future caller
    // forgets that, an own or published ID is still never silently replaced by a registration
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
    // For an own client only remember the binding, the secret is already stored encrypted with the connector
    if (own) info = { client_id: info.client_id, ...((info as { issuer?: string }).issuer ? { issuer: (info as { issuer?: string }).issuer } : {}) } as OAuthClientInformationMixed
    if (this.staged) this.staged.client = info
    else setConnectorSecret(this.id, 'oauth', `client${this.slot}`, JSON.stringify(info))
  }

  tokens(): OAuthTokens | undefined {
    // Re-sign-in: do not use old tokens (otherwise auth() would only refresh)
    if (this.staged) return this.staged.tokens
    const raw = getConnectorSecret(this.id, 'oauth', `tokens${this.slot}`)
    return raw ? (JSON.parse(raw) as StoredTokens) : undefined
  }

  saveTokens(tokens: OAuthTokens): void {
    if (this.staged) this.staged.tokens = tokens
    else persistTokens(this.id, tokens, this.slot)
  }

  async redirectToAuthorization(url: URL): Promise<void> {
    if (!this.interactive) throw new NeedsSignInError()
    const cid = url.searchParams.get('client_id')
    if (cid && cid === getClientMetadataUrl()) this.sentClientId = cid
    requestOfflineAccess(url)
    // Several accounts: Google and Microsoft would otherwise silently take the account already signed in in the browser
    if (connectorRow(this.id).service) offerAccountChoice(url)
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
      // During a re-sign-in only discard what is staged, stored data stays
      if (scope === 'all' || scope === 'tokens') delete this.staged.tokens
      if (scope === 'all' || scope === 'client') delete this.staged.client
      if (scope === 'all' || scope === 'verifier') this.verifier = null
      return
    }
    if (scope === 'all' || scope === 'tokens') setConnectorSecret(this.id, 'oauth', `tokens${this.slot}`, null)
    if (scope === 'all' || scope === 'client') setConnectorSecret(this.id, 'oauth', `client${this.slot}`, null)
    if (scope === 'all' || scope === 'verifier') this.verifier = null
  }
}

export class NeedsSignInError extends Error {
  constructor() {
    super(t('Sign-in expired. Please sign in again on the connector'))
  }
}

/**
 * Loopback receiver: waits for ?code=…&state=… (or ?error=…). Only a redirect with the expected state ends
 * the wait; everything else (foreign/missing state, no code) gets 400 and is counted – otherwise any
 * local call could abort the sign-in.
 */
async function startLoopback(
  port: number,
  expectedState: string,
  doneText: string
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
      // Provider's error text shortened, without query (may contain values)
      reject(new Error(t('Sign-in rejected: {error}', { error: err.slice(0, 80) })))
      return
    }
    res.end(page(t('Sign-in complete'), doneText))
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
 * Sign-in in the browser: discovery, registration if needed, PKCE, redirect to the loopback port, exchange the token and
 * store it; then check the status. Returns the connector.
 */
export function signInConnector(id: string, opts: { open?: OpenUrl; timeoutMs?: number } = {}): Promise<ConnectorView> {
  const cur = running.get(id)
  if (cur) return cur
  const p = doSignIn(id, opts).finally(() => running.delete(id))
  running.set(id, p)
  return p
}

interface SignInOptions {
  open?: OpenUrl
  timeoutMs?: number
}

async function doSignIn(id: string, opts: SignInOptions): Promise<ConnectorView> {
  const others = queuedDevices(id)
  const done = t('{product} is now signed in. You can close this window.', { product: PRODUCT_NAME })
  const names = others.map((d) => d.name).join(', ')
  // Nothing may leave before it is clear whether the other computers get a sign-in; also ends an earlier round still open
  stopConfirming(id)
  const wait = others.length ? beginConfirming(id) : null
  // The port of a fixed redirect has to be free again
  await othersRunning.get(id)
  try {
    await authorize(id, opts, '', others.length ? t('{product} is now signed in. If another page opens, it is the sign-in for {devices}: please confirm it too.', { product: PRODUCT_NAME, devices: names }) : done)
  } catch (err) {
    wait?.end()
    kickOutbox(id)
    throw err
  }
  // Made for others in an earlier round, maybe with another account
  dropSignIns(id)
  const view = await checkConnector(id).catch((err: unknown) => {
    wait?.end()
    throw err
  })
  if (!wait) return view
  const work: Promise<void> = (view.status === 'ok' ? signInOthers(id, opts, wait.signal) : Promise.resolve())
    .catch(() => undefined)
    .finally(() => {
      wait.end()
      dropUnclaimed(id)
      if (othersRunning.get(id) === work) othersRunning.delete(id)
      // Also without a sign-in it goes there now, and asks for one over there
      kickOutbox(id)
    })
  othersRunning.set(id, work)
  return getConnector(id)
}

const othersRunning = new Map<string, Promise<void>>()
/** Resolves when the sign-ins for the other computers are through, whatever became of them. */
export const otherSignIns = (id: string): Promise<void> => othersRunning.get(id) ?? Promise.resolve()

/** One sign-in for each computer the connector still has to reach, one after the other. */
async function signInOthers(id: string, opts: SignInOptions, signal: AbortSignal): Promise<void> {
  for (const d of queuedDevices(id)) {
    try {
      if ((await signInOther(id, d, opts, signal)) !== 'signedIn') return
    } catch {
      // Closed, refused, not offered: that computer asks for the sign-in itself, and so would the next one
      return
    }
  }
}

/** single = the provider only keeps one sign-in, and this computer has it. */
export type OtherSignIn = 'signedIn' | 'single' | 'failed'

async function signInOther(id: string, d: { id: string; name: string }, opts: SignInOptions, signal: AbortSignal): Promise<OtherSignIn> {
  // Withdrawn meanwhile, or the computer is no longer an own one
  const unwanted = () => signal.aborted || !queuedDevices(id).some((x) => x.id === d.id)
  if (unwanted()) return 'failed'
  const slot = signInSlot(d.id)
  const own = readSignIn(id)
  // Tokens that do not renew themselves can be used in two places
  if (own && !own.tokens.refresh_token) {
    writeSignIn(id, own, slot)
    doneAsking(id, d.id)
    return 'signedIn'
  }
  const { url } = connectorRow(id)
  if (isSingleSignIn(url)) {
    doneAsking(id, d.id)
    return 'single'
  }
  await authorize(id, opts, slot, t('{device} is signed in too. You can close this window.', { device: d.name }), signal)
  const survived = await bothWork(id, slot)
  // No longer wanted, but it has ended the one of this computer: then that one still takes it over, unless the user has signed out
  if (unwanted() && (survived !== 'second' || endedBySignOut(signal))) {
    writeSignIn(id, null, slot)
    return 'failed'
  }
  if (survived === 'both') {
    doneAsking(id, d.id)
    return 'signedIn'
  }
  // The provider only keeps the latest sign-in: then it has to be the one of this computer
  const latest = survived === 'second' ? readSignIn(id, slot) : null
  writeSignIn(id, null, slot)
  if (latest) {
    noteSingleSignIn(url)
    adoptSignIn(id, latest)
    // Made for other computers before, ended by this one as well
    for (const x of queuedDevices(id)) writeSignIn(id, null, signInSlot(x.id))
    await checkConnector(id)
  }
  doneAsking(id, d.id)
  getRepo().addEvent('connector.oauth', { connectorId: id, action: latest ? 'one_sign_in_only' : 'second_sign_in_failed' })
  return latest ? 'single' : 'failed'
}

/**
 * A sign-in for another computer while this one has long been signed in. Its own sign-in is only renewed, as always. Throws if it
 * was closed or refused; the connector then keeps waiting for it.
 */
export function signInForOther(id: string, d: { id: string; name: string }, opts: SignInOptions = {}): Promise<OtherSignIn> {
  stopConfirming(id)
  const wait = beginConfirming(id)
  const before = othersRunning.get(id)
  const work = (async (): Promise<OtherSignIn> => {
    await before
    // Only next to one that works: otherwise it would look afterwards as if the second had ended it
    if (!(await signInLives(id))) throw new Error(t('You are not signed in here any more. Please sign in here first.'))
    return signInOther(id, d, opts, wait.signal)
  })().finally(() => {
    wait.end()
    dropUnclaimed(id)
    if (othersRunning.get(id) === settled) othersRunning.delete(id)
    kickOutbox(id)
  })
  const settled: Promise<void> = work.then(() => undefined, () => undefined)
  othersRunning.set(id, settled)
  return work
}

/** Does this computer's sign-in still work, and can it be renewed? If nobody answers it counts as working. */
export async function signInLives(id: string): Promise<boolean> {
  if (readSignIn(id)?.tokens.refresh_token) await refreshConnectorToken(id).catch(() => undefined)
  return lives(id, '')
}

async function lives(id: string, slot: string): Promise<boolean> {
  const now = readSignIn(id, slot)
  return !!now && !(await tokenRejected(connectorRow(id).url, now.tokens.access_token))
}

/** Renews both in turn: some providers end an earlier sign-in with the next one, or with its renewal. */
async function bothWork(id: string, slot: string, again = true): Promise<'both' | 'first' | 'second' | 'unclear'> {
  const renew = async (s: string): Promise<boolean> => {
    if (!readSignIn(id, s)?.tokens.refresh_token) return true
    return refreshConnectorToken(id, s).then(() => true, () => false)
  }
  // Already over: trying to renew it could make a strict provider end the new one as well. Just expired is not over
  const expired = (readSignIn(id)?.tokens.expires_at ?? Infinity) <= Date.now()
  if (!expired && !(await lives(id, ''))) {
    await renew(slot)
    return (await lives(id, slot)) ? 'second' : 'unclear'
  }
  const firstRenewed = await renew('')
  const secondRenewed = await renew(slot)
  const firstAgain = firstRenewed && (await renew(''))
  // Renewing can also fail because nobody answers: only what is really gone counts as ended
  const second = await lives(id, slot)
  const first = await lives(id, '')
  if (first && second) {
    if (firstAgain && secondRenewed) return 'both'
    // Both are valid, only a renewal did not get through: look once more before giving the second one up
    if (!again) return 'unclear'
    await new Promise((r) => setTimeout(r, 1000))
    return bothWork(id, slot, false)
  }
  return second ? 'second' : first ? 'first' : 'unclear'
}

/** Does the server turn this token away? No answer is no refusal. */
async function tokenRejected(url: string, token: string): Promise<boolean> {
  const res = await initialize(url, fetch, { Authorization: `Bearer ${token}` }).catch(() => null)
  return res?.status === 401
}

/** Sign-in in the browser for one slot; throws with a text for the user. Errors only go into the state for this computer's own. */
async function authorize(id: string, opts: SignInOptions, slot: string, doneText: string, signal?: AbortSignal): Promise<void> {
  const r = connectorRow(id)
  if (r.transport !== 'http' || r.auth !== 'oauth') throw new Error(t('OAuth sign-in is only available for HTTP connectors with “Sign-in: OAuth”'))
  const meta = getAuthMeta(id)
  if (!meta.clientId && meta.clientMode === 'published' && !getClientMetadataUrl())
    throw new Error(t('No address is set for “Published identity” yet. Enter one in the connector under “OAuth client” or choose another type'))
  // Fixed redirect where it has to be registered at the provider (own client, published document)
  // (a shipped client is a desktop client, there every loopback port is allowed)
  const shipped = !meta.clientId && !!ownClient(id)
  const own = !!meta.clientId || (!shipped && meta.clientMode !== 'dynamic' && !!getClientMetadataUrl())
  const state = randomBytes(16).toString('base64url')
  let lb: Awaited<ReturnType<typeof startLoopback>>
  try {
    lb = await startLoopback(own ? OAUTH_FIXED_REDIRECT_PORT : 0, state, doneText)
  } catch (err) {
    if (own) throw new Error(t('Port {port} for the redirect is in use. Finish the other sign-in and try again', { port: OAUTH_FIXED_REDIRECT_PORT }))
    throw new Error(t('Could not start the redirect: {error}', { error: (err as Error).message.slice(0, 120) }))
  }
  // staged: old tokens stay valid until the new sign-in has succeeded
  const provider = new ConnectorOAuthProvider(id, lb.url, true, opts.open ?? defaultOpenUrl, true, state, slot)
  // Own client / published identity: never register (not even after an issuer change) – without
  // saveClientInformation the SDK aborts beforehand instead of creating an orphaned client at the new provider
  const fixed = provider.fixedClientId() ?? (meta.clientMode === 'published' ? '' : undefined)
  if (fixed !== undefined) (provider as { saveClientInformation?: unknown }).saveClientInformation = undefined
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    // Order per MCP authorization: first ask without a token; the 401 response names the protected resource
    // metadata (RFC 9728) and the required scope in WWW-Authenticate. If that is missing, auth() looks under /.well-known/.
    const challenge = await probeChallenge(r.url)
    const scope = googleScope(r.url)
    if (scope) challenge.scope = scope
    const first = await auth(provider, { serverUrl: r.url, ...challenge })
    if (first === 'REDIRECT') {
      const timeout = new Promise<never>((_, rej) => {
        timer = setTimeout(() => {
          const n = lb.rejectedCount()
          rej(new Error(n ? t('Sign-in not completed (5 min time limit). {count} redirect(s) with the wrong state rejected', { count: n }) : t('Sign-in not completed (5 min time limit)')))
        }, opts.timeoutMs ?? SIGN_IN_TIMEOUT_MS)
        // May already have been withdrawn while the provider was being asked
        const stop = () => rej(new Error(t('Sign-in not completed')))
        if (signal?.aborted) stop()
        else signal?.addEventListener('abort', stop, { once: true })
      })
      const cb = await Promise.race([lb.wait, timeout])
      if (cb.state !== provider.expectedState) throw new Error(t('Sign-in rejected: state does not match (possible forged request)'))
      const second = await auth(provider, { serverUrl: r.url, authorizationCode: cb.code, ...challenge })
      if (second !== 'AUTHORIZED') throw new Error(t('Sign-in not completed'))
    }
    // Also if withdrawn by now: the provider may just have ended the other one (signInOther)
    provider.commit()
    getRepo().addEvent('connector.oauth', { connectorId: id, name: r.name, action: slot ? 'signed_in_for_other' : 'signed_in' })
  } catch (err) {
    let msg = safeMessage(err, id)
    // Neither own client data nor a published identity, and the provider does not register itself: ask the user
    if (fixed !== undefined && /is bound to authorization server/i.test(msg))
      msg = meta.clientId
        ? t('Your own client ID is for a different authorization server, and the server now uses another one. Create a client ID with the new provider and enter it, or, if it is still valid there, sign out and sign in again.')
        : t('The published identity was bound to a different authorization server. Please sign in again')
    else if (meta.clientMode === 'published' && !meta.clientId && /must be saveable/i.test(msg))
      msg = t('The provider does not accept a published identity. Choose another type under “OAuth client”')
    else if (fixed === undefined && /does not support dynamic client registration/i.test(msg))
      msg = t('The provider does not support automatic registration. Enter your own client with a client ID under “Advanced settings → OAuth client”')
    if (!slot) setAuthMeta(id, { error: msg })
    throw new Error(msg)
  } finally {
    if (timer) clearTimeout(timer)
    lb.close()
  }
}

/** Error text without tokens/codes (in case a server mirrors them). */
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
      /* never mind */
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

/** Is the access token about to expire (or has it expired)? */
export function needsRefresh(id: string, marginMs = REFRESH_MARGIN_MS): boolean {
  const raw = getConnectorSecret(id, 'oauth', 'tokens')
  if (!raw) return false
  const t = JSON.parse(raw) as StoredTokens
  return typeof t.expires_at === 'number' && t.expires_at - Date.now() < marginMs && !!t.refresh_token
}

const refreshing = new Map<string, Promise<void>>()

/**
 * Refreshes a connector's token (without a browser). Throws NeedsSignInError if only a new sign-in helps.
 * At most one refresh runs per connector; further callers share it (a second refresh with the already
 * used refresh token would return invalid_grant and delete the sign-in).
 */
export function refreshConnectorToken(id: string, slot = ''): Promise<void> {
  const key = id + slot
  const cur = refreshing.get(key)
  if (cur) return cur
  const p = doRefresh(id, slot).finally(() => refreshing.delete(key))
  refreshing.set(key, p)
  return p
}

async function doRefresh(id: string, slot: string): Promise<void> {
  const r = connectorRow(id)
  if (r.auth !== 'oauth' || r.transport !== 'http') return
  // Non-interactive: redirect set (otherwise auth() tries client_credentials), but never open a browser
  const provider = new ConnectorOAuthProvider(id, 'http://127.0.0.1/unused', false, defaultOpenUrl, false, undefined, slot)
  const tokens = provider.tokens() as StoredTokens | undefined
  const rawClient = getConnectorSecret(id, 'oauth', `client${slot}`)
  const own = ownClient(id)
  // own client with its binding to the issuer, otherwise the stored one
  const client = own ? provider.clientInformation() : rawClient ? (JSON.parse(rawClient) as OAuthClientInformationMixed) : undefined
  // Without a refresh token or client data auth() would register anew → only a new sign-in helps
  if (!tokens?.refresh_token || !client) throw new NeedsSignInError()
  // The stored client applies to an earlier loopback address – irrelevant for refreshing
  provider.clientInformation = () => client
  // Never register anew in the background: if the server changed the issuer, only "Sign in again" helps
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
    if (!slot) setAuthMeta(id, { error: msg })
    throw err instanceof NeedsSignInError ? err : new Error(msg)
  }
}

/** Refresh all OAuth connectors whose tokens expire soon. Errors end up in the state (auth_meta.error), not in the log. */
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
