// Connectors: the user's own MCP servers (http URL or stdio command), apply to all harnesses.
// Configuration in hub_connectors, header/environment values separately and encrypted in hub_connector_secrets.
// Values are never logged and never passed to the UI (only "set" yes/no).
import { INBOX_PROJECT_ID } from '@shared/types'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { connectorHandoffNoteKey, connectorPinKey, type ConnectorClientMode, type ConnectorHandoffNote } from '@shared/api/hub'
import type { ConnectorAccountInput, ConnectorAuth, ConnectorInput, ConnectorOrigin, ConnectorOAuthState, ConnectorPick, ConnectorScope, ConnectorTool, ConnectorView, McpServerSpec, ProjectConnector, ThreadConnector } from '@shared/api/hub'
import { getRepo } from '../context'
import { newId, nowIso } from '../db/db'
import { setConnectorReadOnlyLookup } from '../permissions/levels'
import { closeBridgeSessions, closeThreadBridgeSessions } from './connector-bridge'
import { redact } from './redact'
import { explainStartError } from './connector-errors'
import { dropQueued, dropTwins, kickOutbox, pendingFor, stopConfirming } from './connector-outbox'
import { batchSsh } from './plugins'
import { childPathEnv } from '../harness/util'
import { accountConnectorName, cleanAccountLabel, connectorService } from '@shared/connector-accounts'
import { PRODUCT_NAME } from '@shared/brand'
import { t, tn } from '@shared/i18n'

type Row = Record<string, any>
type SecretKind = 'header' | 'env' | 'oauth' | 'client'
const db = () => getRepo().db
const CHECK_TIMEOUT_MS = 15_000
/** Local servers load their package on the first start (npx, uvx, docker). */
const CHECK_LOCAL_TIMEOUT_MS = 120_000
const RESERVED_NAMES = new Set(['leitstand'])

// ---------- Encryption (swappable; safeStorage in the main process, plaintext encoding in tests) ----------

export interface SecretCipher {
  encrypt(plain: string): string
  decrypt(stored: string): string
}

const testCipher: SecretCipher = {
  encrypt: (p) => 'plain:' + Buffer.from(p, 'utf8').toString('base64'),
  decrypt: (s) => {
    if (!s.startsWith('plain:')) throw new Error(t('Stored value is encrypted with a different key'))
    return Buffer.from(s.slice(6), 'base64').toString('utf8')
  }
}
let cipher: SecretCipher = testCipher

export function setSecretCipher(c: SecretCipher | null): void {
  cipher = c ?? testCipher
}

/** Current cipher (also for the response store of live artifacts, src/main/runtime/store.ts). */
export function secretCipher(): SecretCipher {
  return cipher
}

// ---------- Input validation (pure, testable) ----------

const NAME_RE = /^[a-z0-9_-]{1,40}$/
const HEADER_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/
/** Query parameters that look like secrets (compared in lowercase). */
const URL_SECRET_PARAMS = new Set(['token', 'api_key', 'apikey', 'key', 'access_token', 'secret', 'password', 'auth'])
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

export function validateConnector(input: ConnectorInput): void {
  const name = input.name?.trim() ?? ''
  if (!NAME_RE.test(name)) throw new Error(t('Name: only lowercase letters, digits, - and _ (at most 40 characters)'))
  if (RESERVED_NAMES.has(name)) throw new Error(t('The name “{name}” is reserved for {product}', { name, product: PRODUCT_NAME }))
  // "__" separates connector and tool in mcp__<connector>__<tool> (permissions)
  if (name.includes('__')) throw new Error(t('Name: please no double “__”'))
  if (input.transport === 'http' || input.transport === 'sse') {
    let u: URL
    try {
      u = new URL((input.url ?? '').trim())
    } catch {
      throw new Error(t('Please enter a valid URL, e.g. https://example.com/mcp'))
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(t('Only http and https URLs'))
    if (u.username || u.password) throw new Error(t('Please do not put credentials in the URL; enter them as a header'))
    // URLs end up unencrypted in the DB, the view and harness arguments → secrets belong in encrypted headers
    const secretParam = [...u.searchParams.keys()].find((k) => URL_SECRET_PARAMS.has(k.toLowerCase()))
    if (secretParam) throw new Error(t('The URL contains a secret (“{name}”). Please remove it from the URL and enter it as a header (e.g. Authorization)', { name: secretParam }))
    for (const h of input.headers ?? []) if (!HEADER_RE.test(h.key.trim())) throw new Error(t('Invalid header name “{name}”', { name: h.key }))
    // The limit of four headers only applies in the dialog (ConnectorsView): imports from CLIs and the catalog as well as existing data remain possible
    // With OAuth the sign-in sets the Authorization header – a custom one would overwrite it
    if (input.transport === 'http' && input.auth === 'oauth' && (input.headers ?? []).some((h) => h.key.trim().toLowerCase() === 'authorization'))
      throw new Error(t('With OAuth sign-in, no custom “Authorization” header: the sign-in sets it'))
    if (input.oauthClientMode !== undefined && !['auto', 'published', 'dynamic', 'own'].includes(input.oauthClientMode)) throw new Error(t('Unknown client type'))
    if (input.oauthClientMode === 'own' && input.auth === 'oauth' && !input.oauthClientId?.trim()) throw new Error(t('For your own client, please enter the client ID'))
  } else if (input.transport === 'stdio') {
    const cmd = (input.command ?? '').trim()
    if (!cmd || /[\r\n\0]/.test(cmd)) throw new Error(t('Please enter a command, e.g. npx'))
    if ((input.args ?? []).some((a) => typeof a !== 'string' || /[\0]/.test(a))) throw new Error(t('Invalid argument'))
    for (const e of input.env ?? []) if (!ENV_RE.test(e.key.trim())) throw new Error(t('Invalid variable name “{name}”', { name: e.key }))
  } else {
    throw new Error(t('Transport must be http, sse or stdio'))
  }
  const dup = (list: { key: string }[] | undefined, message: () => string) => {
    const keys = (list ?? []).map((x) => x.key.trim().toLowerCase())
    if (new Set(keys).size !== keys.length) throw new Error(message())
  }
  dup(input.headers, () => t('Header entered twice'))
  dup(input.env, () => t('Variable entered twice'))
}

/** Arguments from one line: spaces separate, "…" or '…' groups. */
export function splitArgs(line: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(line))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

// ---------- Storage ----------

function secretsOf(connectorId: string, kind: SecretKind): { key: string; value_enc: string }[] {
  return db().prepare('SELECT key, value_enc FROM hub_connector_secrets WHERE connector_id = ? AND kind = ? ORDER BY key').all(connectorId, kind) as {
    key: string
    value_enc: string
  }[]
}

// ---------- OAuth state (not secret, column auth_meta) ----------

/** Fixed redirect for an own client ID (must be registered at the provider). */
export const OAUTH_FIXED_REDIRECT_PORT = 33418
export const oauthFixedRedirectUrl = () => `http://127.0.0.1:${OAUTH_FIXED_REDIRECT_PORT}/callback`

export interface OAuthMeta {
  clientId?: string | null
  /** Origin of the client without an own client ID (auto/published/dynamic); with a client ID it is always "own". */
  clientMode?: ConnectorClientMode
  signedInAt?: string | null
  expiresAt?: string | null
  hasRefreshToken?: boolean
  issuer?: string | null
  error?: string | null
}

export function getAuthMeta(id: string): OAuthMeta {
  try {
    return JSON.parse((row(id).auth_meta as string) || '{}') as OAuthMeta
  } catch {
    return {}
  }
}

export function setAuthMeta(id: string, patch: OAuthMeta): void {
  const next = { ...getAuthMeta(id), ...patch }
  db().prepare('UPDATE hub_connectors SET auth_meta = ? WHERE id = ?').run(JSON.stringify(next), id)
}

function oauthState(r: Row): ConnectorOAuthState {
  let m: OAuthMeta = {}
  try {
    m = JSON.parse(r.auth_meta || '{}')
  } catch {
    /* empty */
  }
  const hasTokens = !!db().prepare("SELECT 1 FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'oauth' AND key = 'tokens'").get(r.id)
  return {
    signedIn: hasTokens,
    expiresAt: m.expiresAt ?? null,
    hasRefreshToken: !!m.hasRefreshToken,
    issuer: m.issuer ?? null,
    clientId: m.clientId ?? null,
    clientMode: m.clientId ? 'own' : (m.clientMode ?? 'auto'),
    hasClientSecret: !!m.clientId && !!db().prepare("SELECT 1 FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'client' AND key = 'secret'").get(r.id),
    redirectUrl: m.clientId ? oauthFixedRedirectUrl() : null,
    error: m.error ?? null
  }
}

/** An encrypted value (OAuth token, client data) – main process only. */
export function getConnectorSecret(id: string, kind: SecretKind, key: string): string | null {
  const r = db().prepare('SELECT value_enc FROM hub_connector_secrets WHERE connector_id = ? AND kind = ? AND key = ?').get(id, kind, key) as { value_enc: string } | undefined
  return r ? cipher.decrypt(r.value_enc) : null
}

export function setConnectorSecret(id: string, kind: SecretKind, key: string, value: string | null): void {
  if (value === null) {
    db().prepare('DELETE FROM hub_connector_secrets WHERE connector_id = ? AND kind = ? AND key = ?').run(id, kind, key)
    return
  }
  db()
    .prepare('INSERT INTO hub_connector_secrets (connector_id, kind, key, value_enc) VALUES (?, ?, ?, ?) ON CONFLICT(connector_id, kind, key) DO UPDATE SET value_enc = excluded.value_enc')
    .run(id, kind, key, cipher.encrypt(value))
}

/** Delete OAuth token and client data (sign out), also what was signed in for other computers and is still waiting. */
export function clearOAuth(id: string, keepClient = false): void {
  stopConfirming(id, true)
  db()
    .prepare(`DELETE FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'oauth'${keepClient ? " AND key <> 'client'" : ''}`)
    .run(id)
  setAuthMeta(id, { signedInAt: null, expiresAt: null, hasRefreshToken: false, error: null })
}

const jsonList = (v: unknown): string[] => {
  try {
    const x = JSON.parse(typeof v === 'string' && v ? v : '[]')
    return Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []
  } catch {
    return []
  }
}

/** Tools from the last check; older rows only store names. */
function toolInfoOf(r: Row): ConnectorTool[] {
  let raw: unknown[] = []
  try {
    raw = JSON.parse(r.tools || '[]')
  } catch {
    /* broken = none */
  }
  return raw.flatMap((t): ConnectorTool[] =>
    typeof t === 'string' ? [{ name: t, description: '', writes: false, destructive: false, tokens: 0 }] : t && typeof (t as ConnectorTool).name === 'string' ? [t as ConnectorTool] : []
  )
}

function handoffNote(id: string): ConnectorHandoffNote | null {
  return getRepo().getSetting<ConnectorHandoffNote | null>(connectorHandoffNoteKey(id), null)
}

/** Imported and not yet confirmed: the command/address comes from another device and has never run here. */
export function assertNoHandoffNote(id: string): void {
  const n = handoffNote(id)
  if (n) throw new Error(t('Connector was taken over from {from}. Review and approve it first', { from: n.from }))
}

function toView(r: Row): ConnectorView {
  const note = handoffNote(r.id)
  // Show imported names without a value as "empty" so editing already offers the fields
  const masked = (kind: SecretKind) => {
    const have = secretsOf(r.id, kind).map((s) => ({ key: s.key, hasValue: !!s.value_enc }))
    const named = (note ? (kind === 'header' ? note.headers : kind === 'env' ? note.env : []) : []).filter((k) => !have.some((h) => h.key === k))
    return [...have, ...named.map((key) => ({ key, hasValue: false }))]
  }
  const auth: ConnectorAuth = r.auth === 'oauth' ? 'oauth' : 'none'
  const scopes = db().prepare('SELECT project_id, mode FROM hub_connector_scopes WHERE connector_id = ?').all(r.id) as { project_id: string; mode: string }[]
  const scope: ConnectorScope = r.scope === 'only' ? 'only' : 'all'
  return {
    auth,
    ...(auth === 'oauth' ? { oauth: oauthState(r) } : {}),
    scope,
    onlyIn: scopes.filter((x) => x.mode === 'only').map((x) => x.project_id),
    offIn: scopes.filter((x) => x.mode === 'off').map((x) => x.project_id),
    handoffFrom: note?.from ?? null,
    handoffMasked: note?.masked ?? [],
    handoffComplete: !!note?.complete,
    pending: pendingFor(r.id, { status: r.status, signInMissing: auth === 'oauth' && !oauthState(r).signedIn }),
    ...(originOf(r.origin) ? { origin: originOf(r.origin) } : {}),
    id: r.id,
    name: r.name,
    account: r.account ?? '',
    service: r.service ?? '',
    transport: r.transport,
    url: r.url ?? null,
    command: r.command ?? null,
    args: JSON.parse(r.args || '[]') as string[],
    enabled: r.enabled === 1,
    headers: masked('header'),
    env: masked('env'),
    status: r.status,
    statusDetail: r.status_detail ?? null,
    tools: toolInfoOf(r).map((t) => t.name),
    toolInfo: toolInfoOf(r),
    disabledTools: jsonList(r.disabled_tools),
    offHarnesses: jsonList(r.off_harnesses),
    checkedAt: r.checked_at ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

function row(id: string): Row {
  const r = db().prepare('SELECT * FROM hub_connectors WHERE id = ?').get(id) as Row | undefined
  if (!r) throw new Error(t('Connector not found'))
  return r
}

export function connectorRow(id: string): Row {
  return row(id)
}

export function getConnector(id: string): ConnectorView {
  return toView(row(id))
}

export function listConnectors(): ConnectorView[] {
  return (db().prepare("SELECT * FROM hub_connectors ORDER BY CASE service WHEN '' THEN name ELSE service END, name").all() as Row[]).map(toView)
}

function writeSecrets(connectorId: string, kind: SecretKind, entries: { key: string; value?: string | null }[] | undefined): void {
  if (entries === undefined) return
  const existing = new Map(secretsOf(connectorId, kind).map((s) => [s.key, s.value_enc]))
  const keep = new Set<string>()
  for (const e of entries) {
    const key = e.key.trim()
    keep.add(key)
    if (typeof e.value === 'string' && e.value !== '') {
      db()
        .prepare('INSERT INTO hub_connector_secrets (connector_id, kind, key, value_enc) VALUES (?, ?, ?, ?) ON CONFLICT(connector_id, kind, key) DO UPDATE SET value_enc = excluded.value_enc')
        .run(connectorId, kind, key, cipher.encrypt(e.value))
    } else if (!existing.has(key)) {
      throw new Error(t('Value missing for “{key}”', { key }))
    }
  }
  for (const key of existing.keys()) {
    if (!keep.has(key)) db().prepare('DELETE FROM hub_connector_secrets WHERE connector_id = ? AND kind = ? AND key = ?').run(connectorId, kind, key)
  }
}

/** Read the stored origin (empty/broken = unknown). */
function originOf(raw: unknown): ConnectorOrigin | undefined {
  try {
    const o = JSON.parse(String(raw ?? '{}')) as Partial<ConnectorOrigin>
    if (!o.kind || !['registry', 'source', 'manual', 'import', 'device'].includes(o.kind)) return undefined
    return { kind: o.kind, ...(typeof o.label === 'string' && o.label ? { label: o.label.slice(0, 200) } : {}), verified: o.kind === 'registry' && o.verified === true }
  } catch {
    return undefined
  }
}

/**
 * Saves a connector. origin only from the main process (catalog, import); anything created via IPC counts as
 * "added by the user". When editing, the origin stays as it was.
 */
export function saveConnector(input: ConnectorInput, origin: ConnectorOrigin = { kind: 'manual', verified: false }, service?: string): ConnectorView {
  validateConnector(input)
  const name = input.name.trim()
  const ts = nowIso()
  const clash = db().prepare('SELECT id FROM hub_connectors WHERE name = ?').get(name) as Row | undefined
  if (clash && clash.id !== input.id) throw new Error(t('A connector “{name}” already exists', { name }))
  const before = input.id ? row(input.id) : null
  const account = input.account === undefined ? String(before?.account ?? '') : cleanAccountLabel(input.account)
  // The group keeps its name even if this connector is renamed or its siblings go away
  const group = service ?? (String(before?.service ?? '') || (account ? String(before?.name ?? name) : ''))
  if (account && group) assertAccountFree(group, account, input.id)
  const web = input.transport === 'http' || input.transport === 'sse'
  const url = web ? (input.url ?? '').trim() : null
  const command = input.transport === 'stdio' ? (input.command ?? '').trim() : null
  const args = input.transport === 'stdio' ? (input.args ?? []) : []
  const headers = web ? input.headers : []
  const env = input.transport === 'stdio' ? input.env : []
  let id = input.id
  const prev = id ? row(id) : null
  const auth: ConnectorAuth = input.transport !== 'http' ? 'none' : (input.auth ?? (prev?.auth as ConnectorAuth | undefined) ?? 'none')
  const clientId = input.oauthClientId === undefined ? undefined : input.oauthClientId?.trim() || null
  if (clientId && !/^[\x21-\x7e]{1,200}$/.test(clientId)) throw new Error(t('Invalid client ID'))
  const clientSecret = input.oauthClientSecret === undefined ? undefined : input.oauthClientSecret?.trim() || null
  if (clientSecret && !/^[\x21-\x7e]{1,500}$/.test(clientSecret)) throw new Error(t('Invalid client secret'))
  db().transaction(() => {
    if (id) {
      db()
        .prepare(
          `UPDATE hub_connectors SET name=?, transport=?, url=?, command=?, args=?, enabled=COALESCE(?, enabled), status='unknown', status_detail=NULL, tools='[]', checked_at=NULL, updated_at=? WHERE id=?`
        )
        .run(name, input.transport, url, command, JSON.stringify(args), input.enabled === undefined ? null : input.enabled ? 1 : 0, ts, id)
      // Address or command changed by the user: the registry no longer vouches for this server
      const was = prev ? originOf(prev.origin) : undefined
      if (was?.verified && prev && (prev.url !== url || prev.command !== command || prev.args !== JSON.stringify(args)))
        db().prepare('UPDATE hub_connectors SET origin = ? WHERE id = ?').run(JSON.stringify({ ...was, verified: false }), id)
    } else {
      id = newId('con')
      db()
        .prepare('INSERT INTO hub_connectors (id, name, transport, url, command, args, enabled, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, name, input.transport, url, command, JSON.stringify(args), input.enabled === false ? 0 : 1, JSON.stringify(origin), ts, ts)
    }
    db().prepare('UPDATE hub_connectors SET account = ?, service = ? WHERE id = ?').run(account, group, id)
    writeSecrets(id!, 'header', headers)
    writeSecrets(id!, 'env', env)
    // Whoever saves the connector here has seen the command and values: the import notice is done
    getRepo().deleteSetting(connectorHandoffNoteKey(id!))
    const prevMeta: OAuthMeta = prev ? JSON.parse(prev.auth_meta || '{}') : {}
    // Different URL, different client ID or OAuth off: old tokens/client data no longer fit
    const urlChanged = !!prev && prev.url !== url
    const mode = input.oauthClientMode === 'own' ? undefined : input.oauthClientMode
    const clientChanged =
      (clientId !== undefined && (prevMeta.clientId ?? null) !== clientId) || (mode !== undefined && !clientId && (prevMeta.clientMode ?? 'auto') !== mode)
    if (auth !== 'oauth' || urlChanged || clientChanged) {
      stopConfirming(id!, true)
      db().prepare("DELETE FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'oauth'").run(id!)
    }
    const nextMode = mode ?? prevMeta.clientMode
    const base: OAuthMeta = { clientId: clientId === undefined ? (prevMeta.clientId ?? null) : clientId, ...(nextMode && nextMode !== 'auto' ? { clientMode: nextMode } : {}) }
    const meta: OAuthMeta = auth !== 'oauth' ? {} : urlChanged || clientChanged ? base : { ...prevMeta, ...base, ...(nextMode === 'auto' ? { clientMode: undefined } : {}) }
    db().prepare('UPDATE hub_connectors SET auth = ?, auth_meta = ? WHERE id = ?').run(auth, JSON.stringify(meta), id!)
    // The client secret belongs to the own client ID: without it (or without OAuth) it is removed, otherwise only changed on request
    if (auth !== 'oauth' || !meta.clientId) setConnectorSecret(id!, 'client', 'secret', null)
    else if (clientSecret !== undefined) setConnectorSecret(id!, 'client', 'secret', clientSecret)
    else if (clientChanged) setConnectorSecret(id!, 'client', 'secret', null)
  })()
  getRepo().addEvent('connector.saved', { connectorId: id, name, transport: input.transport })
  // Running bridge sessions still work with the old values: end them, the harness reconnects
  closeBridgeSessions(id!)
  return getConnector(id!)
}

/** Two accounts of a service must not have the same name (neither the user nor the agent could tell them apart). */
function assertAccountFree(service: string, account: string, ownId?: string): void {
  const same = (db().prepare('SELECT id, name, service, account FROM hub_connectors').all() as Row[]).some(
    (r) => r.id !== ownId && connectorService(r as { name: string }) === service && String(r.account).toLowerCase() === account.toLowerCase()
  )
  if (same) throw new Error(t('There is already an account “{name}” for {service}', { name: account, service }))
}

/**
 * Another account of the same service: takes over server, client data, tool switches and scope, but never the sign-in.
 * Values left empty stay as in the existing connection; without OAuth at least one must differ, otherwise both
 * connections would silently use the same account.
 */
export function addConnectorAccount(input: ConnectorAccountInput): ConnectorView {
  const src = row(input.id)
  assertNoHandoffNote(src.id)
  const account = cleanAccountLabel(input.account)
  if (!account) throw new Error(t('Please give the account a name, e.g. Personal or Work'))
  const current = src.account || cleanAccountLabel(input.currentAccount)
  const service = connectorService(src as { name: string })
  if (current.toLowerCase() === account.toLowerCase()) throw new Error(t('There is already an account “{name}” for {service}', { name: account, service }))
  assertAccountFree(service, account)
  if (current) assertAccountFree(service, current, src.id)
  const view = toView(src)
  const kind: SecretKind = src.transport === 'stdio' ? 'env' : 'header'
  const old = decryptAll(src.id, kind)
  const given = new Map((input.values ?? []).filter((v) => typeof v.value === 'string' && v.value !== '').map((v) => [v.key, v.value as string]))
  const entries = Object.entries(old).map(([key, value]) => ({ key, value: given.get(key) ?? value }))
  const args = src.transport === 'stdio' ? (input.args ?? view.args) : []
  const differs = entries.some((e) => e.value !== old[e.key]) || JSON.stringify(args) !== JSON.stringify(view.args)
  if (view.auth !== 'oauth' && (entries.length || src.transport === 'stdio') && !differs)
    throw new Error(t('Please enter the credentials of the new account – otherwise both connections would use the same one'))
  const meta = getAuthMeta(src.id)
  const names = new Set((db().prepare('SELECT name FROM hub_connectors').all() as { name: string }[]).map((x) => x.name))
  return db().transaction(() => {
    db().prepare('UPDATE hub_connectors SET account = ?, service = ? WHERE id = ?').run(current, service, src.id)
    const added = saveConnector(
      {
        name: accountConnectorName(service, account, names),
        account,
        transport: src.transport,
        url: src.url,
        command: src.command,
        args,
        headers: kind === 'header' ? entries : [],
        env: kind === 'env' ? entries : [],
        auth: view.auth,
        // The client belongs to the app at the provider, not to the account: the same one works for every account
        ...(view.auth === 'oauth' ? { oauthClientMode: meta.clientId ? 'own' : (meta.clientMode ?? 'auto'), oauthClientId: meta.clientId ?? null, oauthClientSecret: getConnectorSecret(src.id, 'client', 'secret') } : {})
      },
      originOf(src.origin),
      service
    )
    // Tools the user switched off stay off for the new account too
    db().prepare('UPDATE hub_connectors SET disabled_tools = ?, off_harnesses = ?, scope = ? WHERE id = ?').run(src.disabled_tools, src.off_harnesses, src.scope, added.id)
    db().prepare('INSERT INTO hub_connector_scopes (connector_id, project_id, mode) SELECT ?, project_id, mode FROM hub_connector_scopes WHERE connector_id = ?').run(added.id, src.id)
    const pin = getRepo().getSetting<unknown>(connectorPinKey(src.id), null)
    if (pin) getRepo().setSetting(connectorPinKey(added.id), pin)
    return getConnector(added.id)
  })()
}

export function setConnectorEnabled(id: string, enabled: boolean): ConnectorView {
  row(id)
  if (enabled) assertNoHandoffNote(id)
  db().prepare('UPDATE hub_connectors SET enabled = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, nowIso(), id)
  if (!enabled) closeBridgeSessions(id)
  return getConnector(id)
}

/** Approve an imported connector (after confirmation with the full command in the UI). */
export function confirmConnectorHandoff(id: string): ConnectorView {
  row(id)
  getRepo().deleteSetting(connectorHandoffNoteKey(id))
  return getConnector(id)
}

export function deleteConnector(id: string): void {
  dropQueued(id)
  dropTwins(id)
  getRepo().deleteSetting(connectorHandoffNoteKey(id))
  getRepo().deleteSetting(connectorPinKey(id))
  db().prepare('DELETE FROM hub_connectors WHERE id = ?').run(id)
  closeBridgeSessions(id)
}

function decryptAll(connectorId: string, kind: SecretKind): Record<string, string> {
  const out: Record<string, string> = {}
  for (const s of secretsOf(connectorId, kind)) out[s.key] = cipher.decrypt(s.value_enc)
  return out
}

/** Decrypted headers or variables – main process only, never log them (connector-transfer.ts). */
export const connectorSecrets = (id: string, kind: 'header' | 'env'): Record<string, string> => decryptAll(id, kind)

/**
 * ${NAME} in an argument stands for an encrypted variable of this connector (some servers only take their key as an
 * argument). Replaced once, right before the start; everything else stays as written.
 */
export function startArgs(args: string[], env: Record<string, string>): string[] {
  return args.map((a) => a.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (all, name: string) => (Object.hasOwn(env, name) ? env[name] : all)))
}

/** Headers to the actual server: stored values plus the OAuth access token (an own Authorization takes precedence). */
function upstreamHeaders(r: Row): Record<string, string> {
  const headers = decryptAll(r.id, 'header')
  if (r.auth === 'oauth' && !Object.keys(headers).some((h) => h.toLowerCase() === 'authorization')) {
    const raw = getConnectorSecret(r.id, 'oauth', 'tokens')
    const tok = raw ? (JSON.parse(raw) as { access_token?: string; token_type?: string }) : null
    if (tok?.access_token) headers.Authorization = `Bearer ${tok.access_token}`
  }
  return headers
}

/** A connector's proxy address for a run (Leitstand's MCP endpoint with thread scope), see connector-proxy.ts. */
export type ConnectorProxy = (connectorId: string) => { url: string; token: string }

function specOf(r: Row, proxy?: ConnectorProxy, remote = false): McpServerSpec {
  const spec = connectionOf(r, proxy, remote)
  return r.account || r.service ? { ...spec, account: r.account, service: r.service } : spec
}

function connectionOf(r: Row, proxy?: ConnectorProxy, remote = false): McpServerSpec {
  // stdio and SSE run via Leitstand's bridge (connector-bridge.ts): the harness only sees the proxy address.
  // Exception: stdio for workplaces via ssh/docker still starts where the harness runs (files, localhost).
  if (proxy && (r.transport === 'sse' || (r.transport === 'stdio' && !remote))) {
    const p = proxy(r.id)
    return { name: r.name, transport: 'http', url: p.url, headers: { Authorization: `Bearer ${p.token}` } }
  }
  const spec: McpServerSpec = { name: r.name, transport: r.transport }
  if (r.transport === 'http' || r.transport === 'sse') {
    // Via the proxy the harness only sees Leitstand's thread token; headers and OAuth token stay in the main process
    if (proxy) {
      const p = proxy(r.id)
      spec.url = p.url
      spec.headers = { Authorization: `Bearer ${p.token}` }
      return spec
    }
    spec.url = r.url
    const headers = upstreamHeaders(r)
    if (Object.keys(headers).length) spec.headers = headers
  } else {
    spec.command = r.command
    const env = decryptAll(r.id, 'env')
    spec.args = startArgs(jsonList(r.args), env)
    if (Object.keys(env).length) spec.env = env
  }
  return spec
}

/**
 * Active connectors with decrypted values for the harness adapters (HarnessRunInput.extraMcp).
 * Connectors that cannot be decrypted are left out (without values in the log).
 */
export function getActiveConnectors(projectId?: string | null, proxy?: ConnectorProxy, ctx: { threadId?: string | null; harness?: string | null; draft?: boolean; remote?: boolean } = {}): McpServerSpec[] {
  const out: McpServerSpec[] = []
  const threadOff = ctx.threadId ? threadOffList(ctx.threadId) : ctx.draft && projectId ? draftOffList(projectId) : []
  for (const r of db().prepare("SELECT * FROM hub_connectors WHERE enabled = 1 ORDER BY CASE service WHEN '' THEN name ELSE service END, name").all() as Row[]) {
    if (projectId !== undefined && !activeIn(r, projectId)) continue
    if (ctx.harness && jsonList(r.off_harnesses).includes(ctx.harness)) continue
    if (threadOff.includes(r.id)) continue
    // Without a proxy (Leitstand's MCP server is not running) nobody could block switched-off HTTP tools: then leave them out entirely
    if (!proxy && r.transport === 'http' && jsonList(r.disabled_tools).length) continue
    // SSE only works via the bridge (the harness adapters do not know the old transport)
    if (!proxy && r.transport === 'sse') continue
    try {
      out.push(specOf(r, proxy, !!ctx.remote))
    } catch {
      console.error(`[connectors] "${r.name}" skipped: stored values cannot be decrypted`)
    }
  }
  return out
}

/**
 * Target of a proxy call: only active HTTP connectors that apply in the project. Values decrypted – use only in the
 * main process, never log them or pass them to a harness.
 */
export interface ConnectorUpstream {
  id: string
  name: string
  /** Account name given by the user, '' = none (goes into the tool descriptions). */
  account: string
  transport: 'http' | 'sse' | 'stdio'
  /** http/sse */
  url: string
  auth: ConnectorAuth
  headers: Record<string, string>
  /** stdio */
  command: string
  args: string[]
  env: Record<string, string>
}

export function connectorUpstream(id: string, projectId: string, threadId?: string | null): ConnectorUpstream | null {
  const r = db().prepare('SELECT * FROM hub_connectors WHERE id = ?').get(id) as Row | undefined
  if (!r || r.enabled !== 1 || !activeIn(r, projectId)) return null
  if (r.transport === 'stdio' ? !r.command : !r.url) return null
  // Deselected in the thread or excluded for its harness: even a process still running no longer gets through
  if (threadId) {
    if (threadOffList(threadId).includes(r.id)) return null
    const h = getRepo().getThread(threadId)?.harness
    if (h && jsonList(r.off_harnesses).includes(h)) return null
  }
  if (r.transport === 'stdio') {
    const env = decryptAll(r.id, 'env')
    return { id: r.id, name: r.name, account: r.account, transport: 'stdio', url: '', auth: 'none', headers: {}, command: r.command, args: startArgs(jsonList(r.args), env), env }
  }
  return { id: r.id, name: r.name, account: r.account, transport: r.transport === 'sse' ? 'sse' : 'http', url: r.url, auth: r.auth, headers: upstreamHeaders(r), command: '', args: [], env: {} }
}

// ---------- Scope: all projects or only specific ones ----------

function scopeMode(connectorId: string, projectId: string): string | null {
  const r = db().prepare('SELECT mode FROM hub_connector_scopes WHERE connector_id = ? AND project_id = ?').get(connectorId, projectId) as { mode: string } | undefined
  return r?.mode ?? null
}

/** Does the connector apply in this project? (independent of the global "active" switch) */
function activeIn(r: Row, projectId: string | null): boolean {
  if (!projectId) return r.scope !== 'only'
  const mode = scopeMode(r.id, projectId)
  return r.scope === 'only' ? mode === 'only' : mode !== 'off'
}

/** Set the scope: 'all' (everywhere, per-project switch-offs remain) or 'only' for the given projects. */
export function setConnectorScope(id: string, scope: ConnectorScope, projectIds: string[] = []): ConnectorView {
  row(id)
  const repo = getRepo()
  for (const p of projectIds) if (!repo.getProject(p)) throw new Error(t('Project not found'))
  db().transaction(() => {
    db().prepare('UPDATE hub_connectors SET scope = ?, updated_at = ? WHERE id = ?').run(scope, nowIso(), id)
    db().prepare("DELETE FROM hub_connector_scopes WHERE connector_id = ? AND mode = 'only'").run(id)
    if (scope === 'only') {
      const ins = db().prepare("INSERT OR REPLACE INTO hub_connector_scopes (connector_id, project_id, mode) VALUES (?, ?, 'only')")
      for (const p of new Set(projectIds)) ins.run(id, p)
    }
  })()
  return getConnector(id)
}

/** Switch on or off in a project – matching the connector's scope. */
export function setConnectorInProject(id: string, projectId: string, on: boolean): ConnectorView {
  const r = row(id)
  if (!getRepo().getProject(projectId)) throw new Error(t('Project not found'))
  const del = db().prepare('DELETE FROM hub_connector_scopes WHERE connector_id = ? AND project_id = ?')
  const put = db().prepare('INSERT OR REPLACE INTO hub_connector_scopes (connector_id, project_id, mode) VALUES (?, ?, ?)')
  if (r.scope === 'only') on ? put.run(id, projectId, 'only') : del.run(id, projectId)
  else on ? del.run(id, projectId) : put.run(id, projectId, 'off')
  db().prepare('UPDATE hub_connectors SET updated_at = ? WHERE id = ?').run(nowIso(), id)
  return getConnector(id)
}

// ---------- Tool switches, harnesses, threads ----------

export function setConnectorDisabledTools(id: string, tools: string[]): ConnectorView {
  row(id)
  const list = [...new Set(tools.filter((t) => typeof t === 'string' && t && !t.includes('__')))].sort()
  db().prepare('UPDATE hub_connectors SET disabled_tools = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(list), nowIso(), id)
  return getConnector(id)
}

export function setConnectorOffHarnesses(id: string, harnesses: string[]): ConnectorView {
  row(id)
  const list = [...new Set(harnesses.filter((h) => /^[a-z0-9-]{1,40}$/.test(h)))].sort()
  db().prepare('UPDATE hub_connectors SET off_harnesses = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(list), nowIso(), id)
  // Affected threads get 404 from now on; end their processes right away (the others simply reconnect)
  if (list.length) closeBridgeSessions(id)
  return getConnector(id)
}

/**
 * Switched-off tools of local (stdio) connectors active in the project, as permission keys
 * mcp__<connector>__<tool>: for workplaces via ssh/docker (and without a Leitstand endpoint) they do not run via the
 * bridge, so the harness has to block them; via the bridge the proxy blocks them additionally.
 * The proxy blocks HTTP connectors itself – so "Free" stays without prompts where no local one is affected.
 */
export function disabledToolKeys(projectId: string): string[] {
  const out: string[] = []
  for (const r of db().prepare("SELECT * FROM hub_connectors WHERE enabled = 1 AND transport != 'http' AND disabled_tools != '[]'").all() as Row[]) {
    if (!activeIn(r, projectId)) continue
    for (const t of jsonList(r.disabled_tools)) out.push(`mcp__${r.name}__${t}`)
  }
  return out
}

export function connectorDisabledTools(id: string): string[] {
  const r = db().prepare('SELECT disabled_tools FROM hub_connectors WHERE id = ?').get(id) as Row | undefined
  return r ? jsonList(r.disabled_tools) : []
}

// Like threads.fallback.<id>; deliberately does not move along with the handover (connectors are device setup)
const threadKey = (threadId: string) => `threads.connectorsOff.${threadId}`
function threadOffList(threadId: string): string[] {
  return getRepo().getSetting<string[]>(threadKey(threadId), [])
}
// Draft on the start page (per project); passes into the new thread on start
const draftKey = (projectId: string) => `drafts.connectorsOff.${projectId}`
function draftOffList(projectId: string): string[] {
  return getRepo().getSetting<string[]>(draftKey(projectId), [])
}
/** Carry the draft's deselection over into the new thread and clear the draft. */
export function adoptDraftConnectors(projectId: string, threadId: string): void {
  const off = draftOffList(projectId)
  if (!off.length) return
  getRepo().setSetting(threadKey(threadId), off)
  getRepo().setSetting(draftKey(projectId), [])
}

// Coordinator: deliberately switched on explicitly (it got none before), only web connectors via the proxy and there only
// read-only tools – the coordinator stays read-only.
const coordinatorKey = (projectId: string) => `projects.coordinatorConnectors.${projectId}`
function coordinatorOnList(projectId: string): string[] {
  return getRepo().getSetting<string[]>(coordinatorKey(projectId), [])
}
/** Harnesses whose coordinator run accepts connectors (the others have their own approval rules for the coordinator). */
export const COORDINATOR_CONNECTOR_HARNESSES = ['claude-code', 'codex']
/**
 * For the permission level "Free in the working folder": only tools the server explicitly reported as
 * read-only in the last check (readOnlyHint). Old entries without details do not count, switched-off ones neither.
 */
setConnectorReadOnlyLookup((server, tool) => {
  const r = db().prepare('SELECT * FROM hub_connectors WHERE name = ? AND enabled = 1').get(server) as Row | undefined
  if (!r || jsonList(r.disabled_tools).includes(tool)) return false
  let raw: unknown
  try {
    raw = JSON.parse(r.tools || '[]')
  } catch {
    return false
  }
  return Array.isArray(raw) && raw.some((t) => t && typeof t === 'object' && (t as ConnectorTool).name === tool && (t as ConnectorTool).writes === false)
})

const readOnlyTools = (r: Row): string[] => {
  const disabled = new Set(jsonList(r.disabled_tools))
  return toolInfoOf(r)
    .filter((t) => !t.writes && !disabled.has(t.name))
    .map((t) => t.name)
}

function pickRows(projectId: string): Row[] {
  return (db().prepare("SELECT * FROM hub_connectors WHERE enabled = 1 ORDER BY CASE service WHEN '' THEN name ELSE service END, name").all() as Row[]).filter((r) => activeIn(r, projectId))
}

/** Connectors for the plus menu: active in the project; unavailable ones with a reason. */
export function connectorsForPick(pick: ConnectorPick): ThreadConnector[] {
  const summary = (r: Row, toolNames: string[]) => {
    const names = new Set(toolNames)
    const tools = toolInfoOf(r).filter((x) => names.has(x.name))
    return { tokens: tools.reduce((n, x) => n + x.tokens, 0), tools: tools.length }
  }
  const usable = (r: Row) => toolInfoOf(r).map((t) => t.name).filter((n) => !jsonList(r.disabled_tools).includes(n))
  const broken = (r: Row) => (r.status === 'error' ? t('Not working. Check under Connectors') : null)
  if (pick.kind === 'coordinator') {
    const harness = coordinatorHarness(pick.projectId)
    const on = coordinatorOnList(pick.projectId)
    return pickRows(pick.projectId).map((r) => ({
      id: r.id,
      name: r.name,
      account: r.account,
      service: r.service,
      on: on.includes(r.id),
      unavailable:
        r.transport !== 'http'
          ? t('Only web connectors in the coordinator')
          : harness && !COORDINATOR_CONNECTOR_HARNESSES.includes(harness)
            ? t('In the coordinator only with Claude Code or Codex')
            : harness && jsonList(r.off_harnesses).includes(harness)
              ? t('Turned off for this harness')
              : readOnlyTools(r).length === 0
                ? t('No read-only tools (the coordinator changes nothing)')
                : broken(r),
      ...summary(r, readOnlyTools(r))
    }))
  }
  const th = pick.kind === 'thread' ? getRepo().getThread(pick.threadId) : null
  if (pick.kind === 'thread' && !th) throw new Error(t('Thread not found'))
  const projectId = th ? th.projectId : (pick as { projectId: string }).projectId
  const harness = th ? th.harness : pick.kind === 'draft' ? (pick.harness ?? null) : null
  const off = th ? threadOffList(th.id) : draftOffList(projectId)
  return pickRows(projectId).map((r) => ({
    id: r.id,
    name: r.name,
    account: r.account,
    service: r.service,
    on: !off.includes(r.id),
    unavailable: harness && jsonList(r.off_harnesses).includes(harness) ? t('Turned off for this harness') : broken(r),
    ...summary(r, usable(r))
  }))
}

export function setConnectorInPick(pick: ConnectorPick, id: string, on: boolean): ThreadConnector[] {
  row(id)
  const toggle = (list: string[]) => {
    const s = new Set(list)
    if (on) s.add(id)
    else s.delete(id)
    return [...s]
  }
  const toggleOff = (list: string[]) => {
    const s = new Set(list)
    if (on) s.delete(id)
    else s.add(id)
    return [...s]
  }
  if (pick.kind === 'thread') {
    if (!getRepo().getThread(pick.threadId)) throw new Error(t('Thread not found'))
    getRepo().setSetting(threadKey(pick.threadId), toggleOff(threadOffList(pick.threadId)))
    // Deselected: end this thread's running process right away (not only after the idle time)
    if (!on) closeThreadBridgeSessions(id, pick.threadId)
  } else if (pick.kind === 'draft') {
    // The inbox only exists after the first chat without a project – the selection already applies anyway
    if (!getRepo().getProject(pick.projectId) && pick.projectId !== INBOX_PROJECT_ID) throw new Error(t('Project not found'))
    getRepo().setSetting(draftKey(pick.projectId), toggleOff(draftOffList(pick.projectId)))
  } else {
    if (!getRepo().getProject(pick.projectId)) throw new Error(t('Project not found'))
    getRepo().setSetting(coordinatorKey(pick.projectId), toggle(coordinatorOnList(pick.projectId)))
  }
  return connectorsForPick(pick)
}

// The coordinator's harness: comes from its choice; here only for display, coordinatorConnectors does the check.
let coordinatorHarness: (projectId: string) => string | null = () => null
export function setCoordinatorHarnessResolver(fn: (projectId: string) => string | null): void {
  coordinatorHarness = fn
}

/** Connectors for a coordinator turn: switched on, web, only via the proxy. */
export function coordinatorConnectors(projectId: string, harness: string, proxy: ConnectorProxy): McpServerSpec[] {
  if (!COORDINATOR_CONNECTOR_HARNESSES.includes(harness)) return []
  const on = coordinatorOnList(projectId)
  return pickRows(projectId)
    .filter((r) => on.includes(r.id) && r.transport === 'http' && r.url && !jsonList(r.off_harnesses).includes(harness) && readOnlyTools(r).length > 0)
    .map((r) => specOf(r, proxy))
}

/** For the proxy in coordinator scope: switched on? And which tools (read-only only) are allowed? */
export function coordinatorConnectorTools(id: string, projectId: string): Set<string> | null {
  if (!coordinatorOnList(projectId).includes(id)) return null
  const r = db().prepare('SELECT * FROM hub_connectors WHERE id = ?').get(id) as Row | undefined
  if (!r) return null
  // Check the coordinator's harness live (even a process still running no longer gets through after switching off)
  const h = coordinatorHarness(projectId)
  if (h && (!COORDINATOR_CONNECTOR_HARNESSES.includes(h) || jsonList(r.off_harnesses).includes(h))) return null
  return new Set(readOnlyTools(r))
}

/** All connectors with "applies here?" for a project (also "No project"). */
export function connectorsForProject(projectId: string): ProjectConnector[] {
  return (db().prepare("SELECT * FROM hub_connectors ORDER BY CASE service WHEN '' THEN name ELSE service END, name").all() as Row[]).map((r) => ({ connector: toView(r), inProject: activeIn(r, projectId) }))
}

// ---------- Status check ----------

export { redact } from './redact'

/** Packages straight from a Git repo: use the user's SSH agent, but never wait for a password nobody can enter. */
function gitEnv(args: string[]): Record<string, string> {
  if (!args.some((a) => /^(git\+|github:)/.test(a))) return {}
  const agent = process.env.SSH_AUTH_SOCK
  return { GIT_TERMINAL_PROMPT: '0', ...batchSsh(), ...(agent ? { SSH_AUTH_SOCK: agent } : {}) }
}

/** Connection to an MCP server (check and bridge). stdio starts in the folder `cwd` if given. */
export function transportFor(spec: McpServerSpec, stderrTail: { text: string }, cwd?: string): Transport {
  if (spec.transport === 'http') {
    return new StreamableHTTPClientTransport(new URL(spec.url!), { requestInit: { headers: spec.headers ?? {} } })
  }
  if (spec.transport === 'sse') {
    const headers = spec.headers ?? {}
    // Headers for all requests: event stream (GET) and messages (POST)
    return new SSEClientTransport(new URL(spec.url!), {
      fetch: (u, init) => fetch(u, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers).entries()), ...headers } })
    })
  }
  const t = new StdioClientTransport({
    command: spec.command!,
    args: spec.args ?? [],
    // PATH like for harnesses: started from the Finder, npx, uvx or docker would otherwise not be found
    env: { ...getDefaultEnvironment(), PATH: childPathEnv(), ...gitEnv(spec.args ?? []), ...(spec.env ?? {}) },
    stderr: 'pipe',
    ...(cwd ? { cwd } : {})
  })
  // Keep only the last lines for the error message, nothing in the log
  t.stderr?.on('data', (d: Buffer) => {
    stderrTail.text = (stderrTail.text + d.toString('utf8')).slice(-800)
  })
  return t
}

/** Connects to an MCP server (initialize + tools/list) and disconnects again. Returns the tool names. */
export async function probeMcpServer(spec: McpServerSpec, timeoutMs = CHECK_TIMEOUT_MS): Promise<string[]> {
  return (await probeMcpTools(spec, timeoutMs)).map((t) => t.name)
}

/** A server's tools with a write flag (MCP annotations) and estimated context cost. */
export async function probeMcpTools(spec: McpServerSpec, timeoutMs = CHECK_TIMEOUT_MS): Promise<ConnectorTool[]> {
  const secrets = [...Object.values(spec.headers ?? {}), ...Object.values(spec.env ?? {})]
  const stderrTail = { text: '' }
  const transport = transportFor(spec, stderrTail)
  const client = new Client({ name: 'leitstand-connector-check', version: '1.0.0' })
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const work = (async () => {
      await client.connect(transport)
      const res = await client.listTools()
      return res.tools.map((t) => ({
        name: t.name,
        description: (t.description ?? '').slice(0, 400),
        // Without details a tool counts as writing (MCP: readOnlyHint missing = may change)
        writes: t.annotations?.readOnlyHint !== true,
        // Only when explicitly specified (otherwise per the specification every writing tool would be "destructive")
        destructive: t.annotations?.readOnlyHint !== true && t.annotations?.destructiveHint === true,
        tokens: Math.ceil(JSON.stringify({ name: t.name, description: t.description, inputSchema: t.inputSchema }).length / 4)
      }))
    })()
    const timeout = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new Error(t('No response after {seconds} s', { seconds: Math.round(timeoutMs / 1000) }))), timeoutMs)
    })
    return await Promise.race([work, timeout])
  } catch (err) {
    const base = err instanceof Error ? err.message : String(err)
    const tail = stderrTail.text.trim().split('\n').slice(-3).join(' | ')
    throw new Error(redact(tail ? `${base} (${tail})` : base, secrets))
  } finally {
    if (timer) clearTimeout(timer)
    await client.close().catch(() => undefined)
  }
}

/** Checks a connector and stores the result. "Reconnect" is the same call. */
export async function checkConnector(id: string): Promise<ConnectorView> {
  const r = row(id)
  assertNoHandoffNote(id)
  let status: 'ok' | 'error' = 'ok'
  let detail: string | null = null
  let tools: ConnectorTool[] = []
  try {
    tools = await probeMcpTools(specOf(r), r.transport === 'stdio' ? CHECK_LOCAL_TIMEOUT_MS : CHECK_TIMEOUT_MS)
    detail = tn(tools.length, '{count} tool', '{count} tools')
  } catch (err) {
    status = 'error'
    detail = (err instanceof Error ? err.message : String(err)).slice(0, 500)
    if (r.transport === 'stdio') detail = explainStartError(r.command, detail)
    // 401 for HTTP: hint at the sign-in
    if (r.transport !== 'stdio' && /\b401\b|unauthori[sz]ed|invalid_token/i.test(detail)) {
      const signedIn = r.auth === 'oauth' && !!db().prepare("SELECT 1 FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'oauth' AND key = 'tokens'").get(id)
      detail =
        r.auth === 'oauth'
          ? signedIn
            ? t('Sign-in expired or rejected. Please sign in again ({detail})', { detail: detail.slice(0, 200) })
            : t('Not signed in. Click “Sign in”')
          : r.transport === 'sse'
            ? t('The server requires authentication (401). Enter a header (e.g. Authorization)')
            : t('The server requires authentication (401). Enter a header or choose “Sign-in: OAuth”')
    }
  }
  db().prepare('UPDATE hub_connectors SET status = ?, status_detail = ?, tools = ?, checked_at = ? WHERE id = ?').run(status, detail, JSON.stringify(tools), nowIso(), id)
  if (status === 'ok') kickOutbox(id)
  return getConnector(id)
}
