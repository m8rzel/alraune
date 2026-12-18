// Plugins im Format von Claude Code (.claude-plugin/plugin.json mit skills/, commands/, agents/, hooks/, .mcp.json) und
// Marktplätze (.claude-plugin/marketplace.json). Leitstand hält eigene Kopien unter <dataDir>/marketplaces und
// <dataDir>/plugins und gibt aktive Plugins jedem Claude-Lauf per --plugin-dir mit. Skills aus Plugins bekommen auch die
// übrigen Harnesses (über die Skill-Übersicht). Die Konfiguration von Claude Code wird nur gelesen, nie geschrieben.
import { execFile, execFileSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import {
  pluginRunsCommands,
  type ConnectorPick,
  type MarketplaceCandidate,
  type MarketplaceEntry,
  type MarketplaceView,
  type PluginCandidate,
  type PluginComponents,
  type PluginPickItem,
  type PluginView
} from '@shared/api/hub'
import { INBOX_PROJECT_ID } from '@shared/types'
import { getCtx, getRepo } from '../context'
import { nowIso } from '../db/db'
import { parseSkillMd, type SkillRef } from './skills'

const db = () => getRepo().db
/** Namen von Marktplätzen und Plugins: werden zu Ordnernamen, also streng. */
export const PLUGIN_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const MAX_PLUGIN_BYTES = 200 * 1024 * 1024
const GIT_TIMEOUT_MS = 180_000

interface MarketRow {
  name: string
  source: string
  origin: string
  created_at: string
  updated_at: string
}
interface PluginRow {
  id: string
  name: string
  marketplace: string
  version: string | null
  description: string
  source: string
  enabled: number
  off_harnesses: string
  created_at: string
  updated_at: string
}

/** Quelle eines Marktplatzes bzw. Plugins (Teilmenge des Formats von Claude Code). */
type Source =
  | { source: 'github'; repo: string; ref?: string; sha?: string }
  | { source: 'url'; url: string; ref?: string; sha?: string }
  | { source: 'git-subdir'; url: string; path: string; ref?: string; sha?: string }
  | { source: 'local'; path: string }

const marketsRoot = () => join(getCtx().dataDir, 'marketplaces')
const pluginsRoot = () => join(getCtx().dataDir, 'plugins')
const marketDir = (name: string) => join(marketsRoot(), name)
export const pluginDir = (marketplace: string, name: string) => join(pluginsRoot(), marketplace, name)
const trashDir = () => join(getCtx().dataDir, 'plugins-entfernt')

const jsonList = (v: unknown): string[] => {
  try {
    const x = JSON.parse(typeof v === 'string' && v ? v : '[]')
    return Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []
  } catch {
    return []
  }
}
const readJson = (p: string): Record<string, unknown> | null => {
  try {
    const x = JSON.parse(readFileSync(p, 'utf8'))
    return x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null
  } catch {
    return null
  }
}
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const checkName = (n: string, what: string) => {
  if (!PLUGIN_NAME_RE.test(n) || n.includes('..')) throw new Error(`${what} „${n}“ ist kein gültiger Name`)
}

/** p liegt innerhalb von root (nach Auflösen von Verknüpfungen, soweit vorhanden). */
function inside(root: string, p: string): boolean {
  const real = (x: string) => {
    try {
      return realpathSync(x)
    } catch {
      return resolve(x)
    }
  }
  const r = relative(real(root), real(p))
  return r === '' || (!r.startsWith('..') && !r.startsWith(sep) && !/^[A-Za-z]:/.test(r))
}

// ---------- Git ----------
// Quellen, die du selbst einträgst (Marktplätze), dürfen privat sein: dann gilt deine vorhandene Git-Anmeldung
// (Credential-Helfer bzw. SSH-Schlüssel), nie mit Dialog. Quellen, die ein Marktplatz für seine Plugins nennt, bleiben
// öffentlich und ohne Anmeldung – ein fremder Katalog soll deine Zugangsdaten nicht benutzen können.

/** git@host:pfad oder ssh://… (nur mit Anmeldung, also nur für selbst eingetragene Quellen) */
const SSH_URL_RE = /^(?:ssh:\/\/[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9.-]*(?::\d+)?\/[^\s]+|[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9.-]*:[^\s/-][^\s]*)$/

export function gitUrlOf(src: Source, auth = false): string {
  const url = src.source === 'github' ? `https://github.com/${src.repo}.git` : src.source === 'local' ? '' : src.url
  if (src.source === 'github' && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(src.repo)) throw new Error('GitHub-Quelle bitte als „besitzer/repo“')
  if (/^https:\/\/[^\s@]+$/.test(url)) return url
  if (auth && SSH_URL_RE.test(url) && !url.startsWith('-')) return url
  throw new Error(auth ? 'Bitte „besitzer/repo“, eine https-Adresse (ohne Zugangsdaten) oder eine SSH-Adresse (git@…) angeben' : 'Nur öffentliche https-Adressen (ohne Zugangsdaten) werden unterstützt')
}

/** SSH ohne Rückfragen – aber nur, wenn du nicht selbst einen SSH-Befehl eingestellt hast (Umgebung oder core.sshCommand). */
function batchSsh(): Record<string, string> {
  if (process.env.GIT_SSH_COMMAND || process.env.GIT_SSH) return {}
  try {
    if (execFileSync('git', ['config', '--get', 'core.sshCommand'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()) return {}
  } catch {
    /* nicht gesetzt */
  }
  return { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=20' }
}

function git(args: string[], cwd?: string, auth = false): Promise<void> {
  // nie ein Dialog oder eine Passwortabfrage; nur https und ssh als Transport (kein ext::, file:// o. Ä.)
  // Ohne Anmeldung nur https: sonst könnte ein „insteadOf“ in deiner gitconfig eine fremde https-Adresse auf SSH (mit
  // deinem Schlüssel) umschreiben. Mit Anmeldung bleibt deine eigene SSH-Einrichtung (core.sshCommand, Agent) unangetastet.
  const quiet = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ALLOW_PROTOCOL: auth ? 'https:ssh' : 'https' }
  const env = auth ? { ...process.env, ...quiet, ...batchSsh() } : { ...process.env, ...quiet, GIT_ASKPASS: 'echo' }
  return new Promise((ok, fail) => {
    execFile('git', args, { cwd, timeout: GIT_TIMEOUT_MS, env, maxBuffer: 4 * 1024 * 1024 }, (err, _out, errOut) => {
      if (!err) return ok()
      const text = String(errOut || err.message).trim()
      const denied = /Authentication failed|could not read Username|Permission denied|Repository not found|terminal prompts disabled|returned error: 40[134]/i.test(text)
      if (auth && /Host key verification failed/i.test(text))
        return fail(new Error('Der SSH-Server ist auf diesem Mac noch unbekannt. Verbinde dich einmal im Terminal (z. B. „ssh -T git@github.com“) und bestätige ihn, dann noch einmal versuchen.'))
      fail(
        new Error(
          denied
            ? auth
              ? 'Kein Zugriff auf das Repo. Ist es privat, melde dich in Git an (z. B. „gh auth login“ oder ein SSH-Schlüssel) und versuche es noch einmal.'
              : 'Kein Zugriff auf das Repo – Plugin-Quellen eines Marktplatzes müssen öffentlich sein.'
            : `git ${args[0]}: ${text.split('\n').slice(-2).join(' ')}`
        )
      )
    })
  })
}

/** Holt eine Quelle in einen frischen temporären Ordner (flach, ohne Verlauf) und gibt ihn zurück. */
async function fetchSource(src: Source, auth = false): Promise<string> {
  const url = gitUrlOf(src, auth)
  const tmp = mkdtempSync(join(tmpdir(), 'leitstand-git-'))
  const dest = join(tmp, 'repo')
  try {
    const ref = 'ref' in src ? src.ref : undefined
    await git(['clone', '--depth', '1', '--quiet', ...(auth ? [] : ['-c', 'credential.helper=']), ...(ref ? ['--branch', ref] : []), '--', url, dest], undefined, auth)
    const sha = 'sha' in src ? src.sha?.toLowerCase() : undefined
    if (sha) {
      // fest angegebener Stand: genau diesen holen, sonst abbrechen (nie still den aktuellen nehmen)
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Angegebener Stand (sha) ist ungültig')
      await git(['checkout', '--quiet', sha], dest, auth).catch(async () => {
        await git(['fetch', '--depth', '1', '--quiet', 'origin', sha], dest, auth)
        await git(['checkout', '--quiet', sha], dest, auth)
      })
    }
    return dest
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true })
    throw e
  }
}

/** Kopiert ohne .git und ohne Verknüpfungen: fremde Repos dürfen nicht über Links auf andere Ordner zeigen. */
function copyTree(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true })
  cpSync(from, to, {
    recursive: true,
    filter: (src) => {
      if (src.slice(from.length).split(/[/\\]/).includes('.git')) return false
      try {
        return !lstatSync(src).isSymbolicLink()
      } catch {
        return false
      }
    }
  })
}

function treeSize(dir: string, depth = 0): number {
  if (depth > 16) return Infinity
  let n = 0
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return 0
  }
  for (const name of names) {
    if (name === '.git') continue
    let st
    try {
      st = lstatSync(join(dir, name))
    } catch {
      continue
    }
    n += st.isDirectory() ? treeSize(join(dir, name), depth + 1) : st.isFile() ? st.size : 0
    if (n > MAX_PLUGIN_BYTES) return n
  }
  return n
}

// ---------- Marktplätze ----------

function readMarketplace(dir: string): { name: string; description: string; plugins: Record<string, unknown>[] } | null {
  const m = readJson(join(dir, '.claude-plugin', 'marketplace.json'))
  if (!m) return null
  const name = str(m.name)
  if (!name) return null
  const meta = (m.metadata && typeof m.metadata === 'object' ? m.metadata : {}) as Record<string, unknown>
  const plugins = Array.isArray(m.plugins) ? (m.plugins.filter((p) => p && typeof p === 'object') as Record<string, unknown>[]) : []
  return { name, description: str(m.description) ?? str(meta.description) ?? '', plugins }
}

function marketView(r: MarketRow): MarketplaceView {
  const m = readMarketplace(marketDir(r.name))
  const src = JSON.parse(r.source) as Source
  return {
    name: r.name,
    description: m?.description ?? '',
    source: src.source === 'github' ? src.repo : src.source === 'local' ? 'lokal' : src.url,
    canUpdate: src.source !== 'local',
    origin: r.origin,
    plugins: m?.plugins.length ?? 0,
    missing: !m,
    updatedAt: r.updated_at
  }
}

export function listMarketplaces(): MarketplaceView[] {
  return (db().prepare('SELECT * FROM hub_marketplaces ORDER BY name').all() as MarketRow[]).map(marketView)
}

/** „besitzer/repo“, https-Adresse oder SSH-Adresse (git@host:pfad) eines Git-Repos, öffentlich oder privat. */
export function parseMarketplaceInput(input: string): Source {
  const s = input.trim().replace(/\/+$/, '')
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s)) return { source: 'github', repo: s.replace(/\.git$/, '') }
  const gh = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(\.git)?$/.exec(s)
  if (gh) return { source: 'github', repo: gh[1] }
  if (/^https:\/\/[^\s@]+$/.test(s) || SSH_URL_RE.test(s)) return { source: 'url', url: s }
  if (/^https:\/\/[^\s]*@/.test(s)) throw new Error('Bitte die Adresse ohne Zugangsdaten angeben – angemeldet wird über deine Git-Anmeldung')
  throw new Error('Bitte „besitzer/repo“ (GitHub), eine https-Adresse oder eine SSH-Adresse (git@…) eines Git-Repos angeben')
}

function storeMarketplace(fromDir: string, src: Source, origin: string, replace = false): MarketplaceView {
  const m = readMarketplace(fromDir)
  if (!m) throw new Error('Kein Marktplatz: .claude-plugin/marketplace.json fehlt oder ist ungültig')
  checkName(m.name, 'Marktplatz')
  const exists = db().prepare('SELECT 1 FROM hub_marketplaces WHERE name = ?').get(m.name)
  if (exists && !replace) throw new Error(`Marktplatz „${m.name}“ ist schon eingetragen`)
  const target = marketDir(m.name)
  if (treeSize(fromDir) > MAX_PLUGIN_BYTES) throw new Error(`Marktplatz „${m.name}“ ist größer als 200 MB`)
  const staged = `${target}.neu-${Date.now()}`
  try {
    copyTree(fromDir, staged)
    rmSync(target, { recursive: true, force: true })
    renameSync(staged, target)
  } catch (e) {
    rmSync(staged, { recursive: true, force: true })
    throw e
  }
  const now = nowIso()
  if (exists) db().prepare('UPDATE hub_marketplaces SET source = ?, updated_at = ? WHERE name = ?').run(JSON.stringify(src), now, m.name)
  else db().prepare('INSERT INTO hub_marketplaces (name, source, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(m.name, JSON.stringify(src), origin, now, now)
  return marketView(db().prepare('SELECT * FROM hub_marketplaces WHERE name = ?').get(m.name) as MarketRow)
}

export async function addMarketplace(input: string): Promise<MarketplaceView> {
  const src = parseMarketplaceInput(input)
  const repo = await fetchSource(src, true)
  try {
    return storeMarketplace(repo, src, 'hinzugefügt')
  } finally {
    rmSync(dirname(repo), { recursive: true, force: true })
  }
}

export async function updateMarketplace(name: string): Promise<MarketplaceView> {
  const r = db().prepare('SELECT * FROM hub_marketplaces WHERE name = ?').get(name) as MarketRow | undefined
  if (!r) throw new Error('Marktplatz nicht gefunden')
  const src = JSON.parse(r.source) as Source
  if (src.source === 'local') throw new Error('Dieser Marktplatz wurde lokal übernommen – zum Aktualisieren erneut übernehmen')
  // selbst eingetragen bzw. aus Claude Code übernommen: mit deiner Git-Anmeldung
  const repo = await fetchSource(src, true)
  try {
    const m = readMarketplace(repo)
    if (m && m.name !== name) throw new Error(`Das Repo heißt jetzt „${m.name}“ – bitte neu hinzufügen`)
    return storeMarketplace(repo, src, r.origin, true)
  } finally {
    rmSync(dirname(repo), { recursive: true, force: true })
  }
}

/** Entfernt nur den Marktplatz; installierte Plugins daraus bleiben. */
export function removeMarketplace(name: string): void {
  if (!db().prepare('SELECT 1 FROM hub_marketplaces WHERE name = ?').get(name)) throw new Error('Marktplatz nicht gefunden')
  checkName(name, 'Marktplatz')
  if (existsSync(marketDir(name))) {
    mkdirSync(trashDir(), { recursive: true })
    renameSync(marketDir(name), join(trashDir(), `marktplatz-${name}-${Date.now()}`))
  }
  db().prepare('DELETE FROM hub_marketplaces WHERE name = ?').run(name)
}

const claudePluginsDir = (home: string) => join(home, '.claude', 'plugins')

/** Marktplätze, die Claude Code kennt (nur lesend). */
export function scanClaudeMarketplaces(home = homedir()): MarketplaceCandidate[] {
  const known = readJson(join(claudePluginsDir(home), 'known_marketplaces.json')) ?? {}
  const have = new Set((db().prepare('SELECT name FROM hub_marketplaces').all() as { name: string }[]).map((r) => r.name))
  return Object.entries(known).flatMap(([name, v]) => {
    const e = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
    const s = (e.source && typeof e.source === 'object' ? e.source : {}) as Record<string, unknown>
    const loc = str(e.installLocation)
    const m = loc ? readMarketplace(loc) : null
    const source = s.source === 'github' && str(s.repo) ? str(s.repo)! : (str(s.url) ?? str(s.path) ?? '')
    return [
      {
        name,
        source,
        plugins: m?.plugins.length ?? 0,
        exists: have.has(name),
        problem: !PLUGIN_NAME_RE.test(name) ? 'Name nicht übernehmbar' : !m ? 'Lokale Kopie fehlt' : null
      }
    ]
  })
}

/** Übernimmt Marktplätze aus der lokalen Kopie von Claude Code (kein Netz). Die Quelle bleibt für „Aktualisieren“. */
export function importClaudeMarketplaces(names: string[], home = homedir()): { imported: MarketplaceView[]; failed: { name: string; reason: string }[] } {
  const known = readJson(join(claudePluginsDir(home), 'known_marketplaces.json')) ?? {}
  const ok = new Set(scanClaudeMarketplaces(home).filter((c) => !c.problem && !c.exists).map((c) => c.name))
  const out: MarketplaceView[] = []
  const failed: { name: string; reason: string }[] = []
  for (const name of names) {
    if (!ok.has(name)) continue
    const e = known[name] as Record<string, unknown>
    const s = (e.source ?? {}) as Record<string, unknown>
    const src: Source =
      s.source === 'github' && str(s.repo) ? { source: 'github', repo: str(s.repo)! } : str(s.url)?.startsWith('https://') ? { source: 'url', url: str(s.url)! } : { source: 'local', path: str(e.installLocation)! }
    try {
      out.push(storeMarketplace(str(e.installLocation)!, src, 'aus Claude Code'))
    } catch (err) {
      failed.push({ name, reason: err instanceof Error ? err.message : String(err) })
    }
  }
  return { imported: out, failed }
}

// ---------- Katalog und Installation ----------

function entrySource(e: Record<string, unknown>): { kind: string; src: Source | null; rel: string | null } {
  const s = e.source
  if (typeof s === 'string') return { kind: 'Marktplatz', src: null, rel: s }
  if (s && typeof s === 'object') {
    const o = s as Record<string, unknown>
    const ref = str(o.ref)
    const sha = str(o.sha)
    if (o.source === 'github' && str(o.repo)) return { kind: 'GitHub', src: { source: 'github', repo: str(o.repo)!, ref, sha }, rel: null }
    if (o.source === 'url' && str(o.url)) return { kind: 'Git', src: { source: 'url', url: str(o.url)!, ref, sha }, rel: null }
    if (o.source === 'git-subdir' && str(o.url) && str(o.path)) return { kind: 'Git', src: { source: 'git-subdir', url: str(o.url)!, path: str(o.path)!, ref, sha }, rel: null }
    return { kind: String(o.source ?? 'unbekannt'), src: null, rel: null }
  }
  return { kind: 'unbekannt', src: null, rel: null }
}

export function marketplaceCatalog(name: string): MarketplaceEntry[] {
  checkName(name, 'Marktplatz')
  const m = readMarketplace(marketDir(name))
  if (!m) throw new Error('Marktplatz nicht gefunden')
  const installed = new Set((db().prepare('SELECT name FROM hub_plugins WHERE marketplace = ?').all(name) as { name: string }[]).map((r) => r.name))
  return m.plugins.flatMap((e) => {
    const pn = str(e.name)
    if (!pn) return []
    const { kind, src, rel } = entrySource(e)
    const author = e.author && typeof e.author === 'object' ? str((e.author as Record<string, unknown>).name) : undefined
    return [
      {
        marketplace: name,
        name: pn,
        description: str(e.description) ?? '',
        category: str(e.category) ?? null,
        version: str(e.version) ?? null,
        author: author ?? null,
        homepage: str(e.homepage) ?? null,
        sourceKind: kind,
        supported: PLUGIN_NAME_RE.test(pn) && ((rel !== null && inside(marketDir(name), resolve(marketDir(name), rel))) || src !== null),
        installed: installed.has(pn)
      }
    ]
  })
}

const COMPONENT_KEYS = ['skills', 'commands', 'agents', 'hooks', 'mcpServers', 'outputStyles', 'lspServers'] as const

/** Plugin-Ordner aus einem Marktplatz-Eintrag bauen. strict:false-Einträge bringen ihr Manifest im Eintrag mit. */
function stagePlugin(entry: Record<string, unknown>, root: string, target: string): void {
  const manifest = readJson(join(root, '.claude-plugin', 'plugin.json'))
  const declared = COMPONENT_KEYS.filter((k) => entry[k] !== undefined)
  if (entry.strict === false && declared.length) {
    // nur die angegebenen Teile kopieren (Quelle ist oft das ganze Marktplatz-Repo)
    mkdirSync(target, { recursive: true })
    for (const k of declared) {
      const v = entry[k]
      for (const p of (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string')) {
        const from = resolve(root, p)
        if (!inside(root, from) || !existsSync(from)) continue
        copyTree(from, join(target, relative(root, from)))
      }
    }
  } else {
    copyTree(root, target)
  }
  if (!manifest || entry.strict === false) {
    const pj: Record<string, unknown> = { ...(manifest ?? {}), name: str(entry.name), version: str(entry.version) ?? manifest?.version, description: str(entry.description) ?? manifest?.description }
    for (const k of declared) pj[k] = entry[k]
    mkdirSync(join(target, '.claude-plugin'), { recursive: true })
    writeFileSync(join(target, '.claude-plugin', 'plugin.json'), JSON.stringify(pj, null, 2))
  }
}

function insertPlugin(name: string, marketplace: string, dir: string, source: unknown, origin: string): PluginView {
  const pj = readJson(join(dir, '.claude-plugin', 'plugin.json')) ?? {}
  const c = componentsOf(dir)
  const now = nowIso()
  db()
    .prepare('INSERT INTO hub_plugins (id, name, marketplace, version, description, source, enabled, off_harnesses, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    // Hooks, MCP- und LSP-Server starten Befehle ohne Rückfrage: erst nach ausdrücklichem Einschalten aktiv
    .run(`${name}@${marketplace}`, name, marketplace, str(pj.version) ?? null, str(pj.description) ?? '', JSON.stringify({ origin, source }), pluginRunsCommands(c) ? 0 : 1, '[]', now, now)
  return pluginView(row(`${name}@${marketplace}`))
}

function moveIn(staged: string, marketplace: string, name: string): string {
  const target = pluginDir(marketplace, name)
  if (treeSize(staged) > MAX_PLUGIN_BYTES) throw new Error(`„${name}“ ist größer als 200 MB`)
  mkdirSync(dirname(target), { recursive: true })
  rmSync(target, { recursive: true, force: true })
  renameSync(staged, target)
  return target
}

export async function installPlugin(marketplace: string, name: string): Promise<PluginView> {
  checkName(marketplace, 'Marktplatz')
  checkName(name, 'Plugin')
  if (db().prepare('SELECT 1 FROM hub_plugins WHERE id = ?').get(`${name}@${marketplace}`)) throw new Error(`„${name}“ ist schon installiert`)
  const m = readMarketplace(marketDir(marketplace))
  const entry = m?.plugins.find((p) => p.name === name)
  if (!entry) throw new Error('Plugin nicht im Marktplatz gefunden')
  const { src, rel } = entrySource(entry)
  const stage = mkdtempSync(join(tmpdir(), 'leitstand-plugin-'))
  let fetched: string | null = null
  try {
    let root: string
    if (rel !== null) {
      root = resolve(marketDir(marketplace), rel)
      if (!inside(marketDir(marketplace), root) || !existsSync(root)) throw new Error('Quellpfad liegt außerhalb des Marktplatzes oder fehlt')
    } else if (src) {
      fetched = await fetchSource(src)
      root = src.source === 'git-subdir' ? resolve(fetched, src.path) : fetched
      if (!inside(fetched, root) || !existsSync(root)) throw new Error('Unterordner im Repo nicht gefunden')
    } else throw new Error('Diese Quellart wird nicht unterstützt')
    stagePlugin(entry, root, join(stage, 'p'))
    const dir = moveIn(join(stage, 'p'), marketplace, name)
    return insertPlugin(name, marketplace, dir, src ?? { source: 'marketplace', path: rel }, 'Marktplatz')
  } finally {
    rmSync(stage, { recursive: true, force: true })
    if (fetched) rmSync(dirname(fetched), { recursive: true, force: true })
  }
}

/** In Claude Code installierte Plugins (nur lesend). */
export function scanClaudePlugins(home = homedir()): PluginCandidate[] {
  const inst = readJson(join(claudePluginsDir(home), 'installed_plugins.json'))
  const plugins = (inst?.plugins && typeof inst.plugins === 'object' ? inst.plugins : {}) as Record<string, unknown>
  const have = new Set((db().prepare('SELECT id FROM hub_plugins').all() as { id: string }[]).map((r) => r.id))
  return Object.entries(plugins).flatMap(([id, v]) => {
    const list = Array.isArray(v) ? (v as Record<string, unknown>[]) : []
    const e = list.find((x) => x.scope === 'user') ?? list[0]
    if (!e) return []
    const [name, marketplace = 'lokal'] = id.split('@')
    const path = str(e.installPath) ?? ''
    const pj = readJson(join(path, '.claude-plugin', 'plugin.json'))
    return [
      {
        id,
        name,
        marketplace,
        version: str(e.version) ?? null,
        description: str(pj?.description) ?? '',
        exists: have.has(id),
        problem: !PLUGIN_NAME_RE.test(name) || !PLUGIN_NAME_RE.test(marketplace) ? 'Name nicht übernehmbar' : !path || !existsSync(path) ? 'Ordner fehlt' : e.scope !== 'user' ? 'Nur für ein Projekt installiert' : null
      }
    ]
  })
}

export function importClaudePlugins(ids: string[], home = homedir()): { imported: PluginView[]; failed: { name: string; reason: string }[] } {
  const inst = readJson(join(claudePluginsDir(home), 'installed_plugins.json'))
  const plugins = (inst?.plugins ?? {}) as Record<string, Record<string, unknown>[]>
  const ok = new Map(scanClaudePlugins(home).filter((c) => !c.problem && !c.exists).map((c) => [c.id, c]))
  const imported: PluginView[] = []
  const failed: { name: string; reason: string }[] = []
  for (const id of ids) {
    const c = ok.get(id)
    if (!c) continue
    const e = plugins[id].find((x) => x.scope === 'user') ?? plugins[id][0]
    const from = str(e.installPath)!
    const stage = mkdtempSync(join(tmpdir(), 'leitstand-plugin-'))
    try {
      // Einträge ohne eigenes Manifest (strict:false) bringen ihre Angaben in entryDeclarations mit
      const decl = (e.entryDeclarations && typeof e.entryDeclarations === 'object' ? e.entryDeclarations : null) as Record<string, unknown> | null
      stagePlugin(decl ? { ...decl, name: c.name, version: c.version ?? undefined } : { name: c.name }, from, join(stage, 'p'))
      // Marker von Claude Code nicht mitnehmen
      rmSync(join(stage, 'p', '.in_use'), { force: true, recursive: true })
      const dir = moveIn(join(stage, 'p'), c.marketplace, c.name)
      imported.push(insertPlugin(c.name, c.marketplace, dir, { source: 'claude-code', id }, 'aus Claude Code'))
    } catch (err) {
      failed.push({ name: c.name, reason: err instanceof Error ? err.message : String(err) })
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }
  return { imported, failed }
}

// ---------- Bestand ----------

function row(id: string): PluginRow {
  const r = db().prepare('SELECT * FROM hub_plugins WHERE id = ?').get(id) as PluginRow | undefined
  if (!r) throw new Error('Plugin nicht gefunden')
  return r
}

const mdFiles = (dir: string): number => {
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.md')).length
  } catch {
    return 0
  }
}

/** Skill-Ordner eines Plugins: skills/<name>/SKILL.md plus im Manifest angegebene Pfade. */
function pluginSkillDirs(dir: string): string[] {
  const pj = readJson(join(dir, '.claude-plugin', 'plugin.json')) ?? {}
  const roots = new Set<string>([join(dir, 'skills')])
  const extra = pj.skills
  for (const p of (Array.isArray(extra) ? extra : [extra]).filter((x): x is string => typeof x === 'string')) {
    const abs = resolve(dir, p)
    if (inside(dir, abs)) roots.add(abs)
  }
  const out = new Set<string>()
  for (const r of roots) {
    if (existsSync(join(r, 'SKILL.md'))) out.add(r)
    try {
      for (const e of readdirSync(r)) if (existsSync(join(r, e, 'SKILL.md'))) out.add(join(r, e))
    } catch {
      /* fehlt */
    }
  }
  return [...out].sort()
}

export function componentsOf(dir: string): PluginComponents {
  const pj = readJson(join(dir, '.claude-plugin', 'plugin.json')) ?? {}
  return {
    skills: pluginSkillDirs(dir).length,
    commands: mdFiles(join(dir, 'commands')) + (Array.isArray(pj.commands) ? pj.commands.length : 0),
    agents: mdFiles(join(dir, 'agents')) + (Array.isArray(pj.agents) ? pj.agents.length : 0),
    hooks: existsSync(join(dir, 'hooks', 'hooks.json')) || pj.hooks !== undefined,
    mcp: existsSync(join(dir, '.mcp.json')) || pj.mcpServers !== undefined,
    lsp: existsSync(join(dir, '.lsp.json')) || pj.lspServers !== undefined
  }
}

function pluginView(r: PluginRow): PluginView {
  const dir = pluginDir(r.marketplace, r.name)
  const missing = !existsSync(join(dir, '.claude-plugin', 'plugin.json'))
  let origin = ''
  try {
    origin = String((JSON.parse(r.source) as { origin?: string }).origin ?? '')
  } catch {
    /* alt */
  }
  return {
    id: r.id,
    name: r.name,
    marketplace: r.marketplace,
    version: r.version,
    description: r.description,
    origin,
    enabled: r.enabled === 1,
    offHarnesses: jsonList(r.off_harnesses),
    components: missing ? { skills: 0, commands: 0, agents: 0, hooks: false, mcp: false, lsp: false } : componentsOf(dir),
    missing,
    updatedAt: r.updated_at
  }
}

export function listPlugins(): PluginView[] {
  return (db().prepare('SELECT * FROM hub_plugins ORDER BY name, marketplace').all() as PluginRow[]).map(pluginView)
}

export function setPluginEnabled(id: string, enabled: boolean): PluginView {
  row(id)
  db().prepare('UPDATE hub_plugins SET enabled = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, nowIso(), id)
  return pluginView(row(id))
}

export function setPluginOffHarnesses(id: string, harnesses: string[]): PluginView {
  row(id)
  const list = [...new Set(harnesses.filter((h) => /^[a-z0-9-]{1,40}$/.test(h)))].sort()
  db().prepare('UPDATE hub_plugins SET off_harnesses = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(list), nowIso(), id)
  return pluginView(row(id))
}

/** Entfernen: Ordner nach <dataDir>/plugins-entfernt (wiederherstellbar), Abwahl-Listen aufräumen. */
export function uninstallPlugin(id: string): void {
  const r = row(id)
  const dir = pluginDir(r.marketplace, r.name)
  if (existsSync(dir)) {
    mkdirSync(trashDir(), { recursive: true })
    renameSync(dir, join(trashDir(), `${r.name}@${r.marketplace}-${Date.now()}`))
  }
  db().prepare('DELETE FROM hub_plugins WHERE id = ?').run(id)
  const rows = db().prepare("SELECT key FROM settings WHERE key LIKE 'threads.pluginsOff.%' OR key LIKE 'drafts.pluginsOff.%'").all() as { key: string }[]
  for (const { key } of rows) {
    const list = getRepo().getSetting<string[]>(key, [])
    if (list.includes(id)) getRepo().setSetting(key, list.filter((x) => x !== id))
  }
}

// ---------- Auswahl im Plus-Menü (nur Threads und neuer Chat) ----------

const offKey = (pick: ConnectorPick): string | null =>
  pick.kind === 'thread' ? `threads.pluginsOff.${pick.threadId}` : pick.kind === 'draft' ? `drafts.pluginsOff.${pick.projectId}` : null

const offList = (pick: ConnectorPick): string[] => {
  const k = offKey(pick)
  return k ? getRepo().getSetting<string[]>(k, []) : []
}

export function pluginsForPick(pick: ConnectorPick): PluginPickItem[] {
  // Der Koordinator bekommt keine Plugins (Hooks und Befehle passen nicht zu seinen eingeschränkten Rechten)
  if (pick.kind === 'coordinator') return []
  if (pick.kind === 'thread' && !getRepo().getThread(pick.threadId)) throw new Error('Thread nicht gefunden')
  const off = offList(pick)
  const harness = pick.kind === 'thread' ? (getRepo().getThread(pick.threadId)?.harness ?? null) : (pick.harness ?? null)
  return (db().prepare('SELECT * FROM hub_plugins WHERE enabled = 1 ORDER BY name').all() as PluginRow[]).map((r) => {
    const v = pluginView(r)
    const onlyClaude = v.components.skills === 0
    return {
      id: r.id,
      name: r.name,
      on: !off.includes(r.id),
      unavailable: v.missing
        ? 'Ordner fehlt'
        : harness && v.offHarnesses.includes(harness)
          ? 'Für diese Harness abgeschaltet'
          : harness && harness !== 'claude-code' && onlyClaude
            ? 'Nur Claude Code (keine Skills im Plugin)'
            : null,
      onlyClaude
    }
  })
}

export function setPluginInPick(pick: ConnectorPick, id: string, on: boolean): PluginPickItem[] {
  row(id)
  const k = offKey(pick)
  if (!k) throw new Error('Plugins gibt es nur in Threads und neuen Chats')
  if (pick.kind === 'thread' && !getRepo().getThread(pick.threadId)) throw new Error('Thread nicht gefunden')
  if (pick.kind === 'draft' && !getRepo().getProject(pick.projectId) && pick.projectId !== INBOX_PROJECT_ID) throw new Error('Projekt nicht gefunden')
  const s = new Set(offList(pick))
  if (on) s.delete(id)
  else s.add(id)
  getRepo().setSetting(k, [...s])
  return pluginsForPick(pick)
}

export function adoptDraftPlugins(projectId: string, threadId: string): void {
  const off = offList({ kind: 'draft', projectId })
  if (!off.length) return
  getRepo().setSetting(`threads.pluginsOff.${threadId}`, off)
  getRepo().setSetting(`drafts.pluginsOff.${projectId}`, [])
}

/** Alle Plugins, die Leitstand verwaltet: in Claude-Läufen wird ihre Fassung aus der Claude-Konfiguration abgeschaltet. */
export function managedPluginIds(): string[] {
  return (db().prepare('SELECT id FROM hub_plugins ORDER BY id').all() as { id: string }[]).map((r) => r.id)
}

export interface ActivePlugin {
  id: string
  dir: string
  skills: SkillRef[]
}

/** Plugins für einen Thread-Lauf: Claude Code lädt die Ordner, die übrigen Harnesses bekommen deren Skills. */
export function activePlugins(pick: ConnectorPick, harness: string): ActivePlugin[] {
  if (pick.kind === 'coordinator') return []
  const off = offList(pick)
  return (db().prepare('SELECT * FROM hub_plugins WHERE enabled = 1 ORDER BY name').all() as PluginRow[])
    .filter((r) => !off.includes(r.id) && !jsonList(r.off_harnesses).includes(harness))
    .flatMap((r) => {
      const dir = pluginDir(r.marketplace, r.name)
      if (!existsSync(join(dir, '.claude-plugin', 'plugin.json'))) return []
      const skills = pluginSkillDirs(dir).flatMap((d) => {
        try {
          const p = parseSkillMd(readFileSync(join(d, 'SKILL.md'), 'utf8'))
          return p.description ? [{ name: `${r.name}:${p.name ?? d.split(sep).pop()}`, description: p.description, dir: d }] : []
        } catch {
          return []
        }
      })
      return [{ id: r.id, dir, skills }]
    })
}
