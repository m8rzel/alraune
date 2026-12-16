// Arbeitsstand packen und einspielen – unabhängig vom Netz.
// Export: DB-Zeilen des Projekts + Manifest aller Dateien (Projektordner, Worktrees, Artefakte,
// Claude-Code-Transkripte). Import: Dateien aus einem Blob-Ordner (Dateiname = sha256) an die
// Zielorte schreiben, Pfade anpassen, git-Worktrees reparieren, DB-Zeilen per Upsert übernehmen.
// Logins und Schlüssel (~/.claude.json, Schlüsselbund, …) werden nie eingesammelt.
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
import { basename, dirname, join, relative } from 'node:path'
import { nowIso } from '../db/db'
import type { Repo } from '../db/repo'
import { fileMatches, toManifestEntry, walkTree } from './files'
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
  DEFAULT_EXCLUDE_DIRS,
  TABLE_ORDER,
  type BundleData,
  type BundleRoot,
  type ImportPlan,
  type ManifestEntry,
  type Row,
  type TableName,
  type TargetRoots
} from './types'

export interface ExportOptions {
  repo: Repo
  projectId: string
  dataDir: string
  /** Home-Verzeichnis (für Tests injizierbar; nie das echte ~/.claude in Tests anfassen). */
  home: string
  deviceName: string
  excludeDirs?: string[]
  resumeThreadIds?: string[]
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
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(opts.projectId) as Row | undefined
  if (!project) throw new Error('Projekt nicht gefunden')
  const location = String(project.location ?? 'local')
  if (location !== 'local') throw new Error(`Gerätewechsel für Arbeitsort „${location}“ wird noch nicht unterstützt`)
  const projectPath = normalizeDir(String(project.path))
  if (!existsSync(projectPath)) throw new Error(`Projektordner fehlt: ${projectPath}`)
  const excludeDirs = opts.excludeDirs ?? DEFAULT_EXCLUDE_DIRS
  const tables = readTables(opts.repo, opts.projectId)

  // Wurzeln
  const roots: BundleRoot[] = [{ key: 'project', kind: 'project', sourcePath: projectPath, partial: false }]
  const seenRoots = new Set([projectPath])
  for (const t of tables.threads) {
    const wt = t.worktree_path ? normalizeDir(String(t.worktree_path)) : null
    if (!wt || !existsSync(wt) || [...seenRoots].some((r) => isInside(wt, r))) continue
    seenRoots.add(wt)
    roots.push({ key: `wt-${keySafe(String(t.id))}`, kind: 'worktree', sourcePath: wt, partial: false, threadId: String(t.id) })
  }
  const artifactsDir = join(opts.dataDir, 'artifacts', opts.projectId)
  if (existsSync(artifactsDir)) roots.push({ key: 'artifacts', kind: 'artifacts', sourcePath: artifactsDir, partial: false })

  // Claude-Code-Transkripte für --resume (Koordinator + jede Thread-Sitzung)
  const sessions: { sid: string; cwd: string }[] = []
  if (project.coordinator_session_id) sessions.push({ sid: String(project.coordinator_session_id), cwd: projectPath })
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
  for (const root of claudeRoots.values()) {
    const { only, ...plain } = root
    roots.push(plain)
    manifest.push({ path: root.key, type: 'dir', size: 0, sha256: '', mode: 0o755 })
    for (const w of walkTree(root.sourcePath, { excludeDirs: [], only })) {
      const e = await toManifestEntry(root.key, w)
      manifest.push(e)
      sourceByPath.set(e.path, w.abs)
    }
  }

  const data: BundleData = {
    format: 1,
    exportedAt: nowIso(),
    sourceDevice: opts.deviceName,
    projectId: opts.projectId,
    location,
    source: { home: normalizeDir(opts.home), dataDir: normalizeDir(opts.dataDir), projectPath },
    roots,
    tables,
    resumeThreadIds: opts.resumeThreadIds ?? [],
    excludeDirs,
    notes: { sensitiveFiles, missingTranscripts }
  }
  return {
    data,
    manifest,
    totalBytes: manifest.reduce((s, e) => s + e.size, 0),
    sourcePathOf(path) {
      const abs = sourceByPath.get(path)
      if (!abs) throw new Error(`Nicht im Manifest: ${path}`)
      return abs
    }
  }
}

function keySafe(s: string): string {
  return s.replace(/[^A-Za-z0-9_-]/g, '_')
}

/** Alle DB-Zeilen des Projekts (Rohzeilen, snake_case), inkl. globaler Memory-Dokumente und Routing-Regeln. */
export function readTables(repo: Repo, projectId: string): Record<TableName, Row[]> {
  const db = repo.db
  const all = (sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as Row[]
  const threads = all('SELECT * FROM threads WHERE project_id = ?', projectId)
  const threadIds = JSON.stringify(threads.map((t) => t.id))
  const docs = all('SELECT * FROM memory_docs WHERE project_id = ? OR project_id IS NULL', projectId)
  return {
    projects: all('SELECT * FROM projects WHERE id = ?', projectId),
    threads,
    messages: all('SELECT * FROM messages WHERE project_id = ?', projectId),
    checklist_items: all('SELECT * FROM checklist_items WHERE thread_id IN (SELECT value FROM json_each(?))', threadIds),
    decisions: all('SELECT * FROM decisions WHERE project_id = ?', projectId),
    memory_docs: docs,
    memory_versions: all('SELECT * FROM memory_versions WHERE doc_id IN (SELECT value FROM json_each(?))', JSON.stringify(docs.map((d) => d.id))),
    routing_rules: all('SELECT * FROM routing_rules WHERE project_id = ? OR project_id IS NULL', projectId),
    routing_suggestions: all('SELECT * FROM routing_suggestions WHERE project_id = ?', projectId),
    routing_decisions: all('SELECT * FROM routing_decisions WHERE project_id = ?', projectId),
    events: all('SELECT * FROM events WHERE project_id = ?', projectId),
    artifacts: all('SELECT * FROM artifacts WHERE project_id = ?', projectId)
  }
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

// ---------------------------------------------------------------- Plan (auf dem Ziel)

/** Berechnet, wohin auf diesem Gerät was gehört. Wird bei Angebot und Import identisch benutzt. */
export function planImport(data: BundleData, target: TargetRoots, repo: Repo): ImportPlan {
  validateData(data)
  const home = normalizeDir(target.home)
  const dataDir = normalizeDir(target.dataDir)
  const src = data.source
  const existing = repo.getProject(data.projectId)

  const homeRelative = (p: string, fallback: string): string => (isInside(p, src.home) ? join(home, relative(src.home, p)) : fallback)

  let projectPath = target.projectPath ? normalizeDir(target.projectPath) : existing ? normalizeDir(existing.path) : homeRelative(src.projectPath, join(home, 'Leitstand-Projekte', basename(src.projectPath)))
  if (!target.projectPath && !existing) projectPath = freeDir(projectPath)

  const rootTargets: Record<string, string> = {}
  const rules: PathRule[] = [{ from: src.projectPath, to: projectPath }]
  for (const r of data.roots) {
    if (r.kind === 'project') rootTargets[r.key] = projectPath
    else if (r.kind === 'artifacts') rootTargets[r.key] = join(dataDir, 'artifacts', data.projectId)
    else if (r.kind === 'worktree') {
      const known = r.threadId ? repo.getThread(r.threadId)?.worktreePath : null
      const t = known && existing
        ? normalizeDir(known)
        : isInside(r.sourcePath, src.dataDir)
          ? join(dataDir, relative(src.dataDir, r.sourcePath))
          : homeRelative(r.sourcePath, join(dataDir, 'worktrees', data.projectId, keySafe(r.threadId ?? r.key)))
      rootTargets[r.key] = t
    }
    if (r.kind !== 'claude') rules.push({ from: r.sourcePath, to: rootTargets[r.key] })
  }
  rules.push({ from: src.dataDir, to: dataDir }, { from: src.home, to: home })
  const sorted = sortRules(rules)
  for (const r of data.roots) {
    if (r.kind !== 'claude') continue
    const cwd = rewritePath(r.cwd ?? src.projectPath, sorted)
    rootTargets[r.key] = join(home, '.claude', 'projects', claudeProjectDirName(cwd))
  }
  return { projectId: data.projectId, projectPath, rootTargets, rules: sorted }
}

/** Belegter, nicht leerer Ordner → "-2", "-3" … anhängen, damit nichts Fremdes überschrieben wird. */
function freeDir(p: string): string {
  const isFree = (x: string) => !existsSync(x) || (lstatSync(x).isDirectory() && readdirSync(x).length === 0)
  if (isFree(p)) return p
  for (let i = 2; i < 1000; i++) if (isFree(`${p}-${i}`)) return `${p}-${i}`
  throw new Error(`Kein freier Zielordner für ${p}`)
}

function validateData(data: BundleData): void {
  if (data?.format !== 1) throw new Error('Unbekanntes Format des Arbeitsstands')
  if (!data.projectId || !Array.isArray(data.roots) || !data.tables) throw new Error('Arbeitsstand unvollständig')
  const keys = new Set<string>()
  for (const r of data.roots) {
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(r.key) || keys.has(r.key)) throw new Error(`Ungültige Wurzel: ${r.key}`)
    if (!['project', 'worktree', 'artifacts', 'claude'].includes(r.kind)) throw new Error(`Ungültige Wurzelart: ${r.kind}`)
    keys.add(r.key)
  }
  if (data.roots.filter((r) => r.kind === 'project').length !== 1) throw new Error('Arbeitsstand ohne Projektordner')
}

/** Zielpfad eines Manifest-Eintrags. */
export function targetPathOf(plan: ImportPlan, path: string): string {
  const { key, rel } = splitManifestPath(path)
  const root = plan.rootTargets[key]
  if (!root) throw new Error(`Unbekannte Wurzel im Manifest: ${key}`)
  return safeJoin(root, rel)
}

export interface MissingBlob {
  sha256: string
  size: number
  /** Bereits empfangene Bytes (Wiederaufnahme). */
  offset: number
}

/** Unterschied-Ansatz: welche Inhalte fehlen dem Ziel (weder im Zwischenlager noch schon am Zielort)? */
export async function computeMissing(manifest: ManifestEntry[], plan: ImportPlan, blobDir: string): Promise<MissingBlob[]> {
  const bySha = new Map<string, ManifestEntry[]>()
  for (const e of manifest) {
    if (e.type !== 'file') continue
    if (!/^[0-9a-f]{64}$/.test(e.sha256)) throw new Error(`Ungültige Prüfsumme: ${e.path}`)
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

// ---------------------------------------------------------------- Import

export interface ImportInput {
  data: BundleData
  manifest: ManifestEntry[]
  /** Ordner mit empfangenen Inhalten, Dateiname = sha256. */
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
  for (const e of manifest) byPath.set(e.path, e)

  // 1. Veraltete Dateien in vollständigen Wurzeln entfernen (rsync --delete, Build-Ordner bleiben)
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

  // 2. Einträge schreiben (Manifest ist eltern-zuerst sortiert)
  let written = 0
  let kept = 0
  const dirModes: [string, number][] = []
  for (const e of manifest) {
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
    const blob = join(blobDir, e.sha256)
    if (!existsSync(blob)) throw new Error(`Inhalt fehlt für ${e.path}`)
    const cur = safeLstat(dest)
    if (cur?.isDirectory()) rmSync(dest, { recursive: true, force: true })
    const tmp = join(dirname(dest), `.${basename(dest)}.leitstand-tmp`)
    copyFileSync(blob, tmp)
    chmodSync(tmp, e.mode)
    renameSync(tmp, dest)
    written++
  }

  // 3. Pfade in Transkripten und git-Verweisen anpassen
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

  // 4. Datenbank
  importTables(repo, data, plan)
  if (data.notes?.sensitiveFiles?.length)
    warnings.push(`Im Projektordner mitübertragen (Projektinhalt, keine Logins): ${data.notes.sensitiveFiles.join(', ')}`)
  if (data.notes?.missingTranscripts?.length) warnings.push(`Claude-Transkripte nicht gefunden: ${data.notes.missingTranscripts.join(', ')}`)

  return { projectId: data.projectId, projectPath: plan.projectPath, plan, resumeThreadIds: data.resumeThreadIds ?? [], written, kept, deleted, warnings }
}

function safeLstat(p: string) {
  try {
    return lstatSync(p)
  } catch {
    return null
  }
}

/** Tabellen, deren Zeilen ganz zum Projekt gehören (veraltete Zeilen am Ziel werden gelöscht). */
const PROJECT_SCOPED: Partial<Record<TableName, string>> = {
  threads: 'project_id = @pid',
  messages: 'project_id = @pid',
  checklist_items: 'thread_id IN (SELECT id FROM threads WHERE project_id = @pid)',
  decisions: 'project_id = @pid',
  memory_docs: 'project_id = @pid',
  routing_rules: 'project_id = @pid',
  routing_suggestions: 'project_id = @pid',
  routing_decisions: 'project_id = @pid',
  events: 'project_id = @pid',
  artifacts: 'project_id = @pid'
}
const JSON_COLUMNS: Partial<Record<TableName, string[]>> = { messages: ['meta'], decisions: ['meta'], events: ['payload'] }

function importTables(repo: Repo, data: BundleData, plan: ImportPlan): void {
  const db = repo.db
  const columnsOf = (t: string) => new Set((db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name))
  const pid = data.projectId
  db.transaction(() => {
    const [projectRow] = data.tables.projects
    if (!projectRow || projectRow.id !== pid) throw new Error('Projektzeile fehlt im Arbeitsstand')
    upsert('projects', { ...projectRow, path: plan.projectPath, locked_by_device: null, locked_at: null })
    for (const t of TABLE_ORDER) {
      if (t === 'projects') continue
      const rows = data.tables[t] ?? []
      const where = PROJECT_SCOPED[t]
      if (where) {
        const ids = JSON.stringify(rows.map((r) => r.id))
        db.prepare(`DELETE FROM ${t} WHERE ${where} AND id NOT IN (SELECT value FROM json_each(@ids))`).run({ pid, ids })
      }
      for (const raw of rows) {
        const row = transformRow(t, raw, plan)
        if (t === 'memory_docs' && !mergeDocSlug(row)) continue
        if (t === 'memory_versions' && !db.prepare('SELECT 1 FROM memory_docs WHERE id = ?').get(row.doc_id)) continue
        upsert(t, row)
      }
    }
  })()

  function upsert(table: string, row: Row): void {
    const cols = columnsOf(table)
    const keys = Object.keys(row).filter((k) => cols.has(k))
    const updates = keys.filter((k) => k !== 'id').map((k) => `${k} = excluded.${k}`)
    db.prepare(
      `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((k) => '@' + k).join(', ')})
       ON CONFLICT(id) DO ${updates.length ? 'UPDATE SET ' + updates.join(', ') : 'NOTHING'}`
    ).run(Object.fromEntries(keys.map((k) => [k, row[k] as unknown])))
  }

  /**
   * memory_docs hat einen eindeutigen Slug je Projekt. Ein globales Dokument mit gleichem Slug, aber
   * anderer ID am Ziel: der neuere Inhalt gewinnt und landet im bestehenden Dokument (eine neue Version).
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

function transformRow(t: TableName, raw: Row, plan: ImportPlan): Row {
  const row: Row = { ...raw }
  if (t === 'threads' && typeof row.worktree_path === 'string') row.worktree_path = rewritePath(row.worktree_path, plan.rules)
  if (t === 'artifacts' && typeof row.path === 'string') row.path = rewritePath(row.path, plan.rules)
  for (const c of JSON_COLUMNS[t] ?? []) {
    if (typeof row[c] !== 'string') continue
    try {
      row[c] = JSON.stringify(rewriteDeep(JSON.parse(row[c] as string), plan.rules))
    } catch {
      /* kein JSON → unverändert */
    }
  }
  return row
}

/** Entfernt das Zwischenlager nach erfolgreichem Import. */
export function clearBlobDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}
