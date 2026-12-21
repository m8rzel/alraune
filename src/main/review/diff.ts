// Änderungen eines Threads: Thread-Branch samt uncommitteter Änderungen im Worktree gegenüber dem Basis-Commit
// (merge-base mit dem aktuellen Stand des Projektordners). Uncommittetes wird über einen temporären Index erfasst –
// der echte Index des Worktrees bleibt unberührt.
import { copyFileSync, existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import type { DiffFileStatus, DiffFileSummary, DiffLine, ThreadDiff, ThreadFileDiff, ThreadOutcome } from '@shared/api/review'
import type { Project, Thread } from '@shared/types'
import { getCtx, getRepo } from '../context'
import { workLocationFor } from '../harness/types'
import { targetOf, type RemoteTarget } from '../locations/remote'
import { git, gitOut, gitOutAt, LOCAL_GIT, parsePorcelainZ, type GitHost } from './git'
import { probeRemoteWorkdir, remoteGitHost, remoteSnapshot } from './remote-git'
import { t } from '@shared/i18n'

export const DEFAULT_MAX_LINES = 400

// ---------------------------------------------------------------------------------------------
// Parser (rein, getestet)

/** `git diff --numstat -z -M`: Zeilen +/− je Pfad (Binärdateien: null). */
export function parseNumstatZ(out: string): Map<string, { additions: number | null; deletions: number | null }> {
  const res = new Map<string, { additions: number | null; deletions: number | null }>()
  const parts = out.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    if (!p) continue
    const m = p.match(/^(-|\d+)\t(-|\d+)\t(.*)$/s)
    if (!m) continue
    let path = m[3]
    if (path === '') {
      // Umbenennung: alter und neuer Pfad folgen als eigene Einträge
      path = parts[i + 2] ?? ''
      i += 2
    }
    res.set(path, { additions: m[1] === '-' ? null : Number(m[1]), deletions: m[2] === '-' ? null : Number(m[2]) })
  }
  return res
}

/** `git diff --name-status -z -M`: Status und ggf. alter Pfad. */
export function parseNameStatusZ(out: string): { path: string; oldPath: string | null; status: DiffFileStatus }[] {
  const res: { path: string; oldPath: string | null; status: DiffFileStatus }[] = []
  const parts = out.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i]
    if (!code) continue
    const c = code[0]
    if (c === 'R' || c === 'C') {
      const oldPath = parts[i + 1] ?? ''
      const path = parts[i + 2] ?? ''
      i += 2
      res.push({ path, oldPath: c === 'R' ? oldPath : null, status: c === 'R' ? 'renamed' : 'added' })
    } else {
      const path = parts[i + 1] ?? ''
      i += 1
      res.push({ path, oldPath: null, status: c === 'A' ? 'added' : c === 'D' ? 'deleted' : 'modified' })
    }
  }
  return res
}

export function combineFileLists(nameStatus: string, numstat: string): DiffFileSummary[] {
  const counts = parseNumstatZ(numstat)
  return parseNameStatusZ(nameStatus).map((f) => {
    const n = counts.get(f.path)
    const binary = !!n && n.additions === null
    return { ...f, additions: n ? n.additions : 0, deletions: n ? n.deletions : 0, binary }
  })
}

/** Unified-Diff einer Datei in Zeilen mit Zeilennummern zerlegen; kürzt auf maxLines. */
export function parseUnifiedDiff(text: string, maxLines = DEFAULT_MAX_LINES): { lines: DiffLine[]; totalLines: number; binary: boolean } {
  const lines: DiffLine[] = []
  let total = 0
  let binary = false
  let oldNo = 0
  let newNo = 0
  let inHunk = false
  const push = (l: DiffLine) => {
    total++
    if (lines.length < maxLines) lines.push(l)
  }
  const raw = text.split('\n')
  if (raw.length && raw[raw.length - 1] === '') raw.pop()
  for (const line of raw) {
    if (line.startsWith('diff --git ')) {
      inHunk = false
      continue
    }
    if (!inHunk) {
      if (/^Binary files .* differ$/.test(line) || line.startsWith('GIT binary patch')) {
        binary = true
        continue
      }
      if (!line.startsWith('@@')) continue // Kopfzeilen (index, ---, +++, mode, rename …)
    }
    const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (h) {
      inHunk = true
      oldNo = Number(h[1])
      newNo = Number(h[2])
      push({ kind: 'hunk', text: line, oldNo: null, newNo: null })
      continue
    }
    const c = line[0]
    if (c === '+') push({ kind: 'add', text: line.slice(1), oldNo: null, newNo: newNo++ })
    else if (c === '-') push({ kind: 'del', text: line.slice(1), oldNo: oldNo++, newNo: null })
    else if (c === '\\') push({ kind: 'meta', text: line.slice(2), oldNo: null, newNo: null })
    else push({ kind: 'context', text: line.slice(1), oldNo: oldNo++, newNo: newNo++ })
  }
  return { lines, totalLines: total, binary }
}

// ---------------------------------------------------------------------------------------------
// Arbeitsordner eines Threads (nur Pfade aus der DB)

export interface ThreadWorkdir {
  thread: Thread
  project: Project
  /** Wurzel des Thread-Worktrees (<dataDir>/worktrees/<projectId>/<threadId>). */
  root: string
  /** Wurzel des Projekt-Repos. */
  repoTop: string
  branch: string
  /** Wo git läuft: lokal oder am SSH-Ziel (Pfade root/repoTop sind dann Pfade am Ziel). */
  host: GitHost
  /** SSH-Ziel, null = lokal. */
  remote: RemoteTarget | null
}

export class ReviewUnavailable extends Error {}

export function worktreeRootFor(projectId: string, threadId: string): string {
  return join(getCtx().dataDir, 'worktrees', projectId, threadId)
}

const real = (p: string) => {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

/** Prüft, dass der Thread einen eigenen leitstand/*-Worktree des Projekt-Repos hat; wirft ReviewUnavailable sonst. */
export async function resolveThreadWorkdir(threadId: string): Promise<ThreadWorkdir> {
  const repo = getRepo()
  const thread = repo.getThread(threadId)
  if (!thread) throw new ReviewUnavailable(t('Thread not found.'))
  const project = repo.getProject(thread.projectId)
  if (!project) throw new ReviewUnavailable(t('Project not found.'))
  const branch = thread.branch
  const location = project.location ?? 'local'
  if (location !== 'local') {
    if (!branch || !branch.startsWith('leitstand/')) throw new ReviewUnavailable(t('The thread works without its own branch – directly in the project folder on the target.'))
    return resolveRemoteWorkdir(thread, project, branch, location)
  }
  if (!branch || !branch.startsWith('leitstand/')) throw new ReviewUnavailable(t('The thread works without its own branch – directly in the project folder.'))
  const root = worktreeRootFor(project.id, thread.id)
  if (!existsSync(join(root, '.git'))) throw new ReviewUnavailable(t('The thread’s worktree no longer exists.'))
  if (!existsSync(project.path)) throw new ReviewUnavailable(t('Project folder {path} is missing.', { path: project.path }))
  const top = await git(project.path, ['rev-parse', '--show-toplevel'])
  if (!top.ok) throw new ReviewUnavailable(t('The project folder is not a Git repo.'))
  const repoTop = top.out.trim()
  // Worktree muss zum selben Repo gehören wie der Projektordner
  const [a, b] = await Promise.all([gitOut(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']), gitOut(repoTop, ['rev-parse', '--path-format=absolute', '--git-common-dir'])])
  if (real(a) !== real(b)) throw new ReviewUnavailable(t('The worktree does not belong to the project’s repo.'))
  const head = await git(root, ['symbolic-ref', '--short', '-q', 'HEAD'])
  if (head.out.trim() !== branch) throw new ReviewUnavailable(t('{branch} is not checked out in the worktree (but {other}).', { branch, other: head.out.trim() || t('a detached HEAD') }))
  return { thread, project, root, repoTop, branch, host: LOCAL_GIT, remote: null }
}

/** SSH: Worktree am Ziel (<repo>.leitstand-worktrees/<threadId>) prüfen; git läuft dann per ssh. Docker: noch nicht. */
async function resolveRemoteWorkdir(thread: Thread, project: Project, branch: string, location: string): Promise<ThreadWorkdir> {
  let target: RemoteTarget | null = null
  try {
    target = targetOf(workLocationFor(location, project.path))
  } catch {
    target = null
  }
  if (!target) throw new ReviewUnavailable(t('Unknown location “{location}”.', { location }))
  if (target.kind !== 'ssh') throw new ReviewUnavailable(t('Changes are not available for Docker locations yet – check the project folder there yourself.'))
  const p = await probeRemoteWorkdir(target, project.path, thread.worktreePath, thread.id, branch)
  const host = target.host
  switch (p.state) {
    case 'ok':
      return { thread, project, root: p.root!, repoTop: p.repoTop!, branch, host: remoteGitHost(target), remote: target }
    case 'unreachable':
      throw new ReviewUnavailable(t('{host} is not reachable ({reason}).', { host, reason: p.detail ?? t('unknown') }))
    case 'noproject':
      throw new ReviewUnavailable(t('Project folder {path} is missing on {host}.', { path: project.path, host }))
    case 'norepo':
      throw new ReviewUnavailable(t('The project folder on {host} is not a Git repo.', { host }))
    case 'noworktree':
      throw new ReviewUnavailable(t('The thread’s worktree no longer exists on {host}.', { host }))
    case 'foreign':
      throw new ReviewUnavailable(t('The worktree on {host} does not belong to this thread or to the project’s repo.', { host }))
    case 'wrongbranch':
      throw new ReviewUnavailable(t('{branch} is not checked out in the worktree on {host} (but {other}).', { branch, host, other: p.branch || t('a detached HEAD') }))
  }
}

// ---------------------------------------------------------------------------------------------
// Stand des Worktrees inkl. uncommitteter Änderungen

export interface WorktreeSnapshot {
  /** Letzter Commit des Thread-Branches. */
  tip: string
  /** Baum mit allen Änderungen (auch uncommittet, ohne ignorierte Dateien). */
  tree: string
  dirtyFiles: string[]
}

/** Stand des Worktrees eines Threads – lokal oder am SSH-Ziel (dort ein einziger Aufruf). */
export async function snapshotFor(wd: Pick<ThreadWorkdir, 'root' | 'remote'>): Promise<WorktreeSnapshot> {
  if (!wd.remote) return snapshotWorktree(wd.root)
  const r = await remoteSnapshot(wd.remote, wd.root)
  return { tip: r.tip, tree: r.tree, dirtyFiles: parsePorcelainZ(r.status) }
}

export async function snapshotWorktree(root: string): Promise<WorktreeSnapshot> {
  const tip = await gitOut(root, ['rev-parse', 'HEAD'])
  const status = await gitOut(root, ['status', '--porcelain', '-z', '--untracked-files=all'])
  const dirtyFiles = parsePorcelainZ(status)
  if (dirtyFiles.length === 0) return { tip, tree: await gitOut(root, ['rev-parse', 'HEAD^{tree}']), dirtyFiles }
  const tmp = mkdtempSync(join(tmpdir(), 'leitstand-idx-'))
  try {
    const idx = join(tmp, 'index')
    const gp = await gitOut(root, ['rev-parse', '--git-path', 'index'])
    const realIdx = isAbsolute(gp) ? gp : join(root, gp)
    if (existsSync(realIdx)) copyFileSync(realIdx, idx)
    const env = { GIT_INDEX_FILE: idx }
    if (!existsSync(realIdx)) await gitOut(root, ['read-tree', 'HEAD'], env)
    await gitOut(root, ['add', '-A', '--', '.'], env)
    const tree = await gitOut(root, ['write-tree'], env)
    return { tip, tree, dirtyFiles }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/** Basis = merge-base(HEAD des Projektordners, Thread-Branch). */
export async function baseCommit(repoTop: string, tip: string, host: GitHost = LOCAL_GIT): Promise<string> {
  return gitOutAt(host, repoTop, ['merge-base', 'HEAD', tip])
}

export async function diffFiles(cwd: string, base: string, tree: string, host: GitHost = LOCAL_GIT): Promise<DiffFileSummary[]> {
  const [ns, num] = await Promise.all([gitOutAt(host, cwd, ['diff', '--name-status', '-z', '-M', base, tree]), gitOutAt(host, cwd, ['diff', '--numstat', '-z', '-M', base, tree])])
  return combineFileLists(ns, num)
}

export function latestOutcome(threadId: string, projectId: string): ThreadOutcome | null {
  // Nur die drei Ergebnis-Ereignisse lesen, sonst verdrängen thread.run/thread.status ältere Ergebnisse
  const repo = getRepo()
  const events = ['thread.merged', 'thread.discarded', 'thread.pr']
    .flatMap((type) => repo.listEvents({ projectId, type, limit: 500 }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  for (const e of events) {
    if (e.threadId !== threadId) continue
    if (e.type === 'thread.merged') return { kind: 'merged', at: e.createdAt, detail: typeof e.payload.target === 'string' ? e.payload.target : null }
    if (e.type === 'thread.discarded') return { kind: 'discarded', at: e.createdAt, detail: null }
    if (e.type === 'thread.pr') return { kind: 'pr', at: e.createdAt, detail: typeof e.payload.url === 'string' ? e.payload.url : null }
  }
  return null
}

function emptyDiff(reason: string, thread: Thread | null, outcome: ThreadOutcome | null): ThreadDiff {
  return { available: false, reason, branch: thread?.branch ?? null, base: null, targetBranch: null, files: [], additions: 0, deletions: 0, uncommitted: 0, commits: 0, outcome }
}

export async function threadDiff(threadId: string): Promise<ThreadDiff> {
  const t = getRepo().getThread(threadId)
  const outcome = t ? latestOutcome(threadId, t.projectId) : null
  let wd: ThreadWorkdir
  try {
    wd = await resolveThreadWorkdir(threadId)
  } catch (err) {
    if (err instanceof ReviewUnavailable) return emptyDiff(err.message, t, outcome)
    throw err
  }
  const snap = await snapshotFor(wd)
  const base = await baseCommit(wd.repoTop, snap.tip, wd.host)
  const [files, target, count] = await Promise.all([
    diffFiles(wd.root, base, snap.tree, wd.host),
    wd.host.run(wd.repoTop, ['symbolic-ref', '--short', '-q', 'HEAD']),
    gitOutAt(wd.host, wd.root, ['rev-list', '--count', `${base}..${snap.tip}`])
  ])
  const commits = Number(count) || 0
  return {
    available: true,
    reason: null,
    branch: wd.branch,
    base,
    targetBranch: target.ok ? target.out.trim() : null,
    files,
    additions: files.reduce((s, f) => s + (f.additions ?? 0), 0),
    deletions: files.reduce((s, f) => s + (f.deletions ?? 0), 0),
    uncommitted: snap.dirtyFiles.length,
    commits,
    outcome,
    location: wd.host.location
  }
}

export async function threadFileDiff(threadId: string, path: string, maxLines = DEFAULT_MAX_LINES): Promise<ThreadFileDiff> {
  if (typeof path !== 'string' || !path || path.includes('\0')) throw new Error(t('Invalid file path'))
  const wd = await resolveThreadWorkdir(threadId)
  const snap = await snapshotFor(wd)
  const base = await baseCommit(wd.repoTop, snap.tip, wd.host)
  // Nur Pfade aus der eigenen Dateiliste (keine freien Pfade aus der Oberfläche)
  const files = await diffFiles(wd.root, base, snap.tree, wd.host)
  const f = files.find((x) => x.path === path)
  if (!f) throw new Error(t('The file is not part of this thread’s changes'))
  const specs = [f.path, ...(f.oldPath ? [f.oldPath] : [])].map((p) => `:(literal)${p}`)
  const out = await gitOutAt(wd.host, wd.root, ['diff', '-M', '--no-color', '--no-ext-diff', base, snap.tree, '--', ...specs])
  const limit = Math.max(50, Math.min(Number(maxLines) || DEFAULT_MAX_LINES, 20000))
  const parsed = parseUnifiedDiff(out, limit)
  return { path: f.path, binary: f.binary || parsed.binary, lines: parsed.lines, totalLines: parsed.totalLines, truncated: parsed.totalLines > parsed.lines.length }
}
