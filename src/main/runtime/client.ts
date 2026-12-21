// MCP-Clients des Vermittlers: je Connector und Projekt eine Verbindung über die vorhandenen Transporte
// (HTTP, SSE, stdio aus connectors.ts), mit Token-Auffrischung und Ende nach Leerlauf. Zugangsdaten bleiben hier.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { PRODUCT_NAME } from '@shared/brand'
import { bridgeCwd } from '../hub/connector-proxy'
import { needsRefresh, refreshConnectorToken } from '../hub/connector-oauth'
import { connectorUpstream, redact, transportFor, type ConnectorUpstream } from '../hub/connectors'
import { t } from '@shared/i18n'

export const CLIENT_IDLE_MS = 3 * 60_000
const TOOLS_TTL_MS = 5 * 60_000

export interface RemoteTool {
  name: string
  description: string
  /** MCP-Annotation readOnlyHint === true (sonst gilt das Werkzeug als schreibend). */
  readOnly: boolean
}

interface Entry {
  client: Client
  up: ConnectorUpstream
  lastUsed: number
  tools: { at: number; list: RemoteTool[] } | null
}

const pool = new Map<string, Entry>()
let sweeper: ReturnType<typeof setInterval> | null = null

function sweep(): void {
  const now = Date.now()
  for (const [k, e] of pool) if (now - e.lastUsed > CLIENT_IDLE_MS) drop(k)
  if (!pool.size && sweeper) {
    clearInterval(sweeper)
    sweeper = null
  }
}

function drop(key: string): void {
  const e = pool.get(key)
  pool.delete(key)
  void e?.client.close().catch(() => undefined)
}

/** Alle Verbindungen schließen (Beenden der App, Tests). */
export async function closeRuntimeClients(): Promise<void> {
  const all = [...pool.values()]
  pool.clear()
  if (sweeper) clearInterval(sweeper)
  sweeper = null
  await Promise.all(all.map((e) => e.client.close().catch(() => undefined)))
}

async function entryFor(connectorId: string, projectId: string): Promise<Entry> {
  const key = `${connectorId}|${projectId}`
  let up = connectorUpstream(connectorId, projectId)
  if (!up) throw new Error(t('Connector isn’t active in this project'))
  if (up.auth === 'oauth' && needsRefresh(up.id)) {
    await refreshConnectorToken(up.id).catch(() => undefined)
    up = connectorUpstream(connectorId, projectId) ?? up
    drop(key)
  }
  const hit = pool.get(key)
  // Einstellungen geändert (Adresse, Kopfzeilen, Befehl): neu verbinden
  if (hit && JSON.stringify(hit.up) === JSON.stringify(up)) {
    hit.lastUsed = Date.now()
    return hit
  }
  if (hit) drop(key)
  const stderr = { text: '' }
  const spec =
    up.transport === 'stdio'
      ? { name: up.name, transport: 'stdio' as const, command: up.command, args: up.args, env: up.env }
      : { name: up.name, transport: up.transport, url: up.url, headers: up.headers }
  const client = new Client({ name: `${PRODUCT_NAME.toLowerCase()}-artifact-runtime`, version: '1.0.0' })
  try {
    await client.connect(transportFor(spec, stderr, up.transport === 'stdio' ? bridgeCwd(projectId) : undefined))
  } catch (err) {
    await client.close().catch(() => undefined)
    throw new Error(redact(t('“{name}” not reachable: {error}', { name: up.name, error: (err as Error).message }), [...Object.values(up.env), ...Object.values(up.headers)]))
  }
  const e: Entry = { client, up, lastUsed: Date.now(), tools: null }
  pool.set(key, e)
  if (!sweeper) {
    sweeper = setInterval(sweep, 30_000)
    sweeper.unref?.()
  }
  return e
}

/** Werkzeuge des Connectors (live, kurz zwischengespeichert). */
export async function listRemoteTools(connectorId: string, projectId: string): Promise<RemoteTool[]> {
  const e = await entryFor(connectorId, projectId)
  if (e.tools && Date.now() - e.tools.at < TOOLS_TTL_MS) return e.tools.list
  try {
    const res = await e.client.listTools()
    const list = res.tools.map((t) => ({ name: t.name, description: (t.description ?? '').slice(0, 300), readOnly: t.annotations?.readOnlyHint === true }))
    e.tools = { at: Date.now(), list }
    return list
  } catch (err) {
    drop(`${connectorId}|${projectId}`)
    throw err
  }
}

/** Ein Werkzeug aufrufen; bricht nach timeoutMs ab (die Verbindung wird dann verworfen). */
export async function callRemoteTool(connectorId: string, projectId: string, tool: string, input: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
  const e = await entryFor(connectorId, projectId)
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeoutMs)
  try {
    return await e.client.callTool({ name: tool, arguments: input }, undefined, { signal: abort.signal, timeout: timeoutMs })
  } catch (err) {
    drop(`${connectorId}|${projectId}`)
    if (abort.signal.aborted) throw new TimeoutError()
    throw new Error(redact((err as Error).message, [...Object.values(e.up.env), ...Object.values(e.up.headers)]))
  } finally {
    clearTimeout(timer)
  }
}

export class TimeoutError extends Error {
  constructor() {
    super(t('Time limit exceeded'))
  }
}
