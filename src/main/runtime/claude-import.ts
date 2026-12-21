// Import von Claude-Artefakten (Stufe 4): Claudes Fähigkeits-Erklärung (capabilities von declare_capabilities bzw.
// read_declaration) → Alraune-Manifest. Was sich nicht abbilden lässt, wird vorsichtig abgebildet oder weggelassen –
// immer mit Warnung, nie still. Die Seite spricht danach über window.claude.use (page-script.ts: db, room, sample).
import type { RoomLevel, RuntimeManifest, RuntimeMcpServer, StoreLevel, StoreRule } from '@shared/api/runtime'
import { PRODUCT_NAME } from '@shared/brand'
import { validateManifest } from './manifest'

export interface ClaudeImport {
  manifest: RuntimeManifest
  warnings: string[]
}

/** Lesende/ändernde Werkzeuge eines Connectors, soweit bekannt (Name → readOnly) */
export type ToolKinds = (server: string) => Record<string, boolean> | null

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const LEVEL: Record<string, StoreLevel> = { view: 'view', interact: 'interact', admin: 'admin', owner: 'owner', self: 'owner' }
const UNSUPPORTED = ['artifact', 'self', 'assets', 'comments', 'desktop', 'dictation', 'files', 'tts', 'ui']

/** Claudes Regelpfad → Sammlungsschlüssel mit * an den ID-Stellen; null = nicht abbildbar */
function ruleKey(path: string): string | null {
  const segs = path.split('/').map((s) => (/^\{[^}]*\}$/.test(s) ? '*' : s))
  if (segs.length % 2 === 0) return null // Dokumentpfad (z. B. votes/{self}): gilt über die Sammlung
  if (segs.some((s, i) => (i % 2 === 1 ? s !== '*' : !/^[A-Za-z0-9_-]{1,64}$/.test(s)))) return null
  return segs.join('/')
}

function dbRules(v: unknown, warn: (w: string) => void): Record<string, StoreRule> {
  const rules: Record<string, StoreRule> = {}
  if (!isPlain(v) || v.rules === undefined) return rules
  const list = Array.isArray(v.rules) ? v.rules : isPlain(v.rules) ? Object.entries(v.rules).map(([path, r]) => ({ path, ...(isPlain(r) ? r : {}) })) : []
  for (const r of list as unknown[]) {
    if (!isPlain(r) || typeof r.path !== 'string') continue
    const path = r.path.replace(/^\/+|\/+$/g, '')
    if (path === 'data/users' || path.startsWith('data/users/')) continue // private Daten: hier immer privat
    const key = ruleKey(path)
    if (!key) {
      if (!/\{self\}$/.test(path)) warn(`db rule "${path}" can't be mapped and is dropped`)
      continue
    }
    const read = LEVEL[String(r.read ?? 'view')]
    const write = LEVEL[String(r.write ?? 'interact')]
    if (!read || !write) {
      warn(`db rule "${path}": unknown level, carried over cautiously as "everyone reads, only admins write"`)
      rules[key] = { read: 'view', write: 'admin' }
      continue
    }
    if (r.read === 'self' || r.write === 'self') warn(`db rule "${path}": "self" doesn't exist here, carried over as "owner" (whoever created the record, and admins)`)
    rules[key] = { read, write }
  }
  return rules
}

function mcpServers(v: unknown, kinds: ToolKinds, warn: (w: string) => void): RuntimeMcpServer[] {
  if (!isPlain(v) || !Array.isArray(v.servers)) return []
  const out: RuntimeMcpServer[] = []
  for (const s of v.servers as unknown[]) {
    if (!isPlain(s) || typeof s.server !== 'string') continue
    let raw = s.server
    if (raw.startsWith('host:')) {
      raw = raw.slice(5)
      warn(`Connector "${s.server}" is a local server in Claude; here the project's connector "${raw}" is used`)
    }
    const server = raw
      .toLowerCase()
      .replace(/[\s.]+/g, '-')
      .replace(/[^a-z0-9_-]/g, '')
      .slice(0, 40)
    if (!server || out.some((x) => x.server === server)) {
      warn(`Connector "${s.server}" can't be mapped and is dropped`)
      continue
    }
    const tools = (Array.isArray(s.tools) ? s.tools : []).filter((t): t is string => typeof t === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(t))
    if (!tools.length) continue
    // Claude unterscheidet nicht nach lesend/ändernd – hier schon: nach der letzten Prüfung des Connectors aufteilen
    const known = kinds(server)
    const read = known ? tools.filter((t) => known[t] === true) : tools
    const write = known ? tools.filter((t) => known[t] !== true) : []
    if (!known) warn(`Connector "${server}" isn't known here: all tools carried over as read-only. Tools that change data belong under "write", otherwise ${PRODUCT_NAME} rejects them`)
    else if (write.length) warn(`Connector "${server}": ${write.join(', ')} change data and are confirmed on every call (unless "don't ask" is on)`)
    if (!read.length && !write.length) continue
    // Mindestens ein Werkzeug unter tools (Manifest-Regel): sonst das erste ändernde dort lassen geht nicht – dann nur write
    if (!read.length) {
      warn(`Connector "${server}" only has tools that change data. Pages with only such tools aren't supported here; it is dropped`)
      continue
    }
    out.push({ server, tools: read, ...(write.length ? { write } : {}) })
  }
  return out
}

/** Claudes capabilities → Alraune-Manifest; wirft ManifestError, wenn nichts Abbildbares bleibt */
export function manifestFromClaude(caps: unknown, kinds: ToolKinds = () => null): ClaudeImport {
  const warnings: string[] = []
  const warn = (w: string) => warnings.push(w)
  const c = isPlain(caps) ? caps : {}
  const out: Record<string, unknown> = {}
  // false/null heißt wie bei eigenen Manifesten „nicht erklärt“
  const on = (v: unknown) => v !== undefined && v !== false && v !== null
  if (on(c.db)) out.store = { rules: dbRules(c.db, warn) }
  if (on(c.room)) {
    const topics: Record<string, RoomLevel> = {}
    const t = isPlain(c.room) && isPlain(c.room.topics) ? c.room.topics : {}
    for (const [k, l] of Object.entries(t)) {
      if (l === 'interact' || l === 'admin') topics[k] = l
      else warn(`Room topic "${k}": "${String(l)}" doesn't exist here; editors may send`)
    }
    out.room = { topics }
  }
  if (on(c.sample)) {
    out.ask = {}
    if (isPlain(c.sample) && c.sample.images) warn('sample: images are not supported here')
    if (isPlain(c.sample) && c.sample.webSearch) warn('sample: web search is not supported here; answers come without search')
    warn('sample: answers come from Claude Code on the Mac of the person viewing the page (without tools); the options tools, images, modelTier and model do not apply here')
  }
  if (on(c.downloads)) out.downloads = {}
  const servers = mcpServers(c.mcp, kinds, warn)
  if (servers.length) out.mcp = { servers }
  for (const k of Object.keys(c)) if (UNSUPPORTED.includes(k) && on(c[k])) warn(`"${k}" doesn't exist here; the page gets null for it`)
  const unknown = Object.keys(c).filter((k) => !['db', 'room', 'sample', 'downloads', 'mcp', 'user', ...UNSUPPORTED].includes(k))
  for (const k of unknown) warn(`"${k}" is unknown and is dropped`)
  return { manifest: validateManifest({ runtime: 1, capabilities: out }), warnings }
}
