// Gerätewechsel: Bibliothek des Geräts (Skills, Plugins, Connectors), soweit das Projekt sie nutzt, und die
// Connector-Auswahl je Projekt/Thread. Trennung (Spec-Prüfung Block A):
//  - Gerätesache, wird am Ziel nie überschrieben: Definition, enabled, Bereich all/only, Geheimnisse, OAuth-Daten.
//  - Projektsache, das Paket gewinnt: an/aus für dieses Projekt, Off-Listen der Threads, Auswahl des Koordinators.
// Fehlt am Ziel ein Eintrag (per Name), wird er angelegt: Skills an, Plugins mit Befehlen aus, Connectors aus und
// mit Hinweis „übernommen von …“ – Werte von Kopfzeilen/Umgebung und OAuth-Token wandern nie.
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
  /** Wurzel-Schlüssel der Dateien im Paket. */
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
  transport: string
  url: string | null
  command: string | null
  args: string[]
  auth: string
  /** Öffentliche Client-ID (OAuth), kein Geheimnis. */
  clientId: string | null
  /** Zur Client-ID gab es ein Client-Secret (der Wert wandert nie; am Ziel neu eintragen). Fehlt bei älteren Quellen. */
  clientSecret?: boolean
  scope: 'all' | 'only'
  disabledTools: string[]
  offHarnesses: string[]
  /** Nur die Namen, nie die Werte. */
  headerKeys: string[]
  envKeys: string[]
  /** Im Projekt eingeschaltet (wirksam, unabhängig vom globalen Schalter). */
  activeInProject: boolean
  /** In Adresse/Argumenten geleerte Werte (Namen), am Ziel neu einzutragen. */
  masked?: string[]
}

export interface BundleLibrary {
  skills: LibrarySkill[]
  plugins: LibraryPlugin[]
  connectors: LibraryConnector[]
  /** Connector-Auswahl als Namen: Einstellungs-Schlüssel → Namen (siehe PICK_KEYS). */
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

/** Namen aus dem Paket werden zu Ordnernamen: dieselben Regeln wie beim Anlegen (hub/skills.ts, hub/plugins.ts). */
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

// Werte, die wie Zugangsdaten aussehen, in Adresse und Argumenten leeren (Pfad-Geheimnisse wie /s/<token>/ erkennt das nicht)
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
      // https://<token>@host trägt das Geheimnis oft im Benutzernamen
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

/** Kopfzeile „Name: Wert“ (mcp-remote --header, curl -H): Wert leeren, wenn Name oder Wert nach Zugangsdaten aussieht. */
function maskHeader(v: string, masked: string[]): string {
  const m = /^([^:]+):\s*(.*)$/.exec(v)
  // ${VAR} ist ein Verweis auf eine Umgebungsvariable, kein Geheimnis
  if (!m || !m[2] || /^\$\{\w+\}$/.test(m[2].trim())) return v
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
    if (/^https?:\/\//i.test(a)) out.push(maskUrl(a, masked) ?? a)
    else if (flagEq && /^(--header|-H)$/i.test(flagEq[1])) out.push(`${flagEq[1]}=${maskHeader(flagEq[2], masked)}`)
    else if (kv && SECRET_NAME_RE.test(kv[1])) {
      // --token=… und Docker-Muster -e GITHUB_TOKEN=…: ganzer Wert weg, auch wenn er eine Adresse ist
      out.push(`${kv[1]}=`)
      masked.push(kv[1])
    } else if (kv && /^https?:\/\//i.test(kv[2])) {
      // Adresse als Wert eines harmlosen Namens (--url=…): Query-Werte und Zugang leeren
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

/** Schlüssel der Connector-Auswahl dieses Projekts (Werte sind Connector-IDs); gleich wie threadKey/draftKey/coordinatorKey in hub/connectors.ts (Test: handoff-library). */
// scoped: nur einzelne Chats wandern (Chats ohne Projekt) – Projekt-Schlüssel bleiben Sache des jeweiligen Geräts
function pickKeys(projectId: string, threadIds: string[], scoped = false): string[] {
  const own = threadIds.map((t) => `threads.connectorsOff.${t}`)
  return scoped ? own : [`drafts.connectorsOff.${projectId}`, `projects.coordinatorConnectors.${projectId}`, ...own]
}

/** Wirksam im Projekt? (wie activeIn in hub/connectors.ts, ohne den globalen Schalter) */
function activeInProject(repo: Repo, r: Row, projectId: string): boolean {
  const m = repo.db.prepare('SELECT mode FROM hub_connector_scopes WHERE connector_id = ? AND project_id = ?').get(r.id, projectId) as
    { mode: string } | undefined
  return r.scope === 'only' ? m?.mode === 'only' : m?.mode !== 'off'
}

export interface ExportedLibrary {
  library: BundleLibrary
  /** Ordner, die als eigene Wurzeln (partial) mitgehen: Schlüssel → Quellpfad. */
  roots: { key: string; kind: 'skill' | 'plugin'; sourcePath: string }[]
}

/** Liest die vom Projekt genutzte Bibliothek. Fehlen die Tabellen (ältere Datenbank), bleibt alles leer. */
export function exportLibrary(repo: Repo, projectId: string, threadIds: string[], dataDir: string, scoped = false): ExportedLibrary {
  const lib: BundleLibrary = { skills: [], plugins: [], connectors: [], connectorPicks: {} }
  const roots: ExportedLibrary['roots'] = []
  const db = repo.db
  if (hasTable(repo, 'hub_skills'))
    for (const s of db.prepare('SELECT * FROM hub_skills WHERE enabled = 1 ORDER BY name').all() as Row[]) {
      const dir = join(dataDir, 'skills', String(s.name))
      if (!existsSync(join(dir, 'SKILL.md'))) continue
      // Laufende Nummer statt Name: eindeutig, auch wenn Namen sich nur in Sonderzeichen unterscheiden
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
      // Auch ausdrücklich im Projekt abgeschaltete: die Abschaltung ist Projektsache und soll am Ziel gelten
      if (!active && !named.has(String(r.name)) && !hasScopeRow.get(r.id, projectId)) continue
      // Einzelne Chats: nur Connectors, die ein Chat ausdrücklich nennt (an/aus im Projekt bleibt beim Gerät)
      if (scoped && !named.has(String(r.name))) continue
      let clientId: string | null = null
      try {
        clientId = (JSON.parse(String(r.auth_meta ?? '{}')) as { clientId?: string }).clientId ?? null
      } catch {
        /* leer */
      }
      const masked: string[] = []
      lib.connectors.push({
        name: String(r.name),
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

/** Welche Bibliotheks-Wurzeln braucht das Ziel nicht (Eintrag mit gleichem Namen vorhanden → Ziel gewinnt)? */
export function libraryRootsToSkip(repo: Repo, lib: BundleLibrary | undefined, dataDir: string): Set<string> {
  const skip = new Set<string>()
  if (!lib) return skip
  // Eintrag vorhanden oder ein (verwaister) Ordner gleichen Namens: das Ziel gewinnt, nichts wird überschrieben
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
 * Am Ziel einspielen (nach den Tabellen, Dateien liegen schon). rewrite: Pfade der Quelle auf das Ziel (Befehle, Args).
 * threadIds: Threads des Projekts laut Paket (ihre Auswahl-Schlüssel werden gespiegelt).
 */
export function importLibrary(
  repo: Repo,
  lib: BundleLibrary,
  o: { projectId: string; threadIds: string[]; dataDir: string; sourceDevice: string; rewrite: (p: string) => string; skipRoots?: string[]; scoped?: boolean }
): LibraryImportResult {
  const res: LibraryImportResult = { addedSkills: [], addedPlugins: [], addedConnectors: [], warnings: [] }
  const db = repo.db
  const now = nowIso()
  // Herkunft wie bei übernommenen CLI-Skills: Oberfläche zeigt „aus <Gerät>“
  const origin = o.sourceDevice
  db.transaction(() => {
    if (hasTable(repo, 'hub_skills'))
      for (const s of lib.skills) {
        if (db.prepare('SELECT 1 FROM hub_skills WHERE name = ?').get(s.name)) continue
        // Ordner lag schon da (verwaist oder aus einem abgebrochenen Versuch): dessen Inhalt gilt, Eintrag wird angelegt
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
        // Hooks, MCP- und LSP-Server starten Befehle: am Ziel erst nach ausdrücklichem Einschalten (wie beim Übernehmen)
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
      // Nur abgeschaltet und nirgends gewählt: am Ziel nichts anlegen, nur eine vorhandene Freischaltung anpassen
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
        idByName.set(c.name, id)
        res.addedConnectors.push(c.name)
      }
      // Einzelne Chats: die Freischaltung im (Inbox-)Projekt des Ziels bleibt, wie sie ist
      if (o.scoped) continue
      // Projektsache: an/aus in diesem Projekt in der Bedeutung des Ziels (Bereich all/only bleibt dessen Sache)
      const scope = (db.prepare('SELECT scope FROM hub_connectors WHERE id = ?').get(id) as { scope: string }).scope
      db.prepare('DELETE FROM hub_connector_scopes WHERE connector_id = ? AND project_id = ?').run(id, o.projectId)
      if (scope === 'only' && c.activeInProject)
        db.prepare("INSERT INTO hub_connector_scopes (connector_id, project_id, mode) VALUES (?, ?, 'only')").run(id, o.projectId)
      if (scope !== 'only' && !c.activeInProject)
        db.prepare("INSERT INTO hub_connector_scopes (connector_id, project_id, mode) VALUES (?, ?, 'off')").run(id, o.projectId)
    }
    // Auswahl-Schlüssel: Paket gewinnt; Namen, die das Ziel nicht kennt, fallen weg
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
