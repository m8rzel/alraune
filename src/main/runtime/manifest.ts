// Manifest einer Live-Artefakt-Version (alraune.json im Versionsordner): strenge Prüfung, Prüfsumme, Fundort.
// Rein bis auf manifestForVersion (liest die Datei). Was hier nicht durchkommt, landet nie auf der Platte.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { RUNTIME_MANIFEST_FILE, type RoomLevel, type RuntimeFetchEntry, type RuntimeManifest, type RuntimeMcpServer, type StoreRule } from '@shared/api/runtime'
import { FETCH_METHODS, normalizeEntryUrl, SECRET_NAME_RE } from './fetch'

export const MAX_MANIFEST_BYTES = 16 * 1024
const MAX_SERVERS = 10
const MAX_TOOLS = 50
const SERVER_RE = /^[a-z0-9_-]{1,40}$/
const TOOL_RE = /^[A-Za-z0-9_.:-]{1,64}$/
// Ausnahme mit „*.“ nur mit mindestens zwei Labels dahinter (*.example.com, nicht *.com)
const MATCH_RE = /^(\*\.[a-z0-9-]+(\.[a-z0-9-]+)+|[a-z0-9-]+(\.[a-z0-9-]+)*)$/

export class ManifestError extends Error {}

const fail = (msg: string): never => {
  throw new ManifestError(msg)
}

function isPlain(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function onlyKeys(o: Record<string, unknown>, keys: string[], where: string): void {
  const extra = Object.keys(o).filter((k) => !keys.includes(k))
  if (extra.length) fail(`${where}: unknown field ${extra.map((k) => `"${k.slice(0, 40)}"`).join(', ')}`)
}

function toolList(v: unknown, where: string, min: number): string[] {
  if (v === undefined && min === 0) return []
  if (!Array.isArray(v)) fail(`${where}: list of tool names expected`)
  const list = v as unknown[]
  if (list.length < min || list.length > MAX_TOOLS) fail(`${where}: ${min}–${MAX_TOOLS} tools`)
  for (const t of list) if (typeof t !== 'string' || !TOOL_RE.test(t)) fail(`${where}: invalid tool name`)
  if (new Set(list).size !== list.length) fail(`${where}: duplicate tool`)
  return list as string[]
}

/** Prüft ein Manifest (Objekt) und liefert es normalisiert zurück; wirft ManifestError mit verständlicher Meldung. */
export function validateManifest(raw: unknown): RuntimeManifest {
  if (!isPlain(raw)) fail('Manifest must be an object')
  const m = raw as Record<string, unknown>
  onlyKeys(m, ['runtime', 'capabilities'], 'Manifest')
  if (m.runtime !== 1) fail('runtime must be 1')
  if (!isPlain(m.capabilities)) fail('capabilities missing')
  const caps = m.capabilities as Record<string, unknown>
  onlyKeys(caps, ['mcp', 'store', 'downloads', 'room', 'ask', 'fetch'], 'capabilities')
  if (Object.keys(caps).length === 0) fail('capabilities: at least one capability (mcp, store, downloads, room, ask, fetch)')
  const out: RuntimeManifest = { runtime: 1, capabilities: {} }
  if (caps.mcp !== undefined) out.capabilities.mcp = { servers: mcpServers(caps.mcp) }
  if (caps.store !== undefined) out.capabilities.store = storeCap(caps.store)
  if (caps.downloads !== undefined) {
    if (caps.downloads !== true && !(isPlain(caps.downloads) && Object.keys(caps.downloads).length === 0)) fail('capabilities.downloads: true or {}')
    out.capabilities.downloads = {}
  }
  if (caps.room !== undefined) out.capabilities.room = roomCap(caps.room)
  if (caps.ask !== undefined) {
    if (caps.ask !== true && !(isPlain(caps.ask) && Object.keys(caps.ask).length === 0)) fail('capabilities.ask: true or {}')
    out.capabilities.ask = {}
  }
  if (caps.fetch !== undefined) out.capabilities.fetch = { allow: fetchCap(caps.fetch) }
  if (Buffer.byteLength(JSON.stringify(out)) > MAX_MANIFEST_BYTES) fail('Manifest is too large (at most 16 KB)')
  return out
}

const MAX_FETCH = 20

function fetchCap(v: unknown): RuntimeFetchEntry[] {
  if (!isPlain(v)) fail('capabilities.fetch: object with allow expected')
  const o = v as Record<string, unknown>
  onlyKeys(o, ['allow'], 'capabilities.fetch')
  if (!Array.isArray(o.allow) || o.allow.length < 1 || o.allow.length > MAX_FETCH) fail(`capabilities.fetch.allow: 1–${MAX_FETCH} addresses`)
  const seen = new Set<string>()
  return (o.allow as unknown[]).map((e, i) => {
    const where = `Address ${i + 1}`
    const entry = typeof e === 'string' ? { url: e } : e
    if (!isPlain(entry)) fail(`${where}: address or {url, methods, secrets}`)
    const x = entry as Record<string, unknown>
    onlyKeys(x, ['url', 'methods', 'secrets'], where)
    const n = typeof x.url === 'string' && x.url.length <= 500 ? normalizeEntryUrl(x.url) : null
    if (!n) fail(`${where}: https://host/path without port, credentials, ? and #; no IP addresses, localhost or .local`)
    const url = `https://${n!.host}${n!.prefix}`
    if (seen.has(url)) fail(`${where}: duplicate`)
    seen.add(url)
    let methods: RuntimeFetchEntry['methods']
    if (x.methods !== undefined) {
      if (!Array.isArray(x.methods) || !x.methods.length || x.methods.length > FETCH_METHODS.length) fail(`${where}: methods: list of ${FETCH_METHODS.join(', ')}`)
      const list = (x.methods as unknown[]).map((m) => (typeof m === 'string' ? m.toUpperCase() : ''))
      if (!list.every((m) => (FETCH_METHODS as readonly string[]).includes(m)) || new Set(list).size !== list.length) fail(`${where}: methods: list of ${FETCH_METHODS.join(', ')}`)
      methods = list as RuntimeFetchEntry['methods']
    }
    let secrets: string[] | undefined
    if (x.secrets !== undefined) {
      if (!Array.isArray(x.secrets) || x.secrets.length > 10 || !x.secrets.every((s) => typeof s === 'string' && SECRET_NAME_RE.test(s))) fail(`${where}: secrets: up to 10 names like "GITHUB_TOKEN"`)
      secrets = [...new Set(x.secrets as string[])]
    }
    return { url, ...(methods ? { methods } : {}), ...(secrets?.length ? { secrets } : {}) }
  })
}

const TOPIC_RE = /^[A-Za-z0-9_.:-]{1,64}$/

function roomCap(v: unknown): { topics?: Record<string, RoomLevel> } {
  if (v === true) return {}
  if (!isPlain(v)) fail('capabilities.room: object expected')
  const o = v as Record<string, unknown>
  onlyKeys(o, ['topics'], 'capabilities.room')
  if (o.topics === undefined) return {}
  if (!isPlain(o.topics)) fail('capabilities.room.topics: object expected')
  const entries = Object.entries(o.topics as Record<string, unknown>)
  if (entries.length > 50) fail('capabilities.room.topics: at most 50 topics')
  const topics: Record<string, RoomLevel> = {}
  for (const [k, l] of entries) {
    if (!TOPIC_RE.test(k)) fail(`Topic "${k.slice(0, 40)}": letters, digits, _ . : -`)
    if (l !== 'interact' && l !== 'admin') fail(`Topic "${k}": interact or admin (viewers never send)`)
    topics[k] = l as RoomLevel
  }
  return { topics }
}

const RULE_KEY_RE = /^(\*|[A-Za-z0-9_-]{1,64}(\/(\*|[A-Za-z0-9_-]{1,64})\/[A-Za-z0-9_-]{1,64}){0,3})$/
const LEVELS = ['view', 'interact', 'admin', 'owner']

function storeCap(v: unknown): { rules?: Record<string, StoreRule> } {
  if (v === true) return {}
  if (!isPlain(v)) fail('capabilities.store: object expected')
  const o = v as Record<string, unknown>
  onlyKeys(o, ['rules'], 'capabilities.store')
  if (o.rules === undefined) return {}
  if (!isPlain(o.rules)) fail('capabilities.store.rules: object expected')
  const entries = Object.entries(o.rules as Record<string, unknown>)
  if (entries.length > 50) fail('capabilities.store.rules: at most 50 rules')
  const rules: Record<string, StoreRule> = {}
  for (const [k, r] of entries) {
    // Schlüssel: Sammlungspfad, Dokument-IDs als * (z. B. "raeume/*/nachrichten"), oder "*" für alle übrigen
    if (!RULE_KEY_RE.test(k) || (k !== '*' && k.split('/').some((s, i) => (i % 2 === 1) !== (s === '*'))))
      fail(`Rule "${k.slice(0, 60)}": collection path with * in the ID positions, e.g. "rooms/*/messages"`)
    if (!isPlain(r)) fail(`Rule "${k}": {read, write} expected`)
    const rr = r as Record<string, unknown>
    onlyKeys(rr, ['read', 'write'], `Rule "${k}"`)
    if (!LEVELS.includes(rr.read as string) || !LEVELS.includes(rr.write as string)) fail(`Rule "${k}": read and write each view, interact, admin or owner`)
    rules[k] = { read: rr.read as StoreRule['read'], write: rr.write as StoreRule['write'] }
  }
  return { rules }
}

function mcpServers(v: unknown): RuntimeMcpServer[] {
  if (!isPlain(v)) fail('capabilities.mcp: object expected')
  const mcp = v as Record<string, unknown>
  onlyKeys(mcp, ['servers'], 'capabilities.mcp')
  if (!Array.isArray(mcp.servers) || mcp.servers.length < 1 || mcp.servers.length > MAX_SERVERS) fail(`capabilities.mcp.servers: 1–${MAX_SERVERS} entries`)
  const seen = new Set<string>()
  const servers: RuntimeMcpServer[] = (mcp.servers as unknown[]).map((s, i) => {
    const where = `Server ${i + 1}`
    if (!isPlain(s)) fail(`${where}: object expected`)
    const o = s as Record<string, unknown>
    onlyKeys(o, ['server', 'match', 'tools', 'write'], where)
    if (typeof o.server !== 'string' || !SERVER_RE.test(o.server)) fail(`${where}: server: connector name of lowercase letters, digits, - and _`)
    const server = o.server as string
    if (seen.has(server)) fail(`${where}: "${server}" duplicate`)
    seen.add(server)
    if (o.match !== undefined && (typeof o.match !== 'string' || o.match.length > 200 || !MATCH_RE.test(o.match))) fail(`${where}: match: host like "mcp.example.com" or "*.example.com"`)
    const tools = toolList(o.tools, `${where}: tools`, 1)
    const write = toolList(o.write, `${where}: write`, 0)
    const both = write.filter((t) => tools.includes(t))
    if (both.length) fail(`${where}: "${both[0]}" is in both tools and write`)
    return { server, ...(o.match ? { match: o.match as string } : {}), tools, ...(write.length ? { write } : {}) }
  })
  return servers
}

/** Text (Datei) → Manifest; wirft ManifestError. */
export function parseManifestText(text: string): RuntimeManifest {
  if (Buffer.byteLength(text) > MAX_MANIFEST_BYTES) fail('Manifest is too large (at most 16 KB)')
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    fail('Manifest is not valid JSON')
  }
  return validateManifest(raw)
}

/** Prüfsumme über das normalisierte Manifest: jede Änderung an Fähigkeiten verlangt eine neue Zustimmung. */
export function manifestChecksum(m: RuntimeManifest): string {
  return createHash('sha256').update(JSON.stringify(m)).digest('hex').slice(0, 32)
}

/**
 * Manifest-Datei zu einer Hauptdatei: nur in einem eigenen Versionsordner (…/v<n>/), sonst null. Ältere Ablagen ohne
 * eigenen Ordner teilen sich den Ordner mit anderen Versionen und können kein Manifest haben.
 */
export function manifestPathFor(mainFile: string): string | null {
  const dir = dirname(mainFile)
  return /^v\d+$/.test(basename(dir)) ? join(dir, RUNTIME_MANIFEST_FILE) : null
}

/** Gelesenes, geprüftes Manifest einer Hauptdatei oder null (keins oder ungültig – dann gibt es keine Fähigkeiten). */
export function readManifestFor(mainFile: string): RuntimeManifest | null {
  const p = manifestPathFor(mainFile)
  if (!p || !existsSync(p)) return null
  try {
    if (statSync(p).size > MAX_MANIFEST_BYTES) return null
    return parseManifestText(readFileSync(p, 'utf8'))
  } catch {
    return null
  }
}
