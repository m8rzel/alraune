// Speicheranzeige je Projekt im Datenordner und Aufräumen verwaister Worktrees.
// Größen per `du -sk` (eigener Prozess, blockiert den Hauptprozess nicht; folgt keinen Symlinks).
// Aufräumen entfernt ausschließlich Ordner unter <dataDir>/worktrees/<projectId>/, die
//   - von keinem Thread mehr genutzt werden,
//   - von git als Neben-Worktree registriert sind (nie der Haupt-Worktree, nie der Projektordner),
//   - einen eigenen leitstand/*-Branch ausgecheckt haben,
//   - keine uncommitteten oder ungetrackten Dateien haben.
// Entfernt wird mit `git worktree remove` ohne --force; der Branch bleibt erhalten (Commits gehen nicht verloren).
import { execFile } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import type { ProjectStorage, StorageEntry, WorktreeCleanResult, WorktreeInfo } from '@shared/api/project-tools'
import type { Thread } from '@shared/types'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { childPathEnv } from '../harness/util'
import { git } from '../review/git'
import { displayTitle } from '@shared/notice-text'
import { t, tn } from '@shared/i18n'

const real = (p: string): string => {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}
const inside = (p: string, root: string) => p === root || p.startsWith(root + sep)

/** Größe mehrerer Pfade in Byte per `du -sk` (fehlende Pfade = 0). Läuft als eigener Prozess. */
export function duBytes(paths: string[]): Promise<Map<string, number>> {
  const existing = paths.filter((p) => existsSync(p))
  const res = new Map<string, number>(paths.map((p) => [p, 0]))
  if (!existing.length) return Promise.resolve(res)
  return new Promise((done) => {
    execFile('/usr/bin/du', ['-sk', '--', ...existing], { timeout: 120000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, PATH: childPathEnv() } }, (_err, stdout) => {
      // du meldet bei unlesbaren Unterordnern einen Fehlercode, liefert aber trotzdem Summen
      for (const line of String(stdout).split('\n')) {
        const m = line.match(/^(\d+)\t(.+)$/)
        if (m && res.has(m[2])) res.set(m[2], Number(m[1]) * 1024)
      }
      done(res)
    })
  })
}

async function fileBytes(paths: string[]): Promise<number> {
  let sum = 0
  for (const p of paths) {
    try {
      const st = await stat(p)
      if (st.isFile()) sum += st.size
    } catch {
      /* fehlt – zählt nicht */
    }
  }
  return sum
}

/** Neben-Worktrees laut git (ohne den ersten = Haupt-Worktree), realpath. */
async function registeredWorktrees(cwd: string): Promise<{ main: string | null; others: Map<string, string | null> } | null> {
  const r = await git(cwd, ['worktree', 'list', '--porcelain'])
  if (!r.ok) return null
  const others = new Map<string, string | null>()
  let main: string | null = null
  let cur: string | null = null
  for (const line of r.out.split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = real(line.slice(9))
      if (main === null) main = cur
      else others.set(cur, null)
    } else if (line.startsWith('branch ') && cur && cur !== main) others.set(cur, line.slice(7).replace(/^refs\/heads\//, ''))
  }
  return { main, others }
}

/** Prüft einen Worktree-Ordner auf Entfernbarkeit (ohne etwas zu ändern). */
export async function inspectWorktree(dir: string, threads: Thread[], projectPath: string): Promise<Omit<WorktreeInfo, 'bytes'> & { repoMain?: string }> {
  const name = basename(dir)
  const realDir = real(dir)
  const owner = threads.find((t) => t.worktreePath && inside(real(t.worktreePath), realDir)) ?? null
  const byId = threads.find((t) => t.id === name) ?? null
  const base = { path: dir, name, threadId: (owner ?? byId)?.id ?? null, threadTitle: (owner ?? byId) ? displayTitle((owner ?? byId)!.title) : null }
  if (owner) return { ...base, inUse: true, branch: owner.branch, removable: false, reason: t('Used by the thread.') }
  const no = (reason: string, branch: string | null = null) => ({ ...base, inUse: false, branch, removable: false, reason })
  if (!existsSync(join(dir, '.git'))) return no(t('Not a Git worktree – left alone.'))
  if (inside(real(projectPath), realDir) || inside(realDir, real(projectPath))) return no(t('Overlaps with the project folder – never touched.'))
  const reg = await registeredWorktrees(dir)
  if (!reg) return no(t('git does not know the folder – left alone.'))
  if (reg.main === realDir || !reg.others.has(realDir)) return no(t('Not registered as a linked worktree – left alone.'))
  const branch = reg.others.get(realDir) ?? null
  if (!branch || !branch.startsWith('leitstand/')) return no(t('Not an own leitstand/* branch – left alone.'), branch)
  const status = await git(dir, ['status', '--porcelain', '--untracked-files=all'])
  if (!status.ok) return no(t('Could not check the state.'), branch)
  const dirty = status.out.split('\n').filter((l) => l.trim()).length
  if (dirty) return no(tn(dirty, '{count} unsaved change – stays.', '{count} unsaved changes – stays.'), branch)
  return { ...base, inUse: false, branch, removable: true, reason: t('Orphaned, no unsaved changes. Branch {branch} is kept.', { branch }), repoMain: reg.main ?? undefined }
}

function worktreeDirs(projectId: string): string[] {
  const root = join(getCtx().dataDir, 'worktrees', projectId)
  if (!existsSync(root)) return []
  return readdirSync(root)
    .map((n) => join(root, n))
    .filter((p) => {
      try {
        const st = lstatSync(p)
        return st.isDirectory() && !st.isSymbolicLink()
      } catch {
        return false
      }
    })
}

/** Alle Threads (aller Projekte): ein Worktree kann nach dem Verschieben noch von einem Thread anderswo genutzt werden. */
function allThreads(): Thread[] {
  const repo = getRepo()
  return repo.listProjects(true).flatMap((p) => repo.listThreads(p.id))
}

export async function projectStorage(projectId: string): Promise<ProjectStorage> {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  if (!project) throw new Error(t('Project not found'))
  const dataDir = getCtx().dataDir
  const artifactsRoot = join(dataDir, 'artifacts')
  const ownArtifacts = join(artifactsRoot, projectId)
  const wtRoot = join(dataDir, 'worktrees', projectId)
  const handoffDir = join(dataDir, 'handoff', 'incoming', projectId)
  const dirs = worktreeDirs(projectId)

  // Artefakt-Dateien des Projekts, die außerhalb des eigenen Artefaktordners liegen (z. B. nach dem Verschieben eines Threads)
  const arts = repo.listArtifacts(projectId)
  const outside = new Set<string>()
  for (const a of arts) {
    if (a.kind === 'link' || !a.path) continue
    const abs = isAbsolute(a.path) ? a.path : resolve(artifactsRoot, a.path)
    if (inside(abs, ownArtifacts) || !inside(abs, artifactsRoot)) continue
    const dir = dirname(abs)
    outside.add(dir !== artifactsRoot && /^(v\d+|art_[\w-]+)$/.test(basename(dir)) ? dir : abs)
  }
  const sizes = await duBytes([wtRoot, ownArtifacts, handoffDir, ...dirs, ...outside])
  let outsideBytes = 0
  for (const p of outside) outsideBytes += sizes.get(p) ?? 0

  const thumbsDir = join(dataDir, 'thumbs')
  let thumbFiles: string[] = []
  if (existsSync(thumbsDir)) {
    const ids = new Set(arts.map((a) => a.id))
    try {
      thumbFiles = readdirSync(thumbsDir)
        .filter((n) => n.endsWith('.png') && ids.has(n.replace(/-v\d+\.png$/, '')))
        .map((n) => join(thumbsDir, n))
    } catch {
      /* Cache nicht lesbar */
    }
  }
  const thumbs = await fileBytes(thumbFiles)
  const db = repo.db
  const msgBytes = (db.prepare('SELECT IFNULL(SUM(LENGTH(CAST(content AS BLOB)) + LENGTH(CAST(meta AS BLOB))), 0) AS n FROM messages WHERE project_id = ?').get(projectId) as { n: number }).n
  const evBytes = (db.prepare('SELECT IFNULL(SUM(LENGTH(CAST(payload AS BLOB))), 0) AS n FROM events WHERE project_id = ?').get(projectId) as { n: number }).n

  const threads = allThreads()
  const worktrees: WorktreeInfo[] = []
  for (const d of dirs) {
    const { repoMain: _main, ...info } = await inspectWorktree(d, threads, project.path)
    worktrees.push({ ...info, bytes: sizes.get(d) ?? 0 })
  }
  worktrees.sort((a, b) => Number(a.inUse) - Number(b.inUse) || b.bytes - a.bytes)

  const entries: StorageEntry[] = [
    { key: 'worktrees', label: 'Worktrees', bytes: sizes.get(wtRoot) ?? 0, detail: tn(dirs.length, '{count} folder in worktrees/', '{count} folders in worktrees/') },
    {
      key: 'artifacts',
      label: t('Artifacts'),
      bytes: (sizes.get(ownArtifacts) ?? 0) + outsideBytes,
      detail: `${tn(arts.length, '{count} artifact', '{count} artifacts')}${outside.size ? `, ${t('{count} file(s) from other project folders', { count: outside.size })}` : ''}`
    },
    { key: 'thumbs', label: t('Thumbnails'), bytes: thumbs, detail: t('{count} in the cache (recreated when needed)', { count: thumbFiles.length }) },
    { key: 'history', label: t('History & logs'), bytes: msgBytes + evBytes, detail: t('Messages and events in the database (amount of text)') }
  ]
  const handoffBytes = sizes.get(handoffDir) ?? 0
  if (handoffBytes) entries.push({ key: 'handoff', label: t('Device handoff'), bytes: handoffBytes, detail: t('Intermediate state of an incoming device handoff') })
  return { projectId, entries, total: entries.reduce((s, e) => s + e.bytes, 0), worktrees, computedAt: new Date().toISOString() }
}

/** Entfernt die genannten Worktrees nach erneuter Prüfung. Pfade außerhalb von worktrees/<projectId>/ werden übergangen. */
export async function cleanWorktrees(projectId: string, paths: string[]): Promise<WorktreeCleanResult> {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  if (!project) throw new Error(t('Project not found'))
  const allowed = new Map(worktreeDirs(projectId).map((d) => [real(d), d]))
  const threads = allThreads()
  const removed: string[] = []
  const skipped: { path: string; reason: string }[] = []
  for (const p of Array.isArray(paths) ? paths : []) {
    const dir = typeof p === 'string' ? allowed.get(real(p)) : undefined
    if (!dir) {
      skipped.push({ path: String(p), reason: t('Not a worktree folder of this project.') })
      continue
    }
    const info = await inspectWorktree(dir, threads, project.path)
    if (!info.removable || !info.repoMain) {
      skipped.push({ path: dir, reason: info.reason })
      continue
    }
    // Aus dem Haupt-Worktree heraus, ohne --force: git verweigert selbst, falls doch etwas Ungesichertes da ist
    const rm = await git(info.repoMain, ['worktree', 'remove', dir])
    if (!rm.ok) {
      skipped.push({ path: dir, reason: `git worktree remove: ${rm.err.split('\n')[0]}` })
      continue
    }
    removed.push(dir)
  }
  if (removed.length) {
    repo.addEvent('worktrees.cleaned', { removed }, projectId)
    emitUi({ type: 'project.updated', projectId })
  }
  return { removed, skipped }
}
