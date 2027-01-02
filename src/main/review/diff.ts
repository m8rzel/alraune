// Changes of a thread: thread branch including uncommitted changes in the worktree compared with the base commit
// (merge-base with the current state of the project folder). Uncommitted changes are captured via a temporary index –
// the worktree's real index stays untouched.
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
// Parser (pure, tested)

/** `git diff --numstat -z -M`: lines +/− per path (binary files: null). */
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
      // Rename: old and new path follow as separate entries
      path = parts[i + 2] ?? ''
      i += 2
    }
    res.set(path, { additions: m[1] === '-' ? null : Number(m[1]), deletions: m[2] === '-' ? null : Number(m[2]) })
  }
  return res
}

/** `git diff --name-status -z -M`: status and old path, if any. */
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

/** Split a file's unified diff into lines with line numbers; truncates to maxLines. */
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
      if (!line.startsWith('@@')) continue // Header lines (index, ---, +++, mode, rename …)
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
// A thread's working folder (only paths from the DB)

export interface ThreadWorkdir {
  thread: Thread
  project: Project
  /** Root of the thread worktree (<dataDir>/worktrees/<projectId>/<threadId>). */
  root: string
  /** Root of the project repo. */
  repoTop: string
  branch: string
  /** Where git runs: locally or at the SSH target (paths root/repoTop are then paths at the target). */
  host: GitHost
  /** SSH target, null = local. */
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

/** Checks that the thread has its own leitstand/* worktree of the project repo; throws ReviewUnavailable otherwise. */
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
  // The worktree must belong to the same repo as the project folder
  const [a, b] = await Promise.all([gitOut(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']), gitOut(repoTop, ['rev-parse', '--path-format=absolute', '--git-common-dir'])])
  if (real(a) !== real(b)) throw new ReviewUnavailable(t('The worktree does not belong to the project’s repo.'))
  const head = await git(root, ['symbolic-ref', '--short', '-q', 'HEAD'])
  if (head.out.trim() !== branch) throw new ReviewUnavailable(t('{branch} is not checked out in the worktree (but {other}).', { branch, other: head.out.trim() || t('a detached HEAD') }))
  return { thread, project, root, repoTop, branch, host: LOCAL_GIT, remote: null }
}

/** SSH: check the worktree at the target (<repo>.leitstand-worktrees/<threadId>); git then runs via ssh. Docker: not yet. */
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
// State of the worktree incl. uncommitted changes

export interface WorktreeSnapshot {
  /** Last commit of the thread branch. */
  tip: string
  /** Tree with all changes (uncommitted too, without ignored files). */
  tree: string
  dirtyFiles: string[]
}

/** State of a thread's worktree – locally or at the SSH target (a single call there). */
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

/** Is a an ancestor of b (or the same commit)? false also if one of them does not exist, e.g. no upstream. */
export const isAncestor = async (cwd: string, a: string, b: string): Promise<boolean> => (await git(cwd, ['merge-base', '--is-ancestor', a, b])).ok

export interface Baseline {
  /** The thread's changes are shown compared to this commit. */
  base: string
  /** Applying builds on this newer state of the remote branch if the folder is only behind; null = on HEAD of the folder. */
  onto: string | null
  /** The thread builds on pushed commits that the folder, which has commits of its own, does not have: a squash would duplicate them. */
  needsMerge: boolean
}

/**
 * Usually merge-base(HEAD of the project folder, thread branch). If the folder is behind its remote branch, the thread may
 * have started from the newer state or have pushed its work already: foreign commits are then not the thread's changes, and
 * its own pushed ones stay visible until the folder has them.
 */
export async function baseline(wd: Pick<ThreadWorkdir, 'repoTop' | 'root' | 'host' | 'remote'>, tip: string): Promise<Baseline> {
  const base = await gitOutAt(wd.host, wd.repoTop, ['merge-base', 'HEAD', tip])
  const usual = { base, onto: null, needsMerge: false }
  if (wd.remote) return usual
  const up = await git(wd.repoTop, ['rev-parse', '--verify', '--quiet', '@{upstream}'])
  const common = up.ok ? await git(wd.repoTop, ['merge-base', '@{upstream}', tip]) : up
  if (!common.ok) return usual
  const head = await gitOut(wd.repoTop, ['rev-parse', 'HEAD'])
  const upstream = up.out.trim()
  const shared = common.out.trim()
  // Nothing in the thread that comes from the remote and is missing in the folder
  const nothingNew = await isAncestor(wd.repoTop, shared, head)
  const onlyBehind = await isAncestor(wd.repoTop, head, upstream)
  const onto = onlyBehind && head !== upstream ? upstream : null
  if (nothingNew) return { ...usual, onto }
  return { base: await beforeOwnWork(wd.root, head, shared), onto, needsMerge: !onlyBehind }
}

/** Reflog entries of commits made in the worktree. Not: fast-forwards and "rebase (start)", which only move to someone else's. */
const MADE_HERE = /^(commit|cherry-pick|revert|am|(rebase|pull)\b[^:]*\((?!start|finish|abort)|merge .*Merge made|pull\b.*Merge made)/

/**
 * The thread's pushed commits are its changes too as long as the folder lacks them, but not what others pushed before:
 * goes back from the newest pushed commit to the first one that was not made in this worktree. If the thread merged the
 * remote branch on the way, everything up to that merged state is not its own either.
 */
async function beforeOwnWork(root: string, head: string, pushed: string): Promise<string> {
  const [log, line] = await Promise.all([git(root, ['log', '-g', '--format=%H %gs', 'HEAD', '--']), git(root, ['rev-list', '--first-parent', '--parents', pushed, `^${head}`])])
  const own = new Set(log.out.split('\n').filter((l) => MADE_HERE.test(l.slice(l.indexOf(' ') + 1))).map((l) => l.slice(0, l.indexOf(' '))))
  let base = pushed
  let merged = ''
  for (const l of line.out.split('\n')) {
    const [id, parent, other] = l.trim().split(' ')
    if (id !== base || !own.has(id) || !parent) break
    base = parent
    if (other && !own.has(other)) merged ||= other
  }
  return merged && (await isAncestor(root, base, merged)) ? merged : base
}

export async function diffFiles(cwd: string, base: string, tree: string, host: GitHost = LOCAL_GIT): Promise<DiffFileSummary[]> {
  const [ns, num] = await Promise.all([gitOutAt(host, cwd, ['diff', '--name-status', '-z', '-M', base, tree]), gitOutAt(host, cwd, ['diff', '--numstat', '-z', '-M', base, tree])])
  return combineFileLists(ns, num)
}

/** Newest event about this thread's changes having come into the project folder. */
export function lastMerge(threadId: string, projectId: string): { payload: Record<string, unknown> } | null {
  const events = getRepo().listEvents({ projectId, type: 'thread.merged', limit: 500 }).filter((e) => e.threadId === threadId)
  return events.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
}

export function latestOutcome(threadId: string, projectId: string): ThreadOutcome | null {
  // Only read the three result events, otherwise thread.run/thread.status crowd out older results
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
  const { base } = await baseline(wd, snap.tip)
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
  const { base } = await baseline(wd, snap.tip)
  // Only paths from the own file list (no free paths from the UI)
  const files = await diffFiles(wd.root, base, snap.tree, wd.host)
  const f = files.find((x) => x.path === path)
  if (!f) throw new Error(t('The file is not part of this thread’s changes'))
  const specs = [f.path, ...(f.oldPath ? [f.oldPath] : [])].map((p) => `:(literal)${p}`)
  const out = await gitOutAt(wd.host, wd.root, ['diff', '-M', '--no-color', '--no-ext-diff', base, snap.tree, '--', ...specs])
  const limit = Math.max(50, Math.min(Number(maxLines) || DEFAULT_MAX_LINES, 20000))
  const parsed = parseUnifiedDiff(out, limit)
  return { path: f.path, binary: f.binary || parsed.binary, lines: parsed.lines, totalLines: parsed.totalLines, truncated: parsed.totalLines > parsed.lines.length }
}
