// Pack and apply the working state – independent of the network.
// Export: the project's DB rows + manifest of all files (project folder, worktrees, artifacts,
// Claude Code transcripts). Import: write files from a blob folder (file name = sha256) to their
// destinations, adjust paths, repair git worktrees, take over DB rows via upsert.
// Logins and keys (~/.claude.json, keychain, …) are never collected.
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { splitAttachments } from '@shared/attachments'
import { INBOX_COLOR, INBOX_NAME, INBOX_PROJECT_ID } from '@shared/types'
import { nowIso } from '../db/db'
import type { Repo } from '../db/repo'
import { fileMatches, toManifestEntry, volumeSpace, walkTree } from './files'
import { exportLibrary, importLibrary, libraryRootsToSkip, validateLibrary } from './library'
import { takePeerPin } from './peer-pins'
import { isHull } from '../sync/pieces'
import {
  claudeProjectDirName,
  isInside,
  normalizeDir,
  rewriteDeep,
  rewritePath,
  rewriteText,
  safeJoin,
  sortRules,
  splitManifestPath,
  type PathRule
} from './paths'
import {
  BUNDLE_ROOT_KINDS,
  DEFAULT_EXCLUDE_DIRS,
  FREE_SPACE_RESERVE,
  HANDOFF_PROTOCOL,
  TABLE_ORDER,
  type BundleData,
  type BundleRoot,
  type ImportPlan,
  type ManifestEntry,
  type Row,
  type TableName,
  type TargetRoots
} from './types'
import { t } from '@shared/i18n'

export interface ExportOptions {
  repo: Repo
  projectId: string
  dataDir: string
  /** Home directory (injectable for tests; never touch the real ~/.claude in tests). */
  home: string
  deviceName: string
  excludeDirs?: string[]
  resumeThreadIds?: string[]
  /** Only "Ohne Projekt" (required there): these chats move individually, including folder, attachments and artifacts. */
  threadIds?: string[]
}

export interface ExportedBundle {
  data: BundleData
  manifest: ManifestEntry[]
  /** Absoluter Quellpfad zu einem Manifest-Pfad. */
  sourcePathOf(path: string): string
  totalBytes: number
}

const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,200}$/
const SENSITIVE_RE = /(^|\/)(\.env(\..*)?|.*\.pem|.*\.key|id_rsa|id_ed25519|\.npmrc|\.netrc)$/

// ---------------------------------------------------------------- Export

export async function exportBundle(opts: ExportOptions): Promise<ExportedBundle> {
  const db = opts.repo.db
  // "Ohne Projekt" shares the scratch folder with all chats: only individual chats move (threadScope),
  // never the hidden project as a whole
  const scope = opts.projectId === INBOX_PROJECT_ID ? [...new Set(opts.threadIds ?? [])] : null
  if (scope && !scope.length) throw new Error(t('No chats without a project selected'))
  if (!scope && opts.threadIds) throw new Error(t('Only chats without a project move as single threads'))
  // Shell of an individually shared piece: arrives via sync (share_pieces doesn't go along), never via handoff –
  // otherwise it would show up on the target device as an ordinary project
  if (isHull(opts.repo, opts.projectId)) throw new Error(t('Individually shared pieces reach your other devices through sync'))
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(opts.projectId) as Row | undefined
  if (!project) throw new Error(t('Project not found'))
  const location = String(project.location ?? 'local')
  if (location !== 'local') throw new Error(t('Device handoff is not supported yet for the location “{location}”', { location }))
  const projectPath = normalizeDir(String(project.path))
  if (!existsSync(projectPath)) throw new Error(t('Project folder missing: {path}', { path: projectPath }))
  const excludeDirs = opts.excludeDirs ?? DEFAULT_EXCLUDE_DIRS
  const tables = scope ? readThreadTables(opts.repo, scope) : readTables(opts.repo, opts.projectId)
  if (scope) {
    const found = new Map(tables.threads.map((t) => [String(t.id), t]))
    const missing = scope.filter((id) => !found.has(id))
    if (missing.length) throw new Error(t('Chat not found: {ids}', { ids: missing.join(', ') }))
    const locked = tables.threads.find((t) => t.locked_by_device)
    if (locked) throw new Error(t('“{title}” is running on {device} right now. Bring it back first', { title: String(locked.title), device: String(locked.locked_by_device) }))
  }

  const roots = workRoots(tables.threads, projectPath, opts.dataDir, !!scope)
  const artifactsDir = join(opts.dataDir, 'artifacts', opts.projectId)
  if (!scope && existsSync(artifactsDir)) roots.push({ key: 'artifacts', kind: 'artifacts', sourcePath: artifactsDir, partial: false })
  const artifactFileRoots = [...collectArtifactFileRoots(tables, opts.dataDir, roots)]
  artifactFileRoots.push(...collectAttachmentRoots(tables, opts.dataDir, [...roots, ...artifactFileRoots]))
  // Used library (v3): skills and plugins as their own roots (never deleting), connectors only as a description
  const lib = exportLibrary(opts.repo, opts.projectId, tables.threads.map((t) => String(t.id)), opts.dataDir, !!scope)
  const libraryRoots: BundleRoot[] = lib.roots.map((r) => ({ key: r.key, kind: r.kind, sourcePath: r.sourcePath, partial: true }))

  // Claude Code transcripts for --resume (coordinator + every thread session)
  const sessions: { sid: string; cwd: string }[] = []
  if (!scope && project.coordinator_session_id) sessions.push({ sid: String(project.coordinator_session_id), cwd: projectPath })
  for (const t of tables.threads) {
    if (t.session_id && (t.harness ?? 'claude-code') === 'claude-code')
      sessions.push({ sid: String(t.session_id), cwd: t.worktree_path ? normalizeDir(String(t.worktree_path)) : projectPath })
  }
  const missingTranscripts: string[] = []
  const claudeRoots = new Map<string, BundleRoot & { only: string[] }>()
  for (const s of sessions) {
    if (!SESSION_ID_RE.test(s.sid)) continue
    const found = findClaudeTranscript(opts.home, s.sid, s.cwd)
    if (!found) {
      missingTranscripts.push(s.sid)
      continue
    }
    let r = claudeRoots.get(found.dir)
    if (!r) {
      r = { key: `claude-${claudeRoots.size + 1}`, kind: 'claude', sourcePath: found.dir, partial: true, cwd: found.cwd, only: [] }
      claudeRoots.set(found.dir, r)
    }
    for (const n of [`${s.sid}.jsonl`, s.sid]) if (existsSync(join(found.dir, n)) && !r.only.includes(n)) r.only.push(n)
  }
  // The project's Claude Code memory (~/.claude/projects/<project folder>/memory, also applies to its worktrees) moves along
  const memHome = join(opts.home, '.claude', 'projects', claudeProjectDirName(projectPath))
  if (!scope && safeLstat(join(memHome, 'memory'))?.isDirectory()) {
    let r = claudeRoots.get(memHome)
    if (!r) {
      r = { key: `claude-${claudeRoots.size + 1}`, kind: 'claude', sourcePath: memHome, partial: true, cwd: projectPath, only: [] }
      claudeRoots.set(memHome, r)
    }
    if (!r.only.includes('memory')) r.only.push('memory')
  }

  // Manifest
  const manifest: ManifestEntry[] = []
  const sourceByPath = new Map<string, string>()
  const sensitiveFiles: string[] = []
  for (const root of roots) {
    manifest.push({ path: root.key, type: 'dir', size: 0, sha256: '', mode: lstatSync(root.sourcePath).mode & 0o7777 })
    for (const w of walkTree(root.sourcePath, { excludeDirs })) {
      const e = await toManifestEntry(root.key, w)
      manifest.push(e)
      sourceByPath.set(e.path, w.abs)
      if (w.type === 'file' && SENSITIVE_RE.test(w.rel) && !w.rel.startsWith('.git/')) sensitiveFiles.push(`${root.key}/${w.rel}`)
    }
  }
  for (const root of [...artifactFileRoots, ...claudeRoots.values(), ...libraryRoots] as (BundleRoot & { only?: string[] })[]) {
    const { only, ...plain } = root
    roots.push(plain)
    manifest.push({ path: root.key, type: 'dir', size: 0, sha256: '', mode: 0o755 })
    // Transcripts and library in full (a plugin needs e.g. its node_modules)
    const ownDirs = root.kind === 'claude' || root.kind === 'skill' || root.kind === 'plugin'
    for (const w of walkTree(root.sourcePath, { excludeDirs: ownDirs ? [] : excludeDirs, only })) {
      const e = await toManifestEntry(root.key, w)
      manifest.push(e)
      sourceByPath.set(e.path, w.abs)
    }
  }

  const data: BundleData = {
    format: 1,
    protocol: HANDOFF_PROTOCOL,
    exportedAt: nowIso(),
    sourceDevice: opts.deviceName,
    projectId: opts.projectId,
    location,
    source: { home: normalizeDir(opts.home), dataDir: normalizeDir(opts.dataDir), projectPath },
    roots,
    tables,
    resumeThreadIds: opts.resumeThreadIds ?? [],
    excludeDirs,
    notes: { sensitiveFiles, missingTranscripts },
    library: lib.library,
    ...(scope ? { threadScope: scope } : {})
  }
  return {
    data,
    manifest,
    totalBytes: manifest.reduce((s, e) => s + e.size, 0),
    sourcePathOf(path) {
      const abs = sourceByPath.get(path)
      if (!abs) throw new Error(t('Not in the manifest: {path}', { path }))
      return abs
    }
  }
}

/** Project folder and worktrees (without a project: no project folder, every chat brings its own folder as a root) */
function workRoots(threads: Row[], projectPath: string, dataDir: string, scoped: boolean): BundleRoot[] {
  const roots: BundleRoot[] = scoped ? [] : [{ key: 'project', kind: 'project', sourcePath: projectPath, partial: false }]
  const seenRoots = new Set(scoped ? [] : [projectPath])
  for (const t of threads) {
    // Without a project: always exactly the chat's own folder (worktree_path can also point to the whole scratch folder)
    const wt = scoped ? join(dataDir, 'scratch', String(t.id)) : t.worktree_path ? normalizeDir(String(t.worktree_path)) : null
    if (!wt || !existsSync(wt) || [...seenRoots].some((r) => isInside(wt, r))) continue
    seenRoots.add(wt)
    roots.push({ key: `wt-${keySafe(String(t.id))}`, kind: 'worktree', sourcePath: wt, partial: false, threadId: String(t.id) })
  }
  return roots
}

/** Only the folders of the work state, without contents: enough for the target to say what it would replace. */
export function describeWork(opts: ExportOptions): BundleData {
  const db = opts.repo.db
  const scope = opts.projectId === INBOX_PROJECT_ID ? [...new Set(opts.threadIds ?? [])] : null
  const projects = db.prepare('SELECT * FROM projects WHERE id = ?').all(opts.projectId) as Row[]
  const threads = (scope
    ? db.prepare('SELECT * FROM threads WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))').all(opts.projectId, JSON.stringify(scope))
    : db.prepare('SELECT * FROM threads WHERE project_id = ?').all(opts.projectId)) as Row[]
  const projectPath = normalizeDir(String(projects[0]?.path ?? ''))
  return {
    format: 1,
    protocol: HANDOFF_PROTOCOL,
    exportedAt: nowIso(),
    sourceDevice: opts.deviceName,
    projectId: opts.projectId,
    location: 'local',
    source: { home: normalizeDir(opts.home), dataDir: normalizeDir(opts.dataDir), projectPath },
    roots: workRoots(threads, projectPath, opts.dataDir, !!scope),
    tables: { ...(scope ? {} : { projects }), threads } as BundleData['tables'],
    resumeThreadIds: [],
    excludeDirs: opts.excludeDirs ?? DEFAULT_EXCLUDE_DIRS,
    notes: { sensitiveFiles: [], missingTranscripts: [] },
    ...(scope ? { threadScope: scope } : {})
  }
}

function keySafe(s: string): string {
  return s.replace(/[^A-Za-z0-9_-]/g, '_')
}

/** All DB rows of the project (raw rows, snake_case), incl. global memory documents and routing rules. */
export function readTables(repo: Repo, projectId: string): Record<TableName, Row[]> {
  const db = repo.db
  const all = (sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as Row[]
  const idsOf = (rows: Row[], col = 'id') => JSON.stringify(rows.map((r) => r[col]))
  const threads = all('SELECT * FROM threads WHERE project_id = ?', projectId)
  const threadIds = idsOf(threads)
  const docs = all('SELECT * FROM memory_docs WHERE project_id = ? OR project_id IS NULL', projectId)
  const artifacts = all('SELECT * FROM artifacts WHERE project_id = ?', projectId)
  const artifactIds = idsOf(artifacts)
  const hubDocs = all('SELECT * FROM hub_docs WHERE project_id = ?', projectId)
  const hubDocIds = idsOf(hubDocs)
  return {
    projects: all('SELECT * FROM projects WHERE id = ?', projectId),
    project_permissions: all('SELECT * FROM project_permissions WHERE project_id = ?', projectId),
    project_pins: all('SELECT * FROM project_pins WHERE project_id = ?', projectId),
    browser_origin_grants: all('SELECT * FROM browser_origin_grants WHERE project_id = ?', projectId),
    threads,
    thread_sessions: all('SELECT * FROM thread_sessions WHERE thread_id IN (SELECT value FROM json_each(?))', threadIds),
    messages: all('SELECT * FROM messages WHERE project_id = ?', projectId),
    checklist_items: all('SELECT * FROM checklist_items WHERE thread_id IN (SELECT value FROM json_each(?))', threadIds),
    decisions: all('SELECT * FROM decisions WHERE project_id = ?', projectId),
    memory_docs: docs,
    memory_versions: all('SELECT * FROM memory_versions WHERE doc_id IN (SELECT value FROM json_each(?))', idsOf(docs)),
    routing_rules: all('SELECT * FROM routing_rules WHERE project_id = ? OR project_id IS NULL', projectId),
    routing_suggestions: all('SELECT * FROM routing_suggestions WHERE project_id = ?', projectId),
    routing_decisions: all('SELECT * FROM routing_decisions WHERE project_id = ?', projectId),
    events: all('SELECT * FROM events WHERE project_id = ?', projectId),
    artifacts,
    hub_artifact_meta: all('SELECT * FROM hub_artifact_meta WHERE artifact_id IN (SELECT value FROM json_each(?))', artifactIds),
    hub_artifact_versions: all('SELECT * FROM hub_artifact_versions WHERE artifact_id IN (SELECT value FROM json_each(?))', artifactIds),
    hub_artifact_comments: all('SELECT * FROM hub_artifact_comments WHERE artifact_id IN (SELECT value FROM json_each(?))', artifactIds),
    hub_docs: hubDocs,
    hub_doc_versions: all('SELECT * FROM hub_doc_versions WHERE doc_id IN (SELECT value FROM json_each(?))', hubDocIds),
    hub_doc_comments: all('SELECT * FROM hub_doc_comments WHERE doc_id IN (SELECT value FROM json_each(?))', hubDocIds),
    hub_schedules: all('SELECT * FROM hub_schedules WHERE project_id = ?', projectId),
    settings: all(
      `SELECT * FROM settings WHERE ${SETTINGS_SCOPE_V3.replace(/json_each\(@pidThreads\)/g, 'json_each(@ids)')}`,
      // Library: pin and folder per artifact or doc ("doc:<id>"), see hub/library-prefs.ts
      { ids: threadIds, pid: projectId, libKeys: JSON.stringify([...artifacts.map((a) => a.id), ...hubDocs.map((d) => `doc:${d.id}`)]) }
    )
  }
}

/**
 * Settings of individual threads (without project keys like permission level or drafts – those stay device-specific).
 * @ids = thread IDs as JSON.
 */
const THREAD_SETTINGS_SCOPE = `(settings.key IN (SELECT 'threads.fallback.' || value FROM json_each(@ids) UNION SELECT 'threads.nextModel.' || value FROM json_each(@ids)
    UNION SELECT 'threads.skillsOff.' || value FROM json_each(@ids) UNION SELECT 'threads.pluginsOff.' || value FROM json_each(@ids)
    UNION SELECT 'mcp.alwaysAllow.' || value FROM json_each(@ids))
  OR EXISTS (SELECT 1 FROM json_each(@ids) t WHERE substr(settings.key, 1, length('threads.harnessModel.' || t.value || '.')) = 'threads.harnessModel.' || t.value || '.'))
  AND NOT EXISTS (SELECT 1 FROM threads x WHERE x.project_id <> @inbox AND x.id IN (SELECT value FROM json_each(@ids)))`
/** Selected IDs, as far as they don't belong to a real project here (missing IDs = newly arriving chats). */
const IDS = 'SELECT value FROM json_each(@ids) WHERE value NOT IN (SELECT id FROM threads WHERE project_id <> @inbox)'
/** Delete and read scope per table when only individual chats without a project move (@ids = thread IDs as JSON). */
const THREAD_SCOPED: Partial<Record<TableName, string>> = {
  threads: `id IN (${IDS})`,
  thread_sessions: `thread_id IN (${IDS})`,
  messages: `thread_id IN (${IDS})`,
  checklist_items: `thread_id IN (${IDS})`,
  decisions: `thread_id IN (${IDS})`,
  events: `thread_id IN (${IDS})`,
  routing_decisions: `thread_id IN (${IDS})`,
  artifacts: `thread_id IN (${IDS})`,
  hub_artifact_meta: `artifact_id IN (SELECT id FROM artifacts WHERE thread_id IN (${IDS}))`,
  hub_artifact_versions: `artifact_id IN (SELECT id FROM artifacts WHERE thread_id IN (${IDS}))`,
  hub_artifact_comments: `artifact_id IN (SELECT id FROM artifacts WHERE thread_id IN (${IDS}))`,
  settings: THREAD_SETTINGS_SCOPE
}

/** DB rows of individual chats without a project. Only these tables are in the working state; all others stay untouched at the target. */
export function readThreadTables(repo: Repo, threadIds: string[]): Record<TableName, Row[]> {
  const ids = JSON.stringify(threadIds)
  const out: Partial<Record<TableName, Row[]>> = {}
  for (const [t, where] of Object.entries(THREAD_SCOPED) as [TableName, string][]) {
    // Only rows of "Ohne Projekt": a foreign thread ID must not pull anything along from a project
    const own = t === 'threads' || t === 'messages' || t === 'decisions' || t === 'artifacts' ? ' AND project_id = @inbox' : ''
    out[t] = repo.db.prepare(`SELECT * FROM ${t} WHERE ${where}${own}`).all({ ids, inbox: INBOX_PROJECT_ID }) as Row[]
  }
  return out as Record<TableName, Row[]>
}

/**
 * Files of artifact versions that aren't already in another root (e.g. old artifacts directly
 * under <dataDir>/artifacts or absolute paths). A version folder (v<n>) goes along entirely, otherwise only the file.
 * Always partial: nothing next to it is deleted at the target.
 */
function collectArtifactFileRoots(tables: Record<TableName, Row[]>, dataDir: string, roots: BundleRoot[]): (BundleRoot & { only?: string[] })[] {
  const artifactsRoot = join(dataDir, 'artifacts')
  const out: (BundleRoot & { only?: string[] })[] = []
  const covered = (abs: string) => [...roots, ...out].some((r) => isInside(abs, r.sourcePath))
  const rows = [
    ...tables.artifacts.map((a) => ({ kind: a.kind, path: a.path })),
    ...tables.hub_artifact_versions.map((v) => ({ kind: v.kind, path: v.path }))
  ]
  for (const r of rows) {
    if (r.kind === 'link' || typeof r.path !== 'string' || !r.path) continue
    const file = isAbsolute(r.path) ? normalizeDir(r.path) : resolve(artifactsRoot, r.path)
    if (covered(file) || !safeLstat(file)?.isFile()) continue
    const dir = dirname(file)
    const whole = /^v\d+$/.test(basename(dir)) && dir !== artifactsRoot
    if (whole && !covered(dir)) {
      out.push({ key: `art-${out.length + 1}`, kind: 'artifact-file', sourcePath: dir, partial: true })
      continue
    }
    const same = out.find((o) => o.sourcePath === dir && o.only)
    if (same) {
      if (!same.only!.includes(basename(file))) same.only!.push(basename(file))
    } else out.push({ key: `art-${out.length + 1}`, kind: 'artifact-file', sourcePath: dir, partial: true, only: [basename(file)] })
  }
  return out
}

/** Files a message refers to: attachments of the user, images and videos a harness attached */
function attachedPaths(m: Row): string[] {
  if (m.kind === 'result_files') {
    try {
      const files = (JSON.parse(String(m.meta || '{}')) as { files?: unknown }).files
      return Array.isArray(files) ? files.map((f) => (f as { path?: unknown } | null)?.path).filter((p): p is string => typeof p === 'string') : []
    } catch {
      return []
    }
  }
  if (m.role !== 'user' || typeof m.content !== 'string') return []
  return splitAttachments(m.content).attachments.flatMap((a) => (a.kind === 'doc' ? [] : [a.path]))
}

/**
 * Attachments referenced by the project's messages that sit as a copy in the data folder
 * (<dataDir>/attachments/…/<random>/<name>). Every storage folder goes along entirely; at the target it lands under the same
 * relative path, the dataDir → dataDir rule rewrites the paths in the messages. References to originals
 * outside (older messages) stay as they are.
 */
export function collectAttachmentRoots(tables: Record<TableName, Row[]>, dataDir: string, roots: BundleRoot[]): (BundleRoot & { only?: string[] })[] {
  const base = join(dataDir, 'attachments')
  const out: (BundleRoot & { only?: string[] })[] = []
  const seen = new Set<string>()
  for (const m of tables.messages ?? []) {
    for (const path of attachedPaths(m)) {
      if (!isInside(path, base)) continue
      const dir = dirname(normalizeDir(path))
      // Only real storage folders (<project>/<month>/<random> or old-style <month>/<random>), never a whole collection folder
      if (relative(base, dir).split(sep).length < 2 || !/^[0-9a-f]{12}$/.test(basename(dir)) || seen.has(dir) || [...roots, ...out].some((r) => isInside(dir, r.sourcePath)) || !safeLstat(path)?.isFile()) continue
      seen.add(dir)
      out.push({ key: `att-${out.length + 1}`, kind: 'artifact-file', sourcePath: dir, partial: true })
    }
  }
  return out
}

/** Sucht <home>/.claude/projects/<kodierter cwd>/<sid>.jsonl, notfalls in allen Projektordnern. */
export function findClaudeTranscript(home: string, sid: string, cwd: string): { dir: string; cwd: string } | null {
  const base = join(home, '.claude', 'projects')
  const direct = join(base, claudeProjectDirName(cwd))
  if (existsSync(join(direct, `${sid}.jsonl`))) return { dir: direct, cwd }
  if (!existsSync(base)) return null
  for (const name of readdirSync(base)) {
    const dir = join(base, name)
    const f = join(dir, `${sid}.jsonl`)
    if (existsSync(f)) return { dir, cwd: readTranscriptCwd(f) ?? cwd }
  }
  return null
}

function readTranscriptCwd(file: string): string | null {
  try {
    const head = readFileSync(file, 'utf8').slice(0, 256 * 1024).split('\n').slice(0, 50)
    for (const line of head) {
      if (!line.trim()) continue
      const o = JSON.parse(line) as { cwd?: unknown }
      if (typeof o.cwd === 'string' && o.cwd.startsWith('/')) return o.cwd
    }
  } catch {
    /* unlesbar → Standard */
  }
  return null
}

// ---------------------------------------------------------------- Plan (on the target)

/** Computes where what belongs on this device. Used identically for offer and import. */
export function planImport(data: BundleData, target: TargetRoots, repo: Repo): ImportPlan {
  validateData(data)
  const home = normalizeDir(target.home)
  const dataDir = normalizeDir(target.dataDir)
  const src = data.source
  const existing = repo.getProject(data.projectId)

  const homeRelative = (p: string, fallback: string): string => (isInside(p, src.home) ? join(home, relative(src.home, p)) : fallback)

  // New here: into this device's default folder. Subfolders stay if the project already lies below it by its place in the home folder.
  const newProjectPath = (): string => {
    const byHome = homeRelative(src.projectPath, join(home, 'Leitstand-Projekte', basename(src.projectPath)))
    if (!target.projectsDir) return byHome
    const dir = normalizeDir(target.projectsDir)
    return byHome !== dir && isInside(byHome, dir) ? byHome : join(dir, basename(src.projectPath))
  }

  let projectPath = data.threadScope
    ? join(dataDir, 'scratch')
    : target.projectPath
      ? normalizeDir(target.projectPath)
      : existing
        ? normalizeDir(existing.path)
        : newProjectPath()
  if (!data.threadScope && !target.projectPath && !existing) projectPath = freeDir(projectPath)

  const rootTargets: Record<string, string> = {}
  const rules: PathRule[] = [{ from: src.projectPath, to: projectPath }]
  for (const r of data.roots) {
    if (r.kind === 'project') rootTargets[r.key] = projectPath
    else if (r.kind === 'artifacts') rootTargets[r.key] = join(dataDir, 'artifacts', data.projectId)
    else if (r.kind === 'artifact-file')
      rootTargets[r.key] = isInside(r.sourcePath, src.dataDir)
        ? join(dataDir, relative(src.dataDir, r.sourcePath))
        : homeRelative(r.sourcePath, join(dataDir, 'artifacts', data.projectId, '_extern', r.key))
    else if (r.kind === 'skill' || r.kind === 'plugin') rootTargets[r.key] = libraryRootTarget(data, r, dataDir)
    else if (r.kind === 'worktree' && data.threadScope) {
      // Without a project: only folders of selected chats, target always scratch/<id> (never the whole scratch folder)
      if (!r.threadId || !data.threadScope.includes(r.threadId)) throw new Error(t('Unexpected folder in the bundle: {key}', { key: r.key }))
      rootTargets[r.key] = join(dataDir, 'scratch', r.threadId)
    } else if (r.kind === 'worktree') {
      const known = r.threadId ? repo.getThread(r.threadId)?.worktreePath : null
      const t = known && existing
        ? normalizeDir(known)
        : isInside(r.sourcePath, src.dataDir)
          ? join(dataDir, relative(src.dataDir, r.sourcePath))
          : homeRelative(r.sourcePath, join(dataDir, 'worktrees', data.projectId, keySafe(r.threadId ?? r.key)))
      rootTargets[r.key] = t
    }
    if (r.kind !== 'claude' && r.kind !== 'skill' && r.kind !== 'plugin') rules.push({ from: r.sourcePath, to: rootTargets[r.key] })
  }
  rules.push({ from: src.dataDir, to: dataDir }, { from: src.home, to: home })
  const sorted = sortRules(rules)
  for (const r of data.roots) {
    if (r.kind !== 'claude') continue
    const cwd = rewritePath(r.cwd ?? src.projectPath, sorted)
    rootTargets[r.key] = join(home, '.claude', 'projects', claudeProjectDirName(cwd))
  }
  return { projectId: data.projectId, projectPath, rootTargets, rules: sorted, skipRoots: [...libraryRootsToSkip(repo, data.library, dataDir)] }
}

/** Target folder of a skill/plugin (the target's library); validateLibrary has already checked the names. */
function libraryRootTarget(data: BundleData, r: BundleRoot, dataDir: string): string {
  if (r.kind === 'skill') {
    const s = data.library?.skills.find((x) => x.rootKey === r.key)
    if (s) return join(dataDir, 'skills', s.name)
  } else {
    const p = data.library?.plugins.find((x) => x.rootKey === r.key)
    if (p) return join(dataDir, 'plugins', p.marketplace, p.name)
  }
  throw new Error(t('Invalid library root: {key}', { key: r.key }))
}

const isSkipped = (plan: ImportPlan, path: string): boolean => !!plan.skipRoots?.length && plan.skipRoots.includes(splitManifestPath(path).key)

/** Occupied, non-empty folder → append "-2", "-3" … so nothing foreign gets overwritten. */
function freeDir(p: string): string {
  const isFree = (x: string) => !existsSync(x) || (lstatSync(x).isDirectory() && readdirSync(x).length === 0)
  if (isFree(p)) return p
  for (let i = 2; i < 1000; i++) if (isFree(`${p}-${i}`)) return `${p}-${i}`
  throw new Error(t('No free target folder for {path}', { path: p }))
}

/** Without a project: every row must belong to one of the selected chats, settings only their own keys. */
function validateScopedRows(data: BundleData, scope: Set<string>): void {
  const bad = (table: string) => new Error(t('Bundle contains rows that don’t belong to it ({table})', { table }))
  const artifactIds = new Set<string>()
  for (const [t, rows] of Object.entries(data.tables) as [string, Row[] | undefined][]) {
    if (!Array.isArray(rows) || !rows.length) continue
    if (!(t in THREAD_SCOPED)) continue // is skipped on import anyway
    for (const r of rows) {
      if (t === 'threads') continue
      if (t === 'hub_artifact_meta' || t === 'hub_artifact_versions' || t === 'hub_artifact_comments') continue
      if (t === 'settings') {
        const k = String(r.key ?? '')
        const m = /^(?:threads\.(?:fallback|nextModel|skillsOff|pluginsOff)|mcp\.alwaysAllow)\.([A-Za-z0-9_-]+)$/.exec(k) ?? /^threads\.harnessModel\.([A-Za-z0-9_-]+)\./.exec(k)
        if (!m || !scope.has(m[1])) throw bad(t)
        continue
      }
      if (!scope.has(String(r.thread_id))) throw bad(t)
      if ((t === 'messages' || t === 'decisions' || t === 'artifacts' || t === 'events' || t === 'routing_decisions') && r.project_id !== INBOX_PROJECT_ID) throw bad(t)
      if (t === 'artifacts') artifactIds.add(String(r.id))
    }
  }
  for (const t of ['hub_artifact_meta', 'hub_artifact_versions', 'hub_artifact_comments'])
    for (const r of data.tables[t as TableName] ?? []) if (!artifactIds.has(String(r.artifact_id))) throw bad(t)
}

/** Built outside the import loop, whose loop variable `t` shadows the translation function. */
const overwriteError = (table: string): Error => new Error(t('Bundle would overwrite data that doesn’t belong to it ({table}). Handoff canceled', { table }))

function validateData(data: BundleData): void {
  if (data?.format !== 1) throw new Error(t('Unknown bundle format'))
  if (!data.projectId || !Array.isArray(data.roots) || !data.tables) throw new Error(t('Bundle incomplete'))
  if (data.threadScope !== undefined) {
    if (data.projectId !== INBOX_PROJECT_ID) throw new Error(t('Single chats only move without a project'))
    if (!Array.isArray(data.threadScope) || !data.threadScope.length || !data.threadScope.every((id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id)))
      throw new Error(t('Invalid chat selection'))
    const scope = new Set(data.threadScope)
    const rows = data.tables.threads ?? []
    if (rows.some((r) => !scope.has(String(r.id)) || r.project_id !== INBOX_PROJECT_ID)) throw new Error(t('Bundle contains threads that don’t belong to it'))
    if (rows.length !== scope.size) throw new Error(t('Bundle doesn’t match the chat selection'))
    validateScopedRows(data, scope)
  } else if (data.projectId === INBOX_PROJECT_ID) throw new Error(t('“No project” only moves as single chats'))
  validateLibrary(data.library)
  const keys = new Set<string>()
  for (const r of data.roots) {
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(r.key) || keys.has(r.key)) throw new Error(t('Invalid root: {key}', { key: r.key }))
    if (!BUNDLE_ROOT_KINDS.includes(r.kind)) throw new Error(t('Invalid root kind: {kind}', { kind: r.kind }))
    keys.add(r.key)
  }
  const projectRoots = data.roots.filter((r) => r.kind === 'project').length
  if (data.threadScope ? projectRoots !== 0 || data.roots.some((r) => r.kind === 'artifacts') : projectRoots !== 1) throw new Error(t('Bundle without a project folder'))
}

/** Zielpfad eines Manifest-Eintrags. */
export function targetPathOf(plan: ImportPlan, path: string): string {
  const { key, rel } = splitManifestPath(path)
  const root = plan.rootTargets[key]
  if (!root) throw new Error(t('Unknown root in the manifest: {key}', { key }))
  return safeJoin(root, rel)
}

export interface MissingBlob {
  sha256: string
  size: number
  /** Bereits empfangene Bytes (Wiederaufnahme). */
  offset: number
}

/** Difference approach: which contents is the target missing (neither in the staging area nor already at the destination)? */
export async function computeMissing(manifest: ManifestEntry[], plan: ImportPlan, blobDir: string): Promise<MissingBlob[]> {
  const bySha = new Map<string, ManifestEntry[]>()
  for (const e of manifest) {
    if (e.type !== 'file' || isSkipped(plan, e.path)) continue
    if (!/^[0-9a-f]{64}$/.test(e.sha256)) throw new Error(t('Invalid checksum: {path}', { path: e.path }))
    const list = bySha.get(e.sha256) ?? []
    list.push(e)
    bySha.set(e.sha256, list)
  }
  const missing: MissingBlob[] = []
  for (const [sha, entries] of bySha) {
    if (existsSync(join(blobDir, sha))) continue
    let present = false
    for (const e of entries) {
      if (await fileMatches(targetPathOf(plan, e.path), e.size, sha)) {
        present = true
        break
      }
    }
    if (present) continue
    const part = join(blobDir, `${sha}.part`)
    const offset = existsSync(part) ? lstatSync(part).size : 0
    missing.push({ sha256: sha, size: entries[0].size, offset: offset <= entries[0].size ? offset : 0 })
  }
  return missing
}

/**
 * What this device could not store from the working state: tables or fields with content that don't exist
 * here (yet) – typically when the target runs an older Leitstand version. Without this check
 * this data would be silently lost on import, and the source would be locked anyway.
 */
export function schemaGaps(repo: Repo, data: BundleData): string[] {
  const db = repo.db
  const gaps: string[] = []
  const known = new Set<string>(TABLE_ORDER)
  for (const [table, rows] of Object.entries(data.tables ?? {})) {
    if (!Array.isArray(rows) || !rows.length) continue
    if (!known.has(table) || !/^[a-z_]+$/.test(table)) {
      gaps.push(table)
      continue
    }
    const cols = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name))
    if (!cols.size) {
      gaps.push(table)
      continue
    }
    const missing = new Set<string>()
    for (const r of rows) for (const [k, v] of Object.entries(r)) if (v !== null && v !== undefined && !cols.has(k)) missing.add(k)
    for (const c of missing) gaps.push(`${table}.${c}`)
  }
  return gaps
}

export interface SpaceCheck {
  ok: boolean
  /** Required bytes per volume (staging area + import + reserve). */
  needed: number
  free: number
  path: string
}

/**
 * Is there enough space at the target? Received contents first sit in the staging area (dataDir) and are
 * copied to the destination on import – so twice on a shared volume, plus reserve.
 */
export function checkFreeSpace(plan: ImportPlan, dataDir: string, missingBytes: number, env: NodeJS.ProcessEnv = process.env): SpaceCheck {
  const staging = volumeSpace(dataDir, env)
  const project = volumeSpace(plan.projectPath, env)
  const checks =
    staging.dev === project.dev
      ? [{ ...staging, needed: missingBytes * 2 + FREE_SPACE_RESERVE, path: dataDir }]
      : [
          { ...staging, needed: missingBytes + FREE_SPACE_RESERVE, path: dataDir },
          { ...project, needed: missingBytes + FREE_SPACE_RESERVE, path: plan.projectPath }
        ]
  const bad = checks.find((c) => c.free < c.needed)
  const c = bad ?? checks[0]
  return { ok: !bad, needed: c.needed, free: c.free, path: c.path }
}

// ---------------------------------------------------------------- Import

export interface ImportInput {
  data: BundleData
  manifest: ManifestEntry[]
  /** Folder with received contents, file name = sha256. */
  blobDir: string
  plan?: ImportPlan
}

export interface ImportResult {
  projectId: string
  projectPath: string
  plan: ImportPlan
  resumeThreadIds: string[]
  written: number
  kept: number
  deleted: number
  warnings: string[]
}

export async function importBundle(input: ImportInput, target: TargetRoots, repo: Repo): Promise<ImportResult> {
  const { data, manifest, blobDir } = input
  const plan = input.plan ?? planImport(data, target, repo)
  const warnings: string[] = []
  const excludeDirs = [...new Set([...(data.excludeDirs ?? []), ...(target.excludeDirs ?? DEFAULT_EXCLUDE_DIRS)])]
  const byPath = new Map<string, ManifestEntry>()
  const bySha = new Map<string, ManifestEntry[]>()
  for (const e of manifest) {
    byPath.set(e.path, e)
    if (e.type === 'file') bySha.set(e.sha256, [...(bySha.get(e.sha256) ?? []), e])
  }

  // 1. Remove stale files in complete roots (rsync --delete, build folders stay)
  let deleted = 0
  for (const r of data.roots) {
    if (r.partial) continue
    const rootAbs = plan.rootTargets[r.key]
    if (!existsSync(rootAbs)) continue
    const removed: string[] = []
    for (const w of walkTree(rootAbs, { excludeDirs })) {
      if (removed.some((d) => w.rel.startsWith(d + '/'))) continue
      const e = byPath.get(`${r.key}/${w.rel}`)
      if (e && e.type === w.type) continue
      rmSync(w.abs, { recursive: true, force: true })
      if (w.type === 'dir') removed.push(w.rel)
      deleted++
    }
  }

  // 2. Write entries (the manifest is sorted parents first)
  let written = 0
  let kept = 0
  const dirModes: [string, number][] = []
  for (const e of manifest) {
    if (isSkipped(plan, e.path)) continue
    const dest = targetPathOf(plan, e.path)
    if (e.type === 'dir') {
      if (existsSync(dest) && !lstatSync(dest).isDirectory()) rmSync(dest, { force: true })
      mkdirSync(dest, { recursive: true })
      dirModes.push([dest, e.mode])
      continue
    }
    mkdirSync(dirname(dest), { recursive: true })
    if (e.type === 'symlink') {
      const cur = safeLstat(dest)
      if (cur?.isSymbolicLink() && readlinkSync(dest) === e.linkTarget) {
        kept++
        continue
      }
      if (cur) rmSync(dest, { recursive: true, force: true })
      symlinkSync(e.linkTarget ?? '', dest)
      written++
      continue
    }
    if (await fileMatches(dest, e.size, e.sha256)) {
      if ((lstatSync(dest).mode & 0o7777) !== e.mode) chmodSync(dest, e.mode)
      kept++
      continue
    }
    let blob = join(blobDir, e.sha256)
    if (!existsSync(blob)) {
      // computeMissing doesn't request a content if it already exists at the target under another path
      // (e.g. two git refs to the same commit). Then copy from there.
      const local = await findLocalCopy(plan, bySha.get(e.sha256) ?? [], e)
      if (!local) throw new Error(t('Content missing for {path}', { path: e.path }))
      blob = local
    }
    const cur = safeLstat(dest)
    if (cur?.isDirectory()) rmSync(dest, { recursive: true, force: true })
    const tmp = join(dirname(dest), `.${basename(dest)}.leitstand-tmp`)
    copyFileSync(blob, tmp)
    chmodSync(tmp, e.mode)
    renameSync(tmp, dest)
    written++
  }

  // 3. Adjust paths in transcripts and git references
  const rules = plan.rules
  const rewriteFile = (abs: string) => {
    const st = safeLstat(abs)
    if (!st?.isFile()) return
    const before = readFileSync(abs, 'utf8')
    const after = rewriteText(before, rules)
    if (after !== before) {
      chmodSync(abs, st.mode | 0o200)
      writeFileSync(abs, after)
      chmodSync(abs, st.mode & 0o7777)
    }
  }
  for (const r of data.roots) {
    if (r.kind !== 'claude') continue
    for (const e of manifest) if (e.type === 'file' && e.path.startsWith(r.key + '/') && e.path.endsWith('.jsonl')) rewriteFile(targetPathOf(plan, e.path))
  }
  const worktreeDirs = data.roots.filter((r) => r.kind === 'worktree').map((r) => plan.rootTargets[r.key])
  const gitWtDir = join(plan.projectPath, '.git', 'worktrees')
  if (existsSync(gitWtDir)) for (const n of readdirSync(gitWtDir)) rewriteFile(join(gitWtDir, n, 'gitdir'))
  for (const wt of worktreeDirs) rewriteFile(join(wt, '.git'))
  if (worktreeDirs.length && existsSync(join(plan.projectPath, '.git'))) {
    try {
      execFileSync('git', ['-C', plan.projectPath, 'worktree', 'repair', ...worktreeDirs], { stdio: 'pipe' })
    } catch (err) {
      warnings.push(`git worktree repair: ${(err as Error).message.split('\n')[0]}`)
    }
  }
  for (const [d, m] of dirModes.reverse()) {
    try {
      if ((lstatSync(d).mode & 0o7777) !== m) chmodSync(d, m)
    } catch {
      /* egal */
    }
  }

  // 4. Database: tables and library in one transaction (inner transactions become savepoints)
  const lib = repo.db.transaction(() => {
    importTables(repo, data, plan)
    if (!data.library || (data.protocol ?? 0) < 3) return null
    return importLibrary(repo, data.library, {
      projectId: data.projectId,
      threadIds: (data.tables.threads ?? []).map((t) => String(t.id)),
      dataDir: normalizeDir(target.dataDir),
      sourceDevice: data.sourceDevice,
      rewrite: (p) => rewritePath(p, plan.rules),
      skipRoots: plan.skipRoots,
      scoped: !!data.threadScope
    })
  })()
  if (lib) {
    warnings.push(...lib.warnings)
    if (lib.addedConnectors.length)
      warnings.push(t('Connectors carried over but still turned off here. Enter the credentials again or reconnect: {names}', { names: lib.addedConnectors.join(', ') }))
  }
  if (data.notes?.sensitiveFiles?.length)
    warnings.push(t('Transferred with the project folder (project content, no logins): {files}', { files: data.notes.sensitiveFiles.join(', ') }))
  if (data.notes?.missingTranscripts?.length) warnings.push(t('Claude transcripts not found: {ids}', { ids: data.notes.missingTranscripts.join(', ') }))

  return { projectId: data.projectId, projectPath: plan.projectPath, plan, resumeThreadIds: data.resumeThreadIds ?? [], written, kept, deleted, warnings }
}

/** Target file of another manifest entry with the same content that is already correct. */
async function findLocalCopy(plan: ImportPlan, same: ManifestEntry[], self: ManifestEntry): Promise<string | null> {
  for (const o of same) {
    if (o.path === self.path) continue
    const abs = targetPathOf(plan, o.path)
    if (await fileMatches(abs, o.size, o.sha256)) return abs
  }
  return null
}

function safeLstat(p: string) {
  try {
    return lstatSync(p)
  } catch {
    return null
  }
}

/**
 * Tables whose rows belong entirely to the project: stale rows at the target are deleted.
 * If a table is missing from the working state (older source device), the target stays untouched.
 */
const THREAD_IDS = 'SELECT id FROM threads WHERE project_id = @pid'
const ARTIFACT_IDS = 'SELECT id FROM artifacts WHERE project_id = @pid'
const HUB_DOC_IDS = 'SELECT id FROM hub_docs WHERE project_id = @pid'
/** Library keys of the project's artifacts and docs (like hub/library-prefs.ts). */
const LIBRARY_KEYS = `SELECT id AS k FROM artifacts WHERE project_id = @pid UNION SELECT 'doc:' || id FROM hub_docs WHERE project_id = @pid`
const PROJECT_SCOPED: Partial<Record<TableName, string>> = {
  project_permissions: 'project_id = @pid',
  project_pins: 'project_id = @pid',
  browser_origin_grants: 'project_id = @pid',
  threads: 'project_id = @pid',
  thread_sessions: `thread_id IN (${THREAD_IDS})`,
  messages: 'project_id = @pid',
  checklist_items: `thread_id IN (${THREAD_IDS})`,
  decisions: 'project_id = @pid',
  memory_docs: 'project_id = @pid',
  routing_rules: 'project_id = @pid',
  routing_suggestions: 'project_id = @pid',
  routing_decisions: 'project_id = @pid',
  events: 'project_id = @pid',
  artifacts: 'project_id = @pid',
  hub_artifact_meta: `artifact_id IN (${ARTIFACT_IDS})`,
  hub_artifact_versions: `artifact_id IN (${ARTIFACT_IDS})`,
  hub_artifact_comments: `artifact_id IN (${ARTIFACT_IDS})`,
  hub_docs: 'project_id = @pid',
  hub_doc_versions: `doc_id IN (${HUB_DOC_IDS})`,
  hub_doc_comments: `doc_id IN (${HUB_DOC_IDS})`,
  hub_schedules: 'project_id = @pid',
  settings: `key IN (SELECT 'threads.fallback.' || id FROM threads WHERE project_id = @pid UNION SELECT 'threads.nextModel.' || id FROM threads WHERE project_id = @pid
    UNION SELECT 'library.pin.' || k FROM (${LIBRARY_KEYS}) UNION SELECT 'library.folder.' || k FROM (${LIBRARY_KEYS}))`
}
/**
 * From v3 on, the device-independent settings of the project and its threads also move (permission level, "Always
 * allow", skill/plugin selection by name, model choice per harness). handoff/library.ts maps the connector selection
 * (device-specific IDs) by name. @pidThreads = thread IDs as JSON (when reading) or a subquery (target).
 */
const SETTINGS_SCOPE_V3 = `(settings.key IN (SELECT 'threads.fallback.' || value FROM json_each(@pidThreads) UNION SELECT 'threads.nextModel.' || value FROM json_each(@pidThreads)
    UNION SELECT 'threads.skillsOff.' || value FROM json_each(@pidThreads) UNION SELECT 'threads.pluginsOff.' || value FROM json_each(@pidThreads)
    UNION SELECT 'mcp.alwaysAllow.' || value FROM json_each(@pidThreads)
    UNION SELECT 'library.pin.' || value FROM json_each(@libKeys) UNION SELECT 'library.folder.' || value FROM json_each(@libKeys)
    UNION SELECT 'permissions.level.' || @pid UNION SELECT 'drafts.skillsOff.' || @pid UNION SELECT 'drafts.pluginsOff.' || @pid
    UNION SELECT 'projects.coordinatorSkillsOff.' || @pid UNION SELECT 'coordinator.toolsSig.' || @pid || '.claude-code')
  OR EXISTS (SELECT 1 FROM json_each(@pidThreads) t WHERE substr(settings.key, 1, length('threads.harnessModel.' || t.value || '.')) = 'threads.harnessModel.' || t.value || '.'))`
/** Delete scope of the settings at the target, depending on the source's protocol (older source → only its scope). */
function settingsScopeFor(protocol: number): string {
  if (protocol < 3) return PROJECT_SCOPED.settings!
  return SETTINGS_SCOPE_V3.replace(/json_each\(@pidThreads\)/g, `json_each((SELECT json_group_array(id) FROM threads WHERE project_id = @pid))`).replace(
    /json_each\(@libKeys\)/g,
    `json_each((SELECT json_group_array(k) FROM (${LIBRARY_KEYS})))`
  )
}
/** Primary key, if not `id`. */
const KEY_COLUMNS: Partial<Record<TableName, string[]>> = {
  project_permissions: ['project_id'],
  project_pins: ['project_id', 'path'],
  browser_origin_grants: ['project_id', 'site'],
  thread_sessions: ['thread_id', 'harness'],
  hub_artifact_meta: ['artifact_id'],
  settings: ['key']
}
const keyColumnsOf = (t: TableName) => KEY_COLUMNS[t] ?? ['id']
const JSON_COLUMNS: Partial<Record<TableName, string[]>> = { messages: ['meta'], decisions: ['meta'], events: ['payload'], project_permissions: ['data'] }
/** Columns with a single path (absolute or relative to <dataDir>/artifacts; relative ones stay unchanged). */
const PATH_COLUMNS: Partial<Record<TableName, string[]>> = { threads: ['worktree_path'], artifacts: ['path'], hub_artifact_versions: ['path'] }

function importTables(repo: Repo, data: BundleData, plan: ImportPlan): void {
  const db = repo.db
  const columnsOf = (t: string) => new Set((db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name))
  const pid = data.projectId
  const rowKey = (t: TableName, r: Row) => JSON.stringify(keyColumnsOf(t).map((k) => r[k] ?? null))
  const scope = data.threadScope
  db.transaction(() => {
    if (scope) {
      // A selected ID that belongs to a real project here must never be overwritten
      const clash = db.prepare('SELECT id FROM threads WHERE project_id <> ? AND id IN (SELECT value FROM json_each(?))').get(pid, JSON.stringify(scope))
      if (clash) throw new Error(t('A selected chat belongs to a project here. Handoff canceled'))
      // Chats without a project: only create the hidden project here if it's missing – never overwrite it with the source's row
      if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(pid)) repo.createProject({ id: pid, name: INBOX_NAME, path: plan.projectPath, color: INBOX_COLOR })
    } else {
      const [projectRow] = data.tables.projects
      if (!projectRow || projectRow.id !== pid) throw new Error(t('Project row missing in the bundle'))
      // Pinning belongs to each device: a pin set here stays, the source's only counts for a project that is new here
      const here = repo.getProject(pid)
      const pinned = takePeerPin(repo, pid) || (here && !here.archived ? here.pinned : !!projectRow.pinned)
      upsert('projects', { ...projectRow, path: plan.projectPath, pinned: pinned ? 1 : 0, locked_by_device: null, locked_at: null })
    }
    for (const t of TABLE_ORDER) {
      if (t === 'projects') continue
      if (!columnsOf(t).size) continue // Table doesn't exist on this device (yet)
      if (!Array.isArray(data.tables[t])) continue // older source device doesn't know the table → target stays
      if (scope && !THREAD_SCOPED[t]) continue // without a project: only tables of individual threads
      const rows = data.tables[t]
      const where = scope ? THREAD_SCOPED[t] : t === 'settings' ? settingsScopeFor(data.protocol ?? 1) : PROJECT_SCOPED[t]
      if (where) {
        const keep = new Set(rows.map((r) => rowKey(t, r)))
        const params = scope ? { ids: JSON.stringify(scope), inbox: INBOX_PROJECT_ID } : { pid }
        const existing = db.prepare(`SELECT rowid AS _rid, ${keyColumnsOf(t).join(', ')} FROM ${t} WHERE ${where}`).all(params) as Row[]
        const del = db.prepare(`DELETE FROM ${t} WHERE rowid = ?`)
        for (const e of existing) if (!keep.has(rowKey(t, e))) del.run(e._rid)
      }
      // Without a project: never overwrite a row whose key already exists here outside the selected chats
      const outside = scope && where ? db.prepare(`SELECT 1 FROM ${t} WHERE ${keyColumnsOf(t).map((k) => `${k} = @k_${k}`).join(' AND ')} AND NOT (${where})`) : null
      for (const raw of rows) {
        if (outside && outside.get({ ids: JSON.stringify(scope), inbox: INBOX_PROJECT_ID, ...Object.fromEntries(keyColumnsOf(t).map((k) => [`k_${k}`, raw[k] ?? null])) }))
          throw overwriteError(t)
        const row = transformRow(t, raw, plan)
        if (t === 'memory_docs' && !mergeDocSlug(row)) continue
        if (t === 'memory_versions' && !db.prepare('SELECT 1 FROM memory_docs WHERE id = ?').get(row.doc_id)) continue
        upsert(t, row, keyColumnsOf(t))
      }
    }
  })()

  function upsert(table: string, row: Row, conflict: string[] = ['id']): void {
    const cols = columnsOf(table)
    const keys = Object.keys(row).filter((k) => cols.has(k))
    const updates = keys.filter((k) => !conflict.includes(k)).map((k) => `${k} = excluded.${k}`)
    db.prepare(
      `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((k) => '@' + k).join(', ')})
       ON CONFLICT(${conflict.join(', ')}) DO ${updates.length ? 'UPDATE SET ' + updates.join(', ') : 'NOTHING'}`
    ).run(Object.fromEntries(keys.map((k) => [k, row[k] as unknown])))
  }

  /**
   * memory_docs has a unique slug per project. A global document with the same slug but a
   * different ID at the target: the newer content wins and lands in the existing document (a new version).
   */
  function mergeDocSlug(row: Row): boolean {
    const other = db
      .prepare('SELECT * FROM memory_docs WHERE IFNULL(project_id, \'\') = IFNULL(?, \'\') AND slug = ? AND id <> ?')
      .get(row.project_id ?? null, row.slug, row.id) as Row | undefined
    if (!other) return true
    if (row.project_id) {
      db.prepare('DELETE FROM memory_docs WHERE id = ?').run(other.id)
      return true
    }
    if (String(row.updated_at) > String(other.updated_at) && row.content !== other.content) {
      const version = Number(other.version) + 1
      db.prepare('UPDATE memory_docs SET content = ?, title = ?, version = ?, updated_at = ? WHERE id = ?').run(row.content, row.title, version, row.updated_at, other.id)
      db.prepare('INSERT INTO memory_versions (id, doc_id, version, content, author, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        `mv_handoff_${String(row.id)}_${version}`,
        other.id,
        version,
        row.content,
        `handoff:${data.sourceDevice}`,
        nowIso()
      )
    }
    return false
  }
}

/** Free text with paths (tool results like "File … written"): only replace paths at word boundaries. */
const TEXT_COLUMNS: Partial<Record<TableName, string[]>> = { messages: ['content'] }

function isJson(s: string): boolean {
  try {
    JSON.parse(s)
    return true
  } catch {
    return false
  }
}

function transformRow(t: TableName, raw: Row, plan: ImportPlan): Row {
  const row: Row = { ...raw }
  for (const c of PATH_COLUMNS[t] ?? []) if (typeof row[c] === 'string') row[c] = rewritePath(row[c] as string, plan.rules)
  // Recompute schedules at the target from now on (the tick fills in next_run_at) – no catching up on missed runs
  if (t === 'hub_schedules') row.next_run_at = null
  for (const c of JSON_COLUMNS[t] ?? []) {
    if (typeof row[c] !== 'string') continue
    try {
      // First whole values (path at the start), then paths anywhere in the text – also in embedded JSON strings
      // like meta.input of the tool messages. The result must remain valid JSON, otherwise the first step stands.
      const deep = JSON.stringify(rewriteDeep(JSON.parse(row[c] as string), plan.rules))
      const text = rewriteText(deep, plan.rules)
      row[c] = isJson(text) ? text : deep
    } catch {
      /* not JSON → unchanged */
    }
  }
  for (const c of TEXT_COLUMNS[t] ?? []) if (typeof row[c] === 'string') row[c] = rewriteText(row[c] as string, plan.rules)
  return row
}

/** Removes the staging area after a successful import. */
export function clearBlobDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}
