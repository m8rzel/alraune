// Connectors: eigene MCP-Server des Nutzers (http-URL oder stdio-Befehl), gelten für alle Harnesses.
// Konfiguration in hub_connectors, Werte von Kopfzeilen/Umgebung getrennt und verschlüsselt in hub_connector_secrets.
// Werte werden nie geloggt und nie an die Oberfläche gegeben (nur „gesetzt“ ja/nein).
import { INBOX_PROJECT_ID } from '@shared/types'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { connectorHandoffNoteKey, type ConnectorClientMode, type ConnectorHandoffNote } from '@shared/api/hub'
import type { ConnectorAuth, ConnectorInput, ConnectorOrigin, ConnectorOAuthState, ConnectorPick, ConnectorScope, ConnectorTool, ConnectorView, McpServerSpec, ProjectConnector, ThreadConnector } from '@shared/api/hub'
import { getRepo } from '../context'
import { newId, nowIso } from '../db/db'
import { setConnectorReadOnlyLookup } from '../permissions/levels'
import { closeBridgeSessions, closeThreadBridgeSessions } from './connector-bridge'
import { redact } from './redact'
import { PRODUCT_NAME } from '@shared/brand'
import { t, tn } from '@shared/i18n'

type Row = Record<string, any>
type SecretKind = 'header' | 'env' | 'oauth' | 'client'
const db = () => getRepo().db
const CHECK_TIMEOUT_MS = 15_000
const RESERVED_NAMES = new Set(['leitstand'])

// ---------- Verschlüsselung (austauschbar; im Hauptprozess safeStorage, in Tests Klartext-Kodierung) ----------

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

/** Aktueller Cipher (auch für den Antwort-Speicher der Live-Artefakte, src/main/runtime/store.ts). */
export function secretCipher(): SecretCipher {
  return cipher
}

// ---------- Prüfung der Eingaben (rein, testbar) ----------

const NAME_RE = /^[a-z0-9_-]{1,40}$/
const HEADER_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/
/** Query-Parameter, die nach Geheimnis aussehen (Vergleich in Kleinbuchstaben). */
const URL_SECRET_PARAMS = new Set(['token', 'api_key', 'apikey', 'key', 'access_token', 'secret', 'password', 'auth'])
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

export function validateConnector(input: ConnectorInput): void {
  const name = input.name?.trim() ?? ''
  if (!NAME_RE.test(name)) throw new Error(t('Name: only lowercase letters, digits, - and _ (at most 40 characters)'))
  if (RESERVED_NAMES.has(name)) throw new Error(t('The name “{name}” is reserved for {product}', { name, product: PRODUCT_NAME }))
  // „__“ trennt in mcp__<connector>__<werkzeug> Connector und Werkzeug (Rechte)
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
    // URLs landen unverschlüsselt in DB, Ansicht und Harness-Argumenten → Geheimnisse gehören in verschlüsselte Kopfzeilen
    const secretParam = [...u.searchParams.keys()].find((k) => URL_SECRET_PARAMS.has(k.toLowerCase()))
    if (secretParam) throw new Error(t('The URL contains a secret (“{name}”). Please remove it from the URL and enter it as a header (e.g. Authorization)', { name: secretParam }))
    for (const h of input.headers ?? []) if (!HEADER_RE.test(h.key.trim())) throw new Error(t('Invalid header name “{name}”', { name: h.key }))
    // Grenze von vier Kopfzeilen gilt nur im Dialog (ConnectorsView): Importe aus CLIs und Katalog sowie Bestand bleiben möglich
    // Mit OAuth setzt die Anmeldung den Authorization-Kopf – ein eigener würde ihn überschreiben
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

/** Argumente aus einer Zeile: Leerzeichen trennen, "…" oder '…' fasst zusammen. */
export function splitArgs(line: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(line))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

// ---------- Speicher ----------

function secretsOf(connectorId: string, kind: SecretKind): { key: string; value_enc: string }[] {
  return db().prepare('SELECT key, value_enc FROM hub_connector_secrets WHERE connector_id = ? AND kind = ? ORDER BY key').all(connectorId, kind) as {
    key: string
    value_enc: string
  }[]
}

// ---------- OAuth-Zustand (nicht geheim, Spalte auth_meta) ----------

/** Feste Weiterleitung für eine eigene Client-ID (muss beim Anbieter eingetragen werden). */
export const OAUTH_FIXED_REDIRECT_PORT = 33418
export const oauthFixedRedirectUrl = () => `http://127.0.0.1:${OAUTH_FIXED_REDIRECT_PORT}/callback`

export interface OAuthMeta {
  clientId?: string | null
  /** Herkunft des Clients ohne eigene Client-ID (auto/published/dynamic); mit Client-ID gilt immer „own“. */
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
    /* leer */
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

/** Ein verschlüsselter Wert (OAuth-Token, Client-Daten) – nur im Hauptprozess. */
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

/** OAuth-Token und Client-Daten löschen (Abmelden). */
export function clearOAuth(id: string, keepClient = false): void {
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

/** Werkzeuge der letzten Prüfung; ältere Zeilen speichern nur Namen. */
function toolInfoOf(r: Row): ConnectorTool[] {
  let raw: unknown[] = []
  try {
    raw = JSON.parse(r.tools || '[]')
  } catch {
    /* kaputt = keine */
  }
  return raw.flatMap((t): ConnectorTool[] =>
    typeof t === 'string' ? [{ name: t, description: '', writes: false, destructive: false, tokens: 0 }] : t && typeof (t as ConnectorTool).name === 'string' ? [t as ConnectorTool] : []
  )
}

function handoffNote(id: string): ConnectorHandoffNote | null {
  return getRepo().getSetting<ConnectorHandoffNote | null>(connectorHandoffNoteKey(id), null)
}

/** Übernommen und noch nicht bestätigt: Befehl/Adresse kommt von einem anderen Gerät und lief hier noch nie. */
export function assertNoHandoffNote(id: string): void {
  const n = handoffNote(id)
  if (n) throw new Error(t('Connector was taken over from {from}. Review and approve it first', { from: n.from }))
}

function toView(r: Row): ConnectorView {
  const note = handoffNote(r.id)
  // Übernommene Namen ohne Wert als „leer“ zeigen, damit das Bearbeiten die Felder schon anbietet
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
    ...(originOf(r.origin) ? { origin: originOf(r.origin) } : {}),
    id: r.id,
    name: r.name,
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
  return (db().prepare('SELECT * FROM hub_connectors ORDER BY name').all() as Row[]).map(toView)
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

/** Gespeicherte Herkunft lesen (leer/kaputt = unbekannt). */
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
 * Speichert einen Connector. origin nur aus dem Hauptprozess (Katalog, Übernahme); über IPC Angelegtes gilt als
 * „selbst hinzugefügt“. Beim Bearbeiten bleibt die Herkunft, wie sie war.
 */
export function saveConnector(input: ConnectorInput, origin: ConnectorOrigin = { kind: 'manual', verified: false }): ConnectorView {
  validateConnector(input)
  const name = input.name.trim()
  const ts = nowIso()
  const clash = db().prepare('SELECT id FROM hub_connectors WHERE name = ?').get(name) as Row | undefined
  if (clash && clash.id !== input.id) throw new Error(t('A connector “{name}” already exists', { name }))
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
      // Selbst geänderte Adresse oder Befehl: für diesen Server bürgt die Registry nicht mehr
      const was = prev ? originOf(prev.origin) : undefined
      if (was?.verified && prev && (prev.url !== url || prev.command !== command || prev.args !== JSON.stringify(args)))
        db().prepare('UPDATE hub_connectors SET origin = ? WHERE id = ?').run(JSON.stringify({ ...was, verified: false }), id)
    } else {
      id = newId('con')
      db()
        .prepare('INSERT INTO hub_connectors (id, name, transport, url, command, args, enabled, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, name, input.transport, url, command, JSON.stringify(args), input.enabled === false ? 0 : 1, JSON.stringify(origin), ts, ts)
    }
    writeSecrets(id!, 'header', headers)
    writeSecrets(id!, 'env', env)
    // Wer den Connector hier speichert, hat Befehl und Werte gesehen: Übernahme-Hinweis erledigt
    getRepo().deleteSetting(connectorHandoffNoteKey(id!))
    const prevMeta: OAuthMeta = prev ? JSON.parse(prev.auth_meta || '{}') : {}
    // Andere URL, andere Client-ID oder OAuth aus: alte Token/Client-Daten passen nicht mehr
    const urlChanged = !!prev && prev.url !== url
    const mode = input.oauthClientMode === 'own' ? undefined : input.oauthClientMode
    const clientChanged =
      (clientId !== undefined && (prevMeta.clientId ?? null) !== clientId) || (mode !== undefined && !clientId && (prevMeta.clientMode ?? 'auto') !== mode)
    if (auth !== 'oauth' || urlChanged) db().prepare("DELETE FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'oauth'").run(id!)
    else if (clientChanged) db().prepare("DELETE FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'oauth'").run(id!)
    const nextMode = mode ?? prevMeta.clientMode
    const base: OAuthMeta = { clientId: clientId === undefined ? (prevMeta.clientId ?? null) : clientId, ...(nextMode && nextMode !== 'auto' ? { clientMode: nextMode } : {}) }
    const meta: OAuthMeta = auth !== 'oauth' ? {} : urlChanged || clientChanged ? base : { ...prevMeta, ...base, ...(nextMode === 'auto' ? { clientMode: undefined } : {}) }
    db().prepare('UPDATE hub_connectors SET auth = ?, auth_meta = ? WHERE id = ?').run(auth, JSON.stringify(meta), id!)
    // Client-Secret gehört zur eigenen Client-ID: ohne sie (oder ohne OAuth) weg, sonst nur auf Wunsch ändern
    if (auth !== 'oauth' || !meta.clientId) setConnectorSecret(id!, 'client', 'secret', null)
    else if (clientSecret !== undefined) setConnectorSecret(id!, 'client', 'secret', clientSecret)
    else if (clientChanged) setConnectorSecret(id!, 'client', 'secret', null)
  })()
  getRepo().addEvent('connector.saved', { connectorId: id, name, transport: input.transport })
  // Laufende Brücken-Sitzungen arbeiten noch mit den alten Werten: beenden, die Harness verbindet sich neu
  closeBridgeSessions(id!)
  return getConnector(id!)
}

export function setConnectorEnabled(id: string, enabled: boolean): ConnectorView {
  row(id)
  if (enabled) assertNoHandoffNote(id)
  db().prepare('UPDATE hub_connectors SET enabled = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, nowIso(), id)
  if (!enabled) closeBridgeSessions(id)
  return getConnector(id)
}

/** Übernommenen Connector freigeben (nach Bestätigung mit vollem Befehl in der Oberfläche). */
export function confirmConnectorHandoff(id: string): ConnectorView {
  row(id)
  getRepo().deleteSetting(connectorHandoffNoteKey(id))
  return getConnector(id)
}

export function deleteConnector(id: string): void {
  getRepo().deleteSetting(connectorHandoffNoteKey(id))
  db().prepare('DELETE FROM hub_connectors WHERE id = ?').run(id)
  closeBridgeSessions(id)
}

function decryptAll(connectorId: string, kind: SecretKind): Record<string, string> {
  const out: Record<string, string> = {}
  for (const s of secretsOf(connectorId, kind)) out[s.key] = cipher.decrypt(s.value_enc)
  return out
}

/** Kopfzeilen zum eigentlichen Server: gespeicherte Werte plus OAuth-Zugriffstoken (eigene Authorization geht vor). */
function upstreamHeaders(r: Row): Record<string, string> {
  const headers = decryptAll(r.id, 'header')
  if (r.auth === 'oauth' && !Object.keys(headers).some((h) => h.toLowerCase() === 'authorization')) {
    const raw = getConnectorSecret(r.id, 'oauth', 'tokens')
    const tok = raw ? (JSON.parse(raw) as { access_token?: string; token_type?: string }) : null
    if (tok?.access_token) headers.Authorization = `Bearer ${tok.access_token}`
  }
  return headers
}

/** Proxy-Adresse eines Connectors für einen Lauf (Leitstands MCP-Endpunkt mit Thread-Bezug), siehe connector-proxy.ts. */
export type ConnectorProxy = (connectorId: string) => { url: string; token: string }

function specOf(r: Row, proxy?: ConnectorProxy, remote = false): McpServerSpec {
  // stdio und SSE laufen über Leitstands Brücke (connector-bridge.ts): die Harness sieht nur die Proxy-Adresse.
  // Ausnahme: stdio bei Arbeitsorten über ssh/docker startet weiter dort, wo die Harness läuft (Dateien, localhost).
  if (proxy && (r.transport === 'sse' || (r.transport === 'stdio' && !remote))) {
    const p = proxy(r.id)
    return { name: r.name, transport: 'http', url: p.url, headers: { Authorization: `Bearer ${p.token}` } }
  }
  const spec: McpServerSpec = { name: r.name, transport: r.transport }
  if (r.transport === 'http' || r.transport === 'sse') {
    // Über den Proxy sieht die Harness nur Leitstands Thread-Token; Kopfzeilen und OAuth-Token bleiben im Hauptprozess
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
    spec.args = JSON.parse(r.args || '[]') as string[]
    const env = decryptAll(r.id, 'env')
    if (Object.keys(env).length) spec.env = env
  }
  return spec
}

/**
 * Aktive Connectors mit entschlüsselten Werten für die Harness-Adapter (HarnessRunInput.extraMcp).
 * Nicht entschlüsselbare Connectors werden ausgelassen (ohne Werte im Log).
 */
export function getActiveConnectors(projectId?: string | null, proxy?: ConnectorProxy, ctx: { threadId?: string | null; harness?: string | null; draft?: boolean; remote?: boolean } = {}): McpServerSpec[] {
  const out: McpServerSpec[] = []
  const threadOff = ctx.threadId ? threadOffList(ctx.threadId) : ctx.draft && projectId ? draftOffList(projectId) : []
  for (const r of db().prepare('SELECT * FROM hub_connectors WHERE enabled = 1 ORDER BY name').all() as Row[]) {
    if (projectId !== undefined && !activeIn(r, projectId)) continue
    if (ctx.harness && jsonList(r.off_harnesses).includes(ctx.harness)) continue
    if (threadOff.includes(r.id)) continue
    // Ohne Proxy (Leitstands MCP-Server läuft nicht) könnte niemand abgeschaltete HTTP-Werkzeuge sperren: dann ganz weglassen
    if (!proxy && r.transport === 'http' && jsonList(r.disabled_tools).length) continue
    // SSE geht nur über die Brücke (die Harness-Adapter kennen den alten Transport nicht)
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
 * Ziel eines Proxy-Aufrufs: nur aktive HTTP-Connectors, die im Projekt gelten. Werte entschlüsselt – nur im
 * Hauptprozess verwenden, nie loggen oder an eine Harness geben.
 */
export interface ConnectorUpstream {
  id: string
  name: string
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
  // Im Thread abgewählt oder für dessen Harness ausgeschlossen: auch ein noch laufender Prozess kommt nicht mehr durch
  if (threadId) {
    if (threadOffList(threadId).includes(r.id)) return null
    const h = getRepo().getThread(threadId)?.harness
    if (h && jsonList(r.off_harnesses).includes(h)) return null
  }
  if (r.transport === 'stdio')
    return { id: r.id, name: r.name, transport: 'stdio', url: '', auth: 'none', headers: {}, command: r.command, args: JSON.parse(r.args || '[]') as string[], env: decryptAll(r.id, 'env') }
  return { id: r.id, name: r.name, transport: r.transport === 'sse' ? 'sse' : 'http', url: r.url, auth: r.auth, headers: upstreamHeaders(r), command: '', args: [], env: {} }
}

// ---------- Bereich: alle Projekte oder nur bestimmte ----------

function scopeMode(connectorId: string, projectId: string): string | null {
  const r = db().prepare('SELECT mode FROM hub_connector_scopes WHERE connector_id = ? AND project_id = ?').get(connectorId, projectId) as { mode: string } | undefined
  return r?.mode ?? null
}

/** Gilt der Connector in diesem Projekt? (unabhängig vom globalen Schalter „aktiv“) */
function activeIn(r: Row, projectId: string | null): boolean {
  if (!projectId) return r.scope !== 'only'
  const mode = scopeMode(r.id, projectId)
  return r.scope === 'only' ? mode === 'only' : mode !== 'off'
}

/** Bereich setzen: 'all' (überall, Abschaltungen je Projekt bleiben) oder 'only' für die genannten Projekte. */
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

/** In einem Projekt ein- oder ausschalten – passend zum Bereich des Connectors. */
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

// ---------- Werkzeug-Schalter, Harnesses, Threads ----------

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
  // Betroffene Threads bekommen ab jetzt 404; ihre Prozesse gleich beenden (die übrigen verbinden sich einfach neu)
  if (list.length) closeBridgeSessions(id)
  return getConnector(id)
}

/**
 * Abgeschaltete Werkzeuge lokaler (stdio-)Connectors, die im Projekt aktiv sind, als Rechte-Schlüssel
 * mcp__<connector>__<werkzeug>: bei Arbeitsorten über ssh/docker (und ohne Leitstand-Endpunkt) laufen sie nicht über die
 * Brücke, dann muss die Harness sie sperren; über die Brücke sperrt zusätzlich der Proxy.
 * HTTP-Connectors sperrt der Proxy selbst – so bleibt „Frei“ ohne Rückfragen, wo kein lokaler betroffen ist.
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

// Wie threads.fallback.<id>; wandert bewusst nicht mit der Übergabe (Connectors sind Geräte-Einrichtung)
const threadKey = (threadId: string) => `threads.connectorsOff.${threadId}`
function threadOffList(threadId: string): string[] {
  return getRepo().getSetting<string[]>(threadKey(threadId), [])
}
// Entwurf auf der Startseite (je Projekt); geht beim Start in den neuen Thread über
const draftKey = (projectId: string) => `drafts.connectorsOff.${projectId}`
function draftOffList(projectId: string): string[] {
  return getRepo().getSetting<string[]>(draftKey(projectId), [])
}
/** Abwahl des Entwurfs in den neuen Thread übernehmen und den Entwurf leeren. */
export function adoptDraftConnectors(projectId: string, threadId: string): void {
  const off = draftOffList(projectId)
  if (!off.length) return
  getRepo().setSetting(threadKey(threadId), off)
  getRepo().setSetting(draftKey(projectId), [])
}

// Koordinator: bewusst ausdrücklich einschalten (er bekam bisher keine), nur Web-Connectors über den Proxy und dort nur
// lesende Werkzeuge – der Koordinator bleibt nur lesend.
const coordinatorKey = (projectId: string) => `projects.coordinatorConnectors.${projectId}`
function coordinatorOnList(projectId: string): string[] {
  return getRepo().getSetting<string[]>(coordinatorKey(projectId), [])
}
/** Harnesses, deren Koordinator-Lauf Connectors annimmt (die übrigen haben eigene Freigabe-Regeln für den Koordinator). */
export const COORDINATOR_CONNECTOR_HARNESSES = ['claude-code', 'codex']
/**
 * Für die Rechte-Stufe „Frei im Arbeitsordner“: nur Werkzeuge, die der Server bei der letzten Prüfung ausdrücklich als
 * lesend gemeldet hat (readOnlyHint). Alte Einträge ohne Angaben zählen nicht, abgeschaltete auch nicht.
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
  return (db().prepare('SELECT * FROM hub_connectors WHERE enabled = 1 ORDER BY name').all() as Row[]).filter((r) => activeIn(r, projectId))
}

/** Connectors fürs Plus-Menü: im Projekt aktiv; nicht verfügbare mit Grund. */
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
    // Abgewählt: laufenden Prozess dieses Threads gleich beenden (nicht erst nach dem Leerlauf)
    if (!on) closeThreadBridgeSessions(id, pick.threadId)
  } else if (pick.kind === 'draft') {
    // Posteingang gibt es erst nach dem ersten Chat ohne Projekt – die Auswahl gilt trotzdem schon
    if (!getRepo().getProject(pick.projectId) && pick.projectId !== INBOX_PROJECT_ID) throw new Error(t('Project not found'))
    getRepo().setSetting(draftKey(pick.projectId), toggleOff(draftOffList(pick.projectId)))
  } else {
    if (!getRepo().getProject(pick.projectId)) throw new Error(t('Project not found'))
    getRepo().setSetting(coordinatorKey(pick.projectId), toggle(coordinatorOnList(pick.projectId)))
  }
  return connectorsForPick(pick)
}

// Harness des Koordinators: kommt aus dessen Wahl; hier nur zur Anzeige, die Prüfung macht coordinatorConnectors.
let coordinatorHarness: (projectId: string) => string | null = () => null
export function setCoordinatorHarnessResolver(fn: (projectId: string) => string | null): void {
  coordinatorHarness = fn
}

/** Connectors für einen Koordinator-Zug: eingeschaltet, Web, nur über den Proxy. */
export function coordinatorConnectors(projectId: string, harness: string, proxy: ConnectorProxy): McpServerSpec[] {
  if (!COORDINATOR_CONNECTOR_HARNESSES.includes(harness)) return []
  const on = coordinatorOnList(projectId)
  return pickRows(projectId)
    .filter((r) => on.includes(r.id) && r.transport === 'http' && r.url && !jsonList(r.off_harnesses).includes(harness) && readOnlyTools(r).length > 0)
    .map((r) => specOf(r, proxy))
}

/** Für den Proxy im Koordinator-Bezug: eingeschaltet? Und welche Werkzeuge (nur lesende) sind erlaubt? */
export function coordinatorConnectorTools(id: string, projectId: string): Set<string> | null {
  if (!coordinatorOnList(projectId).includes(id)) return null
  const r = db().prepare('SELECT * FROM hub_connectors WHERE id = ?').get(id) as Row | undefined
  if (!r) return null
  // Harness des Koordinators live prüfen (auch ein noch laufender Prozess kommt nach dem Abschalten nicht mehr durch)
  const h = coordinatorHarness(projectId)
  if (h && (!COORDINATOR_CONNECTOR_HARNESSES.includes(h) || jsonList(r.off_harnesses).includes(h))) return null
  return new Set(readOnlyTools(r))
}

/** Alle Connectors mit „gilt hier?“ für ein Projekt (auch „Ohne Projekt“). */
export function connectorsForProject(projectId: string): ProjectConnector[] {
  return (db().prepare('SELECT * FROM hub_connectors ORDER BY name').all() as Row[]).map((r) => ({ connector: toView(r), inProject: activeIn(r, projectId) }))
}

// ---------- Status prüfen ----------

export { redact } from './redact'

/** Verbindung zu einem MCP-Server (Prüfung und Brücke). stdio startet im Ordner `cwd`, falls angegeben. */
export function transportFor(spec: McpServerSpec, stderrTail: { text: string }, cwd?: string): Transport {
  if (spec.transport === 'http') {
    return new StreamableHTTPClientTransport(new URL(spec.url!), { requestInit: { headers: spec.headers ?? {} } })
  }
  if (spec.transport === 'sse') {
    const headers = spec.headers ?? {}
    // Kopfzeilen für alle Anfragen: Ereignisstrom (GET) und Nachrichten (POST)
    return new SSEClientTransport(new URL(spec.url!), {
      fetch: (u, init) => fetch(u, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers).entries()), ...headers } })
    })
  }
  const t = new StdioClientTransport({
    command: spec.command!,
    args: spec.args ?? [],
    env: { ...getDefaultEnvironment(), ...(spec.env ?? {}) },
    stderr: 'pipe',
    ...(cwd ? { cwd } : {})
  })
  // Nur die letzten Zeilen für die Fehlermeldung behalten, nichts ins Log
  t.stderr?.on('data', (d: Buffer) => {
    stderrTail.text = (stderrTail.text + d.toString('utf8')).slice(-800)
  })
  return t
}

/** Verbindet sich mit einem MCP-Server (initialize + tools/list) und trennt wieder. Liefert die Werkzeugnamen. */
export async function probeMcpServer(spec: McpServerSpec, timeoutMs = CHECK_TIMEOUT_MS): Promise<string[]> {
  return (await probeMcpTools(spec, timeoutMs)).map((t) => t.name)
}

/** Werkzeuge eines Servers mit Schreib-Kennzeichen (MCP-Annotationen) und geschätzten Kontextkosten. */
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
        // Ohne Angabe gilt ein Werkzeug als schreibend (MCP: readOnlyHint fehlt = darf ändern)
        writes: t.annotations?.readOnlyHint !== true,
        // Nur ausdrücklich angegeben (sonst wäre laut Spezifikation jedes schreibende Werkzeug „destruktiv“)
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

/** Prüft einen Connector und speichert das Ergebnis. „Neu verbinden“ ist derselbe Aufruf. */
export async function checkConnector(id: string): Promise<ConnectorView> {
  const r = row(id)
  assertNoHandoffNote(id)
  let status: 'ok' | 'error' = 'ok'
  let detail: string | null = null
  let tools: ConnectorTool[] = []
  try {
    tools = await probeMcpTools(specOf(r))
    detail = tn(tools.length, '{count} tool', '{count} tools')
  } catch (err) {
    status = 'error'
    detail = (err instanceof Error ? err.message : String(err)).slice(0, 500)
    // 401 bei HTTP: Hinweis auf die Anmeldung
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
  return getConnector(id)
}
