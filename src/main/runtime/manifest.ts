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
  if (extra.length) fail(`${where}: unbekannte Angabe ${extra.map((k) => `„${k.slice(0, 40)}“`).join(', ')}`)
}

function toolList(v: unknown, where: string, min: number): string[] {
  if (v === undefined && min === 0) return []
  if (!Array.isArray(v)) fail(`${where}: Liste von Werkzeugnamen erwartet`)
  const list = v as unknown[]
  if (list.length < min || list.length > MAX_TOOLS) fail(`${where}: ${min}–${MAX_TOOLS} Werkzeuge`)
  for (const t of list) if (typeof t !== 'string' || !TOOL_RE.test(t)) fail(`${where}: ungültiger Werkzeugname`)
  if (new Set(list).size !== list.length) fail(`${where}: Werkzeug doppelt`)
  return list as string[]
}

/** Prüft ein Manifest (Objekt) und liefert es normalisiert zurück; wirft ManifestError mit verständlicher Meldung. */
export function validateManifest(raw: unknown): RuntimeManifest {
  if (!isPlain(raw)) fail('Manifest muss ein Objekt sein')
  const m = raw as Record<string, unknown>
  onlyKeys(m, ['runtime', 'capabilities'], 'Manifest')
  if (m.runtime !== 1) fail('runtime muss 1 sein')
  if (!isPlain(m.capabilities)) fail('capabilities fehlt')
  const caps = m.capabilities as Record<string, unknown>
  onlyKeys(caps, ['mcp', 'store', 'downloads', 'room', 'ask', 'fetch'], 'capabilities')
  if (Object.keys(caps).length === 0) fail('capabilities: mindestens eine Fähigkeit (mcp, store, downloads, room, ask, fetch)')
  const out: RuntimeManifest = { runtime: 1, capabilities: {} }
  if (caps.mcp !== undefined) out.capabilities.mcp = { servers: mcpServers(caps.mcp) }
  if (caps.store !== undefined) out.capabilities.store = storeCap(caps.store)
  if (caps.downloads !== undefined) {
    if (caps.downloads !== true && !(isPlain(caps.downloads) && Object.keys(caps.downloads).length === 0)) fail('capabilities.downloads: true oder {}')
    out.capabilities.downloads = {}
  }
  if (caps.room !== undefined) out.capabilities.room = roomCap(caps.room)
  if (caps.ask !== undefined) {
    if (caps.ask !== true && !(isPlain(caps.ask) && Object.keys(caps.ask).length === 0)) fail('capabilities.ask: true oder {}')
    out.capabilities.ask = {}
  }
  if (caps.fetch !== undefined) out.capabilities.fetch = { allow: fetchCap(caps.fetch) }
  if (Buffer.byteLength(JSON.stringify(out)) > MAX_MANIFEST_BYTES) fail('Manifest ist zu groß (höchstens 16 KB)')
  return out
}

const MAX_FETCH = 20

function fetchCap(v: unknown): RuntimeFetchEntry[] {
  if (!isPlain(v)) fail('capabilities.fetch: Objekt mit allow erwartet')
  const o = v as Record<string, unknown>
  onlyKeys(o, ['allow'], 'capabilities.fetch')
  if (!Array.isArray(o.allow) || o.allow.length < 1 || o.allow.length > MAX_FETCH) fail(`capabilities.fetch.allow: 1–${MAX_FETCH} Adressen`)
  const seen = new Set<string>()
  return (o.allow as unknown[]).map((e, i) => {
    const where = `Adresse ${i + 1}`
    const entry = typeof e === 'string' ? { url: e } : e
    if (!isPlain(entry)) fail(`${where}: Adresse oder {url, methods, secrets}`)
    const x = entry as Record<string, unknown>
    onlyKeys(x, ['url', 'methods', 'secrets'], where)
    const n = typeof x.url === 'string' && x.url.length <= 500 ? normalizeEntryUrl(x.url) : null
    if (!n) fail(`${where}: https://host/pfad ohne Port, Zugangsdaten, ? und # – keine IP-Adressen, localhost oder .local`)
    const url = `https://${n!.host}${n!.prefix}`
    if (seen.has(url)) fail(`${where}: doppelt`)
    seen.add(url)
    let methods: RuntimeFetchEntry['methods']
    if (x.methods !== undefined) {
      if (!Array.isArray(x.methods) || !x.methods.length || x.methods.length > FETCH_METHODS.length) fail(`${where}: methods – Liste aus ${FETCH_METHODS.join(', ')}`)
      const list = (x.methods as unknown[]).map((m) => (typeof m === 'string' ? m.toUpperCase() : ''))
      if (!list.every((m) => (FETCH_METHODS as readonly string[]).includes(m)) || new Set(list).size !== list.length) fail(`${where}: methods – Liste aus ${FETCH_METHODS.join(', ')}`)
      methods = list as RuntimeFetchEntry['methods']
    }
    let secrets: string[] | undefined
    if (x.secrets !== undefined) {
      if (!Array.isArray(x.secrets) || x.secrets.length > 10 || !x.secrets.every((s) => typeof s === 'string' && SECRET_NAME_RE.test(s))) fail(`${where}: secrets – bis zu 10 Namen wie „GITHUB_TOKEN“`)
      secrets = [...new Set(x.secrets as string[])]
    }
    return { url, ...(methods ? { methods } : {}), ...(secrets?.length ? { secrets } : {}) }
  })
}

const TOPIC_RE = /^[A-Za-z0-9_.:-]{1,64}$/

function roomCap(v: unknown): { topics?: Record<string, RoomLevel> } {
  if (v === true) return {}
  if (!isPlain(v)) fail('capabilities.room: Objekt erwartet')
  const o = v as Record<string, unknown>
  onlyKeys(o, ['topics'], 'capabilities.room')
  if (o.topics === undefined) return {}
  if (!isPlain(o.topics)) fail('capabilities.room.topics: Objekt erwartet')
  const entries = Object.entries(o.topics as Record<string, unknown>)
  if (entries.length > 50) fail('capabilities.room.topics: höchstens 50 Themen')
  const topics: Record<string, RoomLevel> = {}
  for (const [k, l] of entries) {
    if (!TOPIC_RE.test(k)) fail(`Thema „${k.slice(0, 40)}“: Buchstaben, Ziffern, _ . : -`)
    if (l !== 'interact' && l !== 'admin') fail(`Thema „${k}“: interact oder admin (Lesende senden nie)`)
    topics[k] = l as RoomLevel
  }
  return { topics }
}

const RULE_KEY_RE = /^(\*|[A-Za-z0-9_-]{1,64}(\/(\*|[A-Za-z0-9_-]{1,64})\/[A-Za-z0-9_-]{1,64}){0,3})$/
const LEVELS = ['view', 'interact', 'admin', 'owner']

function storeCap(v: unknown): { rules?: Record<string, StoreRule> } {
  if (v === true) return {}
  if (!isPlain(v)) fail('capabilities.store: Objekt erwartet')
  const o = v as Record<string, unknown>
  onlyKeys(o, ['rules'], 'capabilities.store')
  if (o.rules === undefined) return {}
  if (!isPlain(o.rules)) fail('capabilities.store.rules: Objekt erwartet')
  const entries = Object.entries(o.rules as Record<string, unknown>)
  if (entries.length > 50) fail('capabilities.store.rules: höchstens 50 Regeln')
  const rules: Record<string, StoreRule> = {}
  for (const [k, r] of entries) {
    // Schlüssel: Sammlungspfad, Dokument-IDs als * (z. B. "raeume/*/nachrichten"), oder "*" für alle übrigen
    if (!RULE_KEY_RE.test(k) || (k !== '*' && k.split('/').some((s, i) => (i % 2 === 1) !== (s === '*'))))
      fail(`Regel „${k.slice(0, 60)}“: Sammlungspfad mit * an den ID-Stellen, z. B. "raeume/*/nachrichten"`)
    if (!isPlain(r)) fail(`Regel „${k}“: {read, write} erwartet`)
    const rr = r as Record<string, unknown>
    onlyKeys(rr, ['read', 'write'], `Regel „${k}“`)
    if (!LEVELS.includes(rr.read as string) || !LEVELS.includes(rr.write as string)) fail(`Regel „${k}“: read und write je view, interact, admin oder owner`)
    rules[k] = { read: rr.read as StoreRule['read'], write: rr.write as StoreRule['write'] }
  }
  return { rules }
}

function mcpServers(v: unknown): RuntimeMcpServer[] {
  if (!isPlain(v)) fail('capabilities.mcp: Objekt erwartet')
  const mcp = v as Record<string, unknown>
  onlyKeys(mcp, ['servers'], 'capabilities.mcp')
  if (!Array.isArray(mcp.servers) || mcp.servers.length < 1 || mcp.servers.length > MAX_SERVERS) fail(`capabilities.mcp.servers: 1–${MAX_SERVERS} Einträge`)
  const seen = new Set<string>()
  const servers: RuntimeMcpServer[] = (mcp.servers as unknown[]).map((s, i) => {
    const where = `Server ${i + 1}`
    if (!isPlain(s)) fail(`${where}: Objekt erwartet`)
    const o = s as Record<string, unknown>
    onlyKeys(o, ['server', 'match', 'tools', 'write'], where)
    if (typeof o.server !== 'string' || !SERVER_RE.test(o.server)) fail(`${where}: server – Connector-Name aus Kleinbuchstaben, Ziffern, - und _`)
    const server = o.server as string
    if (seen.has(server)) fail(`${where}: „${server}“ doppelt`)
    seen.add(server)
    if (o.match !== undefined && (typeof o.match !== 'string' || o.match.length > 200 || !MATCH_RE.test(o.match))) fail(`${where}: match – Host wie „mcp.example.com“ oder „*.example.com“`)
    const tools = toolList(o.tools, `${where}: tools`, 1)
    const write = toolList(o.write, `${where}: write`, 0)
    const both = write.filter((t) => tools.includes(t))
    if (both.length) fail(`${where}: „${both[0]}“ steht in tools und write`)
    return { server, ...(o.match ? { match: o.match as string } : {}), tools, ...(write.length ? { write } : {}) }
  })
  return servers
}

/** Text (Datei) → Manifest; wirft ManifestError. */
export function parseManifestText(text: string): RuntimeManifest {
  if (Buffer.byteLength(text) > MAX_MANIFEST_BYTES) fail('Manifest ist zu groß (höchstens 16 KB)')
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    fail('Manifest ist kein gültiges JSON')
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
