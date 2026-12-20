// Manifest einer Live-Artefakt-Version (alraune.json im Versionsordner): strenge Prüfung, Prüfsumme, Fundort.
// Rein bis auf manifestForVersion (liest die Datei). Was hier nicht durchkommt, landet nie auf der Platte.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { RUNTIME_MANIFEST_FILE, type RuntimeManifest, type RuntimeMcpServer } from '@shared/api/runtime'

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
  onlyKeys(caps, ['mcp'], 'capabilities')
  if (!isPlain(caps.mcp)) fail('capabilities.mcp fehlt (Stufe 1 kennt nur mcp)')
  const mcp = caps.mcp as Record<string, unknown>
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
  const out: RuntimeManifest = { runtime: 1, capabilities: { mcp: { servers } } }
  if (Buffer.byteLength(JSON.stringify(out)) > MAX_MANIFEST_BYTES) fail('Manifest ist zu groß (höchstens 16 KB)')
  return out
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
