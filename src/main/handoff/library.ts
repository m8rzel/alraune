// Device handoff: the device's library (skills, plugins, connectors) as far as the project uses it, and the
// connector selection per project/thread. Separation (spec review block A):
//  - Device matter, never overwritten at the target: definition, enabled, scope all/only, secrets, OAuth data.
//  - Project matter, the package wins: on/off for this project, off lists of the threads, the coordinator's selection.
// If an entry (by name) is missing at the target, it is created: skills on, plugins with commands off, connectors off and
// with the note "taken over from …" – header/environment values and OAuth tokens never move.
import { cleanAccountLabel } from '@shared/connector-accounts'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { connectorHandoffNoteKey, pluginRunsCommands, SKILL_NAME_RE, type ConnectorHandoffNote } from '@shared/api/hub'
import { newId, nowIso } from '../db/db'
import type { Repo } from '../db/repo'
import { componentsOf, PLUGIN_NAME_RE } from '../hub/plugins'
import { t } from '@shared/i18n'

export interface LibrarySkill {
  name: string
  description: string
  /** Root key of the files in the package. */
  rootKey: string
}

export interface LibraryPlugin {
  id: string
  name: string
  marketplace: string
  version: string | null
  description: string
  rootKey: string
}

export interface LibraryConnector {
  name: string
  /** Account name and common service name (several accounts per connector). Missing for older sources. */
  account?: string
  service?: string
  transport: string
  url: string | null
  command: string | null
  args: string[]
  auth: string
  /** Public client ID (OAuth), not a secret. */
  clientId: string | null
  /** There was a client secret for the client ID (the value never moves; re-enter it at the target). Missing for older sources. */
  clientSecret?: boolean
  scope: 'all' | 'only'
  disabledTools: string[]
  offHarnesses: string[]
  /** Only the names, never the values. */
  headerKeys: string[]
  envKeys: string[]
  /** Enabled in the project (effective, independent of the global switch). */
  activeInProject: boolean
  /** In Adresse/Argumenten geleerte Werte (Namen), am Ziel neu einzutragen. */
  masked?: string[]
}

export interface BundleLibrary {
  skills: LibrarySkill[]
  plugins: LibraryPlugin[]
  connectors: LibraryConnector[]
  /** Connector selection as names: settings key → names (see PICK_KEYS). */
  connectorPicks: Record<string, string[]>
}

type Row = Record<string, unknown>
const list = (v: unknown): string[] => {
  try {
    const a = JSON.parse(String(v ?? '[]'))
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}
const pluginNameOk = (n: string) => PLUGIN_NAME_RE.test(n) && !n.includes('..')

/** Names from the package become folder names: the same rules as when creating (hub/skills.ts, hub/plugins.ts). */
export function validateLibrary(lib: BundleLibrary | undefined): void {
  if (!lib) return
  const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string')
  if (
    !Array.isArray(lib.skills) ||
    !Array.isArray(lib.plugins) ||
    !Array.isArray(lib.connectors) ||
    !lib.connectorPicks ||
    typeof lib.connectorPicks !== 'object'
  )
    throw new Error(t('Library in the bundle is incomplete'))
  if (!Object.values(lib.connectorPicks).every(strings)) throw new Error(t('Connector selection in the bundle is invalid'))
  for (const c of lib.connectors)
    if (
      typeof c.name !== 'string' ||
      !c.name.trim() ||
      ![c.args, c.headerKeys, c.envKeys, c.disabledTools, c.offHarnesses, c.masked ?? []].every(strings) ||
      !['http', 'sse', 'stdio'].includes(c.transport) ||
      !['all', 'only'].includes(c.scope) ||
      !['none', 'oauth'].includes(c.auth)
    )
      throw new Error(t('Invalid connector in the bundle: {name}', { name: String(c.name) }))
  for (const s of lib.skills) if (!SKILL_NAME_RE.test(String(s.name))) throw new Error(t('Invalid skill name: {name}', { name: s.name }))
  for (const p of lib.plugins)
    if (!pluginNameOk(String(p.name)) || !pluginNameOk(String(p.marketplace)) || p.id !== `${p.name}@${p.marketplace}`)
      throw new Error(t('Invalid plugin: {id}', { id: p.id }))
}

// Clear values that look like credentials in the address and arguments (path secrets like /s/<token>/ aren't detected)
const SECRET_NAME_RE = /(token|secret|password|passwd|api[-_]?key|access[-_]?key|auth|bearer|sig(nature)?|credential|^key$)/i

function maskUrl(url: string | null, masked: string[]): string | null {
  if (!url) return url
  try {
    const u = new URL(url)
    let hit = false
    for (const k of [...u.searchParams.keys()])
      if (SECRET_NAME_RE.test(k) && u.searchParams.get(k)) {
        u.searchParams.set(k, '')
        masked.push(`?${k}`)
        hit = true
      }
    if (u.password || u.username) {
      // https://<token>@host often carries the secret in the user name
      u.password = ''
      u.username = ''
      masked.push('credentials in the URL')
      hit = true
    }
    return hit ? u.toString() : url
  } catch {
    return url
  }
}

/** Header "Name: Value" (mcp-remote --header, curl -H): clear the value if the name or value looks like credentials. */
function maskHeader(v: string, masked: string[]): string {
  const m = /^([^:]+):\s*(.*)$/.exec(v)
  // ${VAR} is a reference to an environment variable, not a secret
  if (!m || !m[2] || /^((bearer|basic|token)\s+)?\$\{\w+\}$/i.test(m[2].trim())) return v
  if (!SECRET_NAME_RE.test(m[1]) && !/^(bearer|basic|token)\s/i.test(m[2])) return v
  masked.push(m[1].trim())
  return `${m[1]}:`
}

function maskArgs(args: string[], masked: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    const flagEq = /^(--?[A-Za-z0-9_.-]+)=(.+)$/.exec(a)
    const plainEq = /^([A-Za-z_][A-Za-z0-9_]*)=(.+)$/.exec(a)
    const isFlag = /^--?[A-Za-z0-9_.-]+$/.test(a)
    const next = args[i + 1]
    const kv = flagEq ?? plainEq
    // ${NAME} stands for an encrypted variable of the connector: a reference, not a secret
    if (kv && /^\$\{\w+\}$/.test(kv[2])) out.push(a)
    else if (isFlag && next !== undefined && /^\$\{\w+\}$/.test(next)) {
      out.push(a, next)
      i++
    } else if (/^https?:\/\//i.test(a)) out.push(maskUrl(a, masked) ?? a)
    else if (flagEq && /^(--header|-H)$/i.test(flagEq[1])) out.push(`${flagEq[1]}=${maskHeader(flagEq[2], masked)}`)
    else if (kv && SECRET_NAME_RE.test(kv[1])) {
      // --token=… and Docker pattern -e GITHUB_TOKEN=…: whole value gone, even if it is an address
      out.push(`${kv[1]}=`)
      masked.push(kv[1])
    } else if (kv && /^https?:\/\//i.test(kv[2])) {
      // Address as the value of a harmless name (--url=…): clear query values and credentials
      out.push(`${kv[1]}=${maskUrl(kv[2], masked)}`)
    } else if (isFlag && /^(--header|-H)$/i.test(a) && next !== undefined) {
      out.push(a, maskHeader(next, masked))
      i++
    } else if (isFlag && SECRET_NAME_RE.test(a) && next !== undefined && !next.startsWith('-')) {
      out.push(a, '')
      masked.push(a)
      i++
    } else out.push(a)
  }
  return out
}

const hasTable = (repo: Repo, t: string) => !!repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)

/** Keys of this project's connector selection (values are connector IDs); same as threadKey/draftKey/coordinatorKey in hub/connectors.ts (test: handoff-library). */
// scoped: only individual chats move (chats without a project) – project keys stay the respective device's matter
function pickKeys(projectId: string, threadIds: string[], scoped = false): string[] {
  const own = threadIds.map((t) => `threads.connectorsOff.${t}`)
  return scoped ? own : [`drafts.connectorsOff.${projectId}`, `projects.coordinatorConnectors.${projectId}`, ...own]
}

/** Effective in the project? (like activeIn in hub/connectors.ts, without the global switch) */
function activeInProject(repo: Repo, r: Row, projectId: string): boolean {
  const m = repo.db.prepare('SELECT mode FROM hub_connector_scopes WHERE connector_id = ? AND project_id = ?').get(r.id, projectId) as
    { mode: string } | undefined
  return r.scope === 'only' ? m?.mode === 'only' : m?.mode !== 'off'
}

export interface ExportedLibrary {
  library: BundleLibrary
  /** Folders that go along as their own roots (partial): key → source path. */
  roots: { key: string; kind: 'skill' | 'plugin'; sourcePath: string }[]
}

/** Reads the library used by the project. If the tables are missing (older database), everything stays empty. */
export function exportLibrary(repo: Repo, projectId: string, threadIds: string[], dataDir: string, scoped = false): ExportedLibrary {
  const lib: BundleLibrary = { skills: [], plugins: [], connectors: [], connectorPicks: {} }
  const roots: ExportedLibrary['roots'] = []
  const db = repo.db
  if (hasTable(repo, 'hub_skills'))
    for (const s of db.prepare('SELECT * FROM hub_skills WHERE enabled = 1 ORDER BY name').all() as Row[]) {
      const dir = join(dataDir, 'skills', String(s.name))
      if (!existsSync(join(dir, 'SKILL.md'))) continue
      // Sequence number instead of name: unique even if names differ only in special characters
      const rootKey = `skill-${lib.skills.length + 1}`
      lib.skills.push({ name: String(s.name), description: String(s.description ?? ''), rootKey })
      roots.push({ key: rootKey, kind: 'skill', sourcePath: dir })
    }
  if (hasTable(repo, 'hub_plugins'))
    for (const p of db.prepare('SELECT * FROM hub_plugins WHERE enabled = 1 ORDER BY id').all() as Row[]) {
      const dir = join(dataDir, 'plugins', String(p.marketplace), String(p.name))
      if (!existsSync(join(dir, '.claude-plugin', 'plugin.json'))) continue
      const rootKey = `plugin-${lib.plugins.length + 1}`
      lib.plugins.push({
        id: String(p.id),
        name: String(p.name),
        marketplace: String(p.marketplace),
        version: (p.version as string | null) ?? null,
        description: String(p.description ?? ''),
        rootKey
      })
      roots.push({ key: rootKey, kind: 'plugin', sourcePath: dir })
    }
  if (hasTable(repo, 'hub_connectors')) {
    const rows = db.prepare('SELECT * FROM hub_connectors ORDER BY name').all() as Row[]
    const nameOf = new Map(rows.map((r) => [String(r.id), String(r.name)]))
    const named = new Set<string>()
    for (const key of pickKeys(projectId, threadIds, scoped)) {
      const v = repo.getSetting<unknown>(key, null)
      if (!Array.isArray(v)) continue
      const names = v.map((id) => nameOf.get(String(id))).filter((n): n is string => !!n)
      lib.connectorPicks[key] = names
      for (const n of names) named.add(n)
    }
    const keysOf = (id: unknown, kind: string) =>
      (db.prepare('SELECT key FROM hub_connector_secrets WHERE connector_id = ? AND kind = ? ORDER BY key').all(id, kind) as { key: string }[]).map(
        (x) => x.key
      )
    const hasScopeRow = db.prepare('SELECT 1 FROM hub_connector_scopes WHERE connector_id = ? AND project_id = ?')
    for (const r of rows) {
      const active = activeInProject(repo, r, projectId)
      // Also those explicitly turned off in the project: turning off is a project matter and should apply at the target
      if (!active && !named.has(String(r.name)) && !hasScopeRow.get(r.id, projectId)) continue
      // Individual chats: only connectors a chat names explicitly (on/off in the project stays with the device)
      if (scoped && !named.has(String(r.name))) continue
      let clientId: string | null = null
      try {
        clientId = (JSON.parse(String(r.auth_meta ?? '{}')) as { clientId?: string }).clientId ?? null
      } catch {
        /* empty */
      }
      const masked: string[] = []
      lib.connectors.push({
        name: String(r.name),
        ...(r.account ? { account: String(r.account) } : {}),
        ...(r.service ? { service: String(r.service) } : {}),
        transport: String(r.transport),
        url: maskUrl((r.url as string | null) ?? null, masked),
        command: (r.command as string | null) ?? null,
        args: maskArgs(list(r.args), masked),
        masked,
        auth: r.auth === 'oauth' ? 'oauth' : 'none',
        clientId,
        clientSecret: !!clientId && keysOf(r.id, 'client').length > 0,
        scope: r.scope === 'only' ? 'only' : 'all',
        disabledTools: list(r.disabled_tools),
        offHarnesses: list(r.off_harnesses),
        headerKeys: keysOf(r.id, 'header'),
        envKeys: keysOf(r.id, 'env'),
        activeInProject: active
      })
    }
  }
  return { library: lib, roots }
}

/** Which library roots does the target not need (entry with the same name exists → target wins)? */
export function libraryRootsToSkip(repo: Repo, lib: BundleLibrary | undefined, dataDir: string): Set<string> {
  const skip = new Set<string>()
  if (!lib) return skip
  // Entry exists or an (orphaned) folder of the same name: the target wins, nothing is overwritten
  for (const s of lib.skills)
    if (!hasTable(repo, 'hub_skills') || repo.db.prepare('SELECT 1 FROM hub_skills WHERE name = ?').get(s.name) || existsSync(join(dataDir, 'skills', s.name)))
      skip.add(s.rootKey)
  for (const p of lib.plugins)
    if (
      !hasTable(repo, 'hub_plugins') ||
      repo.db.prepare('SELECT 1 FROM hub_plugins WHERE id = ?').get(p.id) ||
      existsSync(join(dataDir, 'plugins', p.marketplace, p.name))
    )
      skip.add(p.rootKey)
  return skip
}

export interface LibraryImportResult {
  addedSkills: string[]
  addedPlugins: string[]
  addedConnectors: string[]
  warnings: string[]
}

/**
 * Apply at the target (after the tables, files are already in place). rewrite: source paths to the target (commands, args).
 * threadIds: the project's threads according to the package (their selection keys are mirrored).
 */
export function importLibrary(
  repo: Repo,
  lib: BundleLibrary,
  o: { projectId: string; threadIds: string[]; dataDir: string; sourceDevice: string; rewrite: (p: string) => string; skipRoots?: string[]; scoped?: boolean }
): LibraryImportResult {
  const res: LibraryImportResult = { addedSkills: [], addedPlugins: [], addedConnectors: [], warnings: [] }
  const db = repo.db
  const now = nowIso()
  // Origin as with taken-over CLI skills: the UI shows "from <device>"
  const origin = o.sourceDevice
  db.transaction(() => {
    if (hasTable(repo, 'hub_skills'))
      for (const s of lib.skills) {
        if (db.prepare('SELECT 1 FROM hub_skills WHERE name = ?').get(s.name)) continue
        // Folder was already there (orphaned or from an aborted attempt): its content applies, the entry is created
        if (o.skipRoots?.includes(s.rootKey)) res.warnings.push(t('Skill “{name}”: the folder already existed here. Its content applies', { name: s.name }))
        if (!existsSync(join(o.dataDir, 'skills', s.name, 'SKILL.md'))) {
          res.warnings.push(t('Skill “{name}”: files missing on the target', { name: s.name }))
          continue
        }
        db.prepare('INSERT INTO hub_skills (name, description, source, enabled, off_harnesses, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)').run(
          s.name,
          s.description,
          origin,
          '[]',
          now,
          now
        )
        res.addedSkills.push(s.name)
      }
    if (hasTable(repo, 'hub_plugins'))
      for (const p of lib.plugins) {
        if (db.prepare('SELECT 1 FROM hub_plugins WHERE id = ?').get(p.id)) continue
        if (o.skipRoots?.includes(p.rootKey)) res.warnings.push(t('Plugin “{name}”: the folder already existed here. Its content applies', { name: p.id }))
        const dir = join(o.dataDir, 'plugins', p.marketplace, p.name)
        if (!existsSync(join(dir, '.claude-plugin', 'plugin.json'))) {
          res.warnings.push(t('Plugin “{name}”: files missing on the target', { name: p.id }))
          continue
        }
        // Hooks, MCP and LSP servers start commands: at the target only after being explicitly turned on (as when taking over)
        const runs = pluginRunsCommands(componentsOf(dir))
        db.prepare(
          'INSERT INTO hub_plugins (id, name, marketplace, version, description, source, enabled, off_harnesses, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(p.id, p.name, p.marketplace, p.version, p.description, JSON.stringify({ origin, source: null }), runs ? 0 : 1, '[]', now, now)
        res.addedPlugins.push(p.id)
        if (runs) res.warnings.push(t('Plugin “{name}” runs commands and is still turned off here', { name: p.id }))
      }
    if (!hasTable(repo, 'hub_connectors')) return
    const idByName = new Map((db.prepare('SELECT id, name FROM hub_connectors').all() as Row[]).map((r) => [String(r.name), String(r.id)]))
    const named = new Set(Object.values(lib.connectorPicks).flat())
    for (const c of lib.connectors) {
      let id = idByName.get(c.name)
      // Only turned off and selected nowhere: create nothing at the target, only adjust an existing enablement
      if (!id && (o.scoped || !c.activeInProject) && !named.has(c.name)) continue
      if (!id) {
        id = newId('con')
        const command = c.command ? o.rewrite(c.command) : null
        const args = c.args.map((a) => (a.startsWith('/') ? o.rewrite(a) : a))
        db.prepare(
          `INSERT INTO hub_connectors (id, name, transport, url, command, args, enabled, status, auth, auth_meta, scope, disabled_tools, off_harnesses, origin, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, 'unknown', ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          c.name,
          c.transport,
          c.url,
          command,
          JSON.stringify(args),
          c.auth,
          JSON.stringify(c.clientId ? { clientId: c.clientId } : {}),
          c.scope,
          JSON.stringify(c.disabledTools),
          JSON.stringify(c.offHarnesses),
          JSON.stringify({ kind: 'device', label: o.sourceDevice, verified: false }),
          now,
          now
        )
        const note: ConnectorHandoffNote = { from: o.sourceDevice, at: now, headers: c.headerKeys, env: c.envKeys, masked: [...(c.masked ?? []), ...(c.clientSecret ? ['OAuth-Client-Secret'] : [])] }
        repo.setSetting(connectorHandoffNoteKey(id), note)
        db.prepare('UPDATE hub_connectors SET account = ?, service = ? WHERE id = ?').run(cleanAccountLabel(c.account), /^[a-z0-9_-]{1,40}$/.test(c.service ?? '') ? c.service : '', id)
        idByName.set(c.name, id)
        res.addedConnectors.push(c.name)
      }
      // Individual chats: the enablement in the target's (inbox) project stays as it is
      if (o.scoped) continue
      // Project matter: on/off in this project in the target's meaning (scope all/only stays its matter)
      const scope = (db.prepare('SELECT scope FROM hub_connectors WHERE id = ?').get(id) as { scope: string }).scope
      db.prepare('DELETE FROM hub_connector_scopes WHERE connector_id = ? AND project_id = ?').run(id, o.projectId)
      if (scope === 'only' && c.activeInProject)
        db.prepare("INSERT INTO hub_connector_scopes (connector_id, project_id, mode) VALUES (?, ?, 'only')").run(id, o.projectId)
      if (scope !== 'only' && !c.activeInProject)
        db.prepare("INSERT INTO hub_connector_scopes (connector_id, project_id, mode) VALUES (?, ?, 'off')").run(id, o.projectId)
    }
    // Selection keys: the package wins; names the target doesn't know are dropped
    for (const key of pickKeys(o.projectId, o.threadIds, o.scoped)) {
      const names = lib.connectorPicks[key]
      if (!names) {
        db.prepare('DELETE FROM settings WHERE key = ?').run(key)
        continue
      }
      repo.setSetting(
        key,
        names.map((n) => idByName.get(n)).filter((x): x is string => !!x)
      )
    }
  })()
  return res
}
