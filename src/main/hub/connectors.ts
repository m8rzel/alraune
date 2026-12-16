// Connectors: eigene MCP-Server des Nutzers (http-URL oder stdio-Befehl), gelten für alle Harnesses.
// Konfiguration in hub_connectors, Werte von Kopfzeilen/Umgebung getrennt und verschlüsselt in hub_connector_secrets.
// Werte werden nie geloggt und nie an die Oberfläche gegeben (nur „gesetzt“ ja/nein).
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { ConnectorInput, ConnectorView, McpServerSpec } from '@shared/api/hub'
import { getRepo } from '../context'
import { newId, nowIso } from '../db/db'

type Row = Record<string, any>
type SecretKind = 'header' | 'env'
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
    if (!s.startsWith('plain:')) throw new Error('Gespeicherter Wert ist mit einem anderen Schlüssel verschlüsselt')
    return Buffer.from(s.slice(6), 'base64').toString('utf8')
  }
}
let cipher: SecretCipher = testCipher

export function setSecretCipher(c: SecretCipher | null): void {
  cipher = c ?? testCipher
}

// ---------- Prüfung der Eingaben (rein, testbar) ----------

const NAME_RE = /^[a-z0-9_-]{1,40}$/
const HEADER_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

export function validateConnector(input: ConnectorInput): void {
  const name = input.name?.trim() ?? ''
  if (!NAME_RE.test(name)) throw new Error('Name: nur Kleinbuchstaben, Ziffern, - und _ (höchstens 40 Zeichen)')
  if (RESERVED_NAMES.has(name)) throw new Error(`Der Name „${name}“ ist für Leitstand reserviert`)
  if (input.transport === 'http') {
    let u: URL
    try {
      u = new URL((input.url ?? '').trim())
    } catch {
      throw new Error('Bitte eine gültige URL angeben, z. B. https://example.com/mcp')
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Nur http- und https-URLs')
    if (u.username || u.password) throw new Error('Zugangsdaten bitte nicht in die URL, sondern als Kopfzeile eintragen')
    for (const h of input.headers ?? []) if (!HEADER_RE.test(h.key.trim())) throw new Error(`Ungültiger Kopfzeilen-Name „${h.key}“`)
  } else if (input.transport === 'stdio') {
    const cmd = (input.command ?? '').trim()
    if (!cmd || /[\r\n\0]/.test(cmd)) throw new Error('Bitte einen Befehl angeben, z. B. npx')
    if ((input.args ?? []).some((a) => typeof a !== 'string' || /[\0]/.test(a))) throw new Error('Ungültiges Argument')
    for (const e of input.env ?? []) if (!ENV_RE.test(e.key.trim())) throw new Error(`Ungültiger Variablenname „${e.key}“`)
  } else {
    throw new Error('Transport muss http oder stdio sein')
  }
  const dup = (list: { key: string }[] | undefined, what: string) => {
    const keys = (list ?? []).map((x) => x.key.trim().toLowerCase())
    if (new Set(keys).size !== keys.length) throw new Error(`${what} doppelt eingetragen`)
  }
  dup(input.headers, 'Kopfzeile')
  dup(input.env, 'Variable')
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

function toView(r: Row): ConnectorView {
  const masked = (kind: SecretKind) => secretsOf(r.id, kind).map((s) => ({ key: s.key, hasValue: !!s.value_enc }))
  return {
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
    tools: JSON.parse(r.tools || '[]') as string[],
    checkedAt: r.checked_at ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

function row(id: string): Row {
  const r = db().prepare('SELECT * FROM hub_connectors WHERE id = ?').get(id) as Row | undefined
  if (!r) throw new Error('Connector nicht gefunden')
  return r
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
      throw new Error(`Für „${key}“ fehlt ein Wert`)
    }
  }
  for (const key of existing.keys()) {
    if (!keep.has(key)) db().prepare('DELETE FROM hub_connector_secrets WHERE connector_id = ? AND kind = ? AND key = ?').run(connectorId, kind, key)
  }
}

export function saveConnector(input: ConnectorInput): ConnectorView {
  validateConnector(input)
  const name = input.name.trim()
  const ts = nowIso()
  const clash = db().prepare('SELECT id FROM hub_connectors WHERE name = ?').get(name) as Row | undefined
  if (clash && clash.id !== input.id) throw new Error(`Es gibt schon einen Connector „${name}“`)
  const url = input.transport === 'http' ? (input.url ?? '').trim() : null
  const command = input.transport === 'stdio' ? (input.command ?? '').trim() : null
  const args = input.transport === 'stdio' ? (input.args ?? []) : []
  const headers = input.transport === 'http' ? input.headers : []
  const env = input.transport === 'stdio' ? input.env : []
  let id = input.id
  db().transaction(() => {
    if (id) {
      row(id)
      db()
        .prepare(
          `UPDATE hub_connectors SET name=?, transport=?, url=?, command=?, args=?, enabled=COALESCE(?, enabled), status='unknown', status_detail=NULL, tools='[]', checked_at=NULL, updated_at=? WHERE id=?`
        )
        .run(name, input.transport, url, command, JSON.stringify(args), input.enabled === undefined ? null : input.enabled ? 1 : 0, ts, id)
    } else {
      id = newId('con')
      db()
        .prepare('INSERT INTO hub_connectors (id, name, transport, url, command, args, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, name, input.transport, url, command, JSON.stringify(args), input.enabled === false ? 0 : 1, ts, ts)
    }
    writeSecrets(id!, 'header', headers)
    writeSecrets(id!, 'env', env)
  })()
  getRepo().addEvent('connector.saved', { connectorId: id, name, transport: input.transport })
  return getConnector(id!)
}

export function setConnectorEnabled(id: string, enabled: boolean): ConnectorView {
  row(id)
  db().prepare('UPDATE hub_connectors SET enabled = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, nowIso(), id)
  return getConnector(id)
}

export function deleteConnector(id: string): void {
  db().prepare('DELETE FROM hub_connectors WHERE id = ?').run(id)
}

function decryptAll(connectorId: string, kind: SecretKind): Record<string, string> {
  const out: Record<string, string> = {}
  for (const s of secretsOf(connectorId, kind)) out[s.key] = cipher.decrypt(s.value_enc)
  return out
}

function specOf(r: Row): McpServerSpec {
  const spec: McpServerSpec = { name: r.name, transport: r.transport }
  if (r.transport === 'http') {
    spec.url = r.url
    const headers = decryptAll(r.id, 'header')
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
export function getActiveConnectors(): McpServerSpec[] {
  const out: McpServerSpec[] = []
  for (const r of db().prepare('SELECT * FROM hub_connectors WHERE enabled = 1 ORDER BY name').all() as Row[]) {
    try {
      out.push(specOf(r))
    } catch {
      console.error(`[connectors] „${r.name}“ ausgelassen: gespeicherte Werte lassen sich nicht entschlüsseln`)
    }
  }
  return out
}

// ---------- Status prüfen ----------

/** Ersetzt alle geheimen Werte in einem Text durch ••••. */
export function redact(text: string, secrets: string[]): string {
  let out = text
  for (const s of secrets.filter((x) => x.length >= 3).sort((a, b) => b.length - a.length)) out = out.split(s).join('••••')
  return out
}

function transportFor(spec: McpServerSpec, stderrTail: { text: string }): Transport {
  if (spec.transport === 'http') {
    return new StreamableHTTPClientTransport(new URL(spec.url!), { requestInit: { headers: spec.headers ?? {} } })
  }
  const t = new StdioClientTransport({
    command: spec.command!,
    args: spec.args ?? [],
    env: { ...getDefaultEnvironment(), ...(spec.env ?? {}) },
    stderr: 'pipe'
  })
  // Nur die letzten Zeilen für die Fehlermeldung behalten, nichts ins Log
  t.stderr?.on('data', (d: Buffer) => {
    stderrTail.text = (stderrTail.text + d.toString('utf8')).slice(-800)
  })
  return t
}

/** Verbindet sich mit einem MCP-Server (initialize + tools/list) und trennt wieder. Liefert die Werkzeugnamen. */
export async function probeMcpServer(spec: McpServerSpec, timeoutMs = CHECK_TIMEOUT_MS): Promise<string[]> {
  const secrets = [...Object.values(spec.headers ?? {}), ...Object.values(spec.env ?? {})]
  const stderrTail = { text: '' }
  const transport = transportFor(spec, stderrTail)
  const client = new Client({ name: 'leitstand-connector-check', version: '1.0.0' })
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const work = (async () => {
      await client.connect(transport)
      const res = await client.listTools()
      return res.tools.map((t) => t.name)
    })()
    const timeout = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new Error(`Keine Antwort nach ${Math.round(timeoutMs / 1000)} s`)), timeoutMs)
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
  let status: 'ok' | 'error' = 'ok'
  let detail: string | null = null
  let tools: string[] = []
  try {
    tools = await probeMcpServer(specOf(r))
    detail = `${tools.length} ${tools.length === 1 ? 'Werkzeug' : 'Werkzeuge'}`
  } catch (err) {
    status = 'error'
    detail = (err instanceof Error ? err.message : String(err)).slice(0, 500)
  }
  db().prepare('UPDATE hub_connectors SET status = ?, status_detail = ?, tools = ?, checked_at = ? WHERE id = ?').run(status, detail, JSON.stringify(tools), nowIso(), id)
  return getConnector(id)
}
