// Work folder per thread: own git worktree if the project folder is a git repo with at least one commit,
// otherwise the project folder itself. For SSH locations the worktree is created via git over ssh on the target
// (<repo>.leitstand-worktrees/<threadId>), for Docker locally (the container sees it via bind mount).
import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { isInbox, scratchDirIn } from './inbox'
import { slugify } from '../db/repo'
import { getRepo } from '../context'
import { workLocationFor } from '../harness/types'
import { childPathEnv } from '../harness/util'
import { containerMountsPath } from '../locations/docker'
import { prepareRemoteWorktree } from '../locations/remote'
import { freshen, NO_HOOKS, threadStartPoint } from '../projects/folder-sync'
import { PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'

export interface Workdir {
  /** Work folder (cwd) of the thread. */
  path: string
  branch: string | null
  kind: 'worktree' | 'project'
  /** Explanation for the status line in the thread. */
  note: string
  /** Existing worktree is reused. */
  reused?: boolean
  /** Created from a branch that already existed. */
  fromBranch?: boolean
}

function git(cwd: string, args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 30000, env: { ...process.env, PATH: childPathEnv() } }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: String(stdout).trim(), err: String(stderr).trim() || (err ? err.message : '') })
    )
  })
}

export function branchNameFor(title: string, threadId: string): string {
  const slug = slugify(title).slice(0, 40).replace(/-+$/, '') || 'thread'
  const short = threadId.replace(/^thr_?/, '').slice(-6) || threadId.slice(-6)
  return `leitstand/${slug}-${short}`
}

/** Project.location of the project, if the caller doesn't pass it (without initialized context: local). */
function projectLocation(projectId: string): string {
  try {
    return getRepo().getProject(projectId)?.location ?? 'local'
  } catch {
    return 'local'
  }
}

export async function prepareWorkdir(opts: {
  projectPath: string
  dataDir: string
  projectId: string
  threadId: string
  title: string
  /** Project.location ('local' | 'docker:<c>' | 'ssh:<host>'); if missing, it is read from the DB. */
  location?: string
  /** Branch the thread already has (its folder is being restored); without it, the name comes from the title. */
  branch?: string | null
}): Promise<Workdir> {
  const plain = (note: string): Workdir => ({ path: opts.projectPath, branch: null, kind: 'project', note })
  // Chat without a project: own scratch folder per thread, no git
  if (isInbox(opts.projectId)) {
    const dir = scratchDirIn(opts.dataDir, opts.threadId)
    mkdirSync(dir, { recursive: true })
    return { path: dir, branch: null, kind: 'project', note: t('Chat without a project – works in its own folder {dir}.', { dir }) }
  }
  const loc = workLocationFor(opts.location ?? projectLocation(opts.projectId), opts.projectPath)
  if (loc.kind === 'ssh' && loc.host) {
    const r = await prepareRemoteWorktree(loc.host, opts.projectPath, opts.threadId, branchNameFor(opts.title, opts.threadId))
    if (r.kind === 'worktree') workLocationFor(`ssh:${loc.host}`, r.path) // Remember the location for the run in the worktree
    return { path: r.path, branch: r.branch, kind: r.kind, note: r.note }
  }
  if (loc.kind === 'cloud') return plain(t('Work location “cloud” is not supported yet.'))
  if (!existsSync(opts.projectPath)) return plain(t('Project folder {path} is missing – the thread works without its own worktree.', { path: opts.projectPath }))

  const top = await git(opts.projectPath, ['rev-parse', '--show-toplevel'])
  if (!top.ok) return plain(t('The project folder is not a Git repo – the thread works directly in the project folder.'))
  // Never commit the .leitstand/ storage – even if the thread works in the project folder without a worktree
  await excludeLeitstandDir(opts.projectPath)
  const head = await git(opts.projectPath, ['rev-parse', '--verify', '--quiet', 'HEAD'])
  if (!head.ok) return plain(t('The Git repo has no commit yet – the thread works directly in the project folder.'))

  const wtRoot = join(opts.dataDir, 'worktrees', opts.projectId, opts.threadId)
  if (loc.kind === 'docker' && loc.host && !(await containerMountsPath(loc.host, wtRoot)))
    return plain(t('Container {container} cannot see the worktree folder (no bind mount) – the thread works directly in the project folder.', { container: loc.host }))
  // Project folder can be a subfolder of the repo → the same subfolder in the worktree
  const sub = relative(realpathSync(top.out), realpathSync(opts.projectPath))
  const cwd = sub ? join(wtRoot, sub) : wtRoot
  const branch = opts.branch || branchNameFor(opts.title, opts.threadId)

  if (existsSync(join(wtRoot, '.git'))) {
    await excludeLeitstandDir(wtRoot)
    const b = await git(wtRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
    return { path: cwd, branch: b.ok ? b.out : branch, kind: 'worktree', note: t('Worktree {path} is reused.', { path: wtRoot }), reused: true }
  }
  mkdirSync(join(opts.dataDir, 'worktrees', opts.projectId), { recursive: true })
  // Folder deleted by hand: git still has it registered and would refuse to create it again. Only this one entry goes.
  if (!existsSync(wtRoot) && (await isRegisteredWorktree(top.out, wtRoot))) await git(top.out, ['worktree', 'remove', '--force', wtRoot])
  const exists = await git(top.out, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
  // A new thread starts from the current state, including what was pushed or merged elsewhere in the meantime
  if (!exists.ok) await freshen(opts.projectPath)
  const start = exists.ok ? '' : await threadStartPoint(opts.projectPath)
  const add = exists.ok ? await git(top.out, ['worktree', 'add', wtRoot, branch]) : await git(top.out, ['worktree', 'add', '--no-track', '-b', branch, wtRoot, start])
  if (!add.ok) return plain(t('The worktree could not be created ({error}) – the thread works directly in the project folder.', { error: add.err.split('\n')[0] }))
  await excludeLeitstandDir(wtRoot)
  mkdirSync(cwd, { recursive: true }) // the subfolder may be gone in the newer state
  return { path: cwd, branch, kind: 'worktree', note: t('Own worktree on branch {branch}.', { branch }), fromBranch: exists.ok }
}

/** A prepared worktree nobody has worked in yet may have been waiting for a while: move it to the current state. */
export async function refreshPreparedWorkdir(projectPath: string, wd: Workdir): Promise<void> {
  if (wd.kind !== 'worktree' || !wd.branch) return
  await freshen(projectPath)
  let start = await threadStartPoint(projectPath)
  if (start === 'HEAD') start = (await git(projectPath, ['rev-parse', 'HEAD'])).out
  if (start) await git(wd.path, [...NO_HOOKS, 'merge', '--ff-only', '--no-autostash', '-q', start])
}

async function isRegisteredWorktree(repoTop: string, wtRoot: string): Promise<boolean> {
  const list = await git(repoTop, ['worktree', 'list', '--porcelain'])
  // git stores the real path; the folder itself is gone, so only its parent can be resolved
  const paths = [wtRoot, join(realpathSync(dirname(wtRoot)), basename(wtRoot))]
  return list.ok && list.out.split('\n').some((l) => l.startsWith('worktree ') && paths.includes(l.slice(9)))
}

/**
 * The thread's work folder is gone (e.g. cleaned up outside the app): create it again at the same path, so the harness
 * session continues. null = nothing to do. Throws if that is not possible: a thread that had its own worktree
 * never silently continues in the project folder.
 */
export async function restoreWorkdir(opts: { projectPath: string; dataDir: string; projectId: string; threadId: string; title: string; location: string; worktreePath: string | null; branch: string | null }): Promise<Workdir | null> {
  if (opts.location.startsWith('ssh:') || !opts.worktreePath || existsSync(opts.worktreePath)) return null
  const missing = opts.worktreePath
  if (!isInbox(opts.projectId) && (missing === opts.projectPath || !existsSync(opts.projectPath)))
    throw new Error(t('The project folder {path} is missing. Put it back, then continue the thread.', { path: opts.projectPath }))
  const wd = await prepareWorkdir(opts)
  if (opts.branch && wd.kind !== 'worktree') throw new Error(t('The thread’s work folder is missing and could not be restored. {note}', { note: wd.note }))
  if (wd.kind !== 'worktree') return { ...wd, note: t('The thread’s work folder was missing and has been created again.') }
  if (wd.reused) {
    // Only the project's subfolder inside the worktree is gone
    mkdirSync(wd.path, { recursive: true })
    return { ...wd, note: t('The thread’s work folder was missing and has been created again.') }
  }
  const note =
    opts.branch && wd.branch === opts.branch && wd.fromBranch
      ? t('The thread’s work folder was missing. Restored from branch {branch}; files that were never committed are not included.', { branch: opts.branch })
      : t('The thread’s work folder and branch were missing. It continues in a new folder with the current state of the project.')
  return { ...wd, note }
}

/**
 * Never commit the .leitstand/ storage (e.g. .leitstand/artifacts/ for harnesses without Leitstand tools):
 * entry in the repo's info/exclude (local, unversioned, applies to all worktrees). Errors don't matter.
 */
export async function excludeLeitstandDir(wtRoot: string): Promise<void> {
  const common = await git(wtRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (!common.ok) return
  try {
    const file = join(common.out, 'info', 'exclude')
    const cur = existsSync(file) ? readFileSync(file, 'utf8') : ''
    if (cur.split('\n').some((l) => l.trim() === '.leitstand/')) return
    mkdirSync(join(common.out, 'info'), { recursive: true })
    appendFileSync(file, `${cur && !cur.endsWith('\n') ? '\n' : ''}# ${PRODUCT_NAME}: thread storage\n.leitstand/\n`)
  } catch {
    // not a problem: then git status shows the storage as new files
  }
}

/** Rename a worktree's branch (a prewarmed thread only gets its title on send). */
export async function renameWorktreeBranch(cwd: string, branch: string): Promise<boolean> {
  return (await git(cwd, ['branch', '-m', branch])).ok
}

/**
 * Clean up a never-used, prewarmed work folder: scratch folder only if empty, worktree only without changes
 * (git worktree remove without --force) and the branch only without its own commits. Otherwise everything stays.
 */
export async function discardPreparedWorkdir(opts: { projectPath: string; dataDir: string; projectId: string; threadId: string; wd: Workdir }): Promise<void> {
  if (opts.wd.kind !== 'worktree' || !opts.wd.branch) return
  const wtRoot = join(opts.dataDir, 'worktrees', opts.projectId, opts.threadId)
  if (!existsSync(wtRoot)) return
  const top = await git(opts.projectPath, ['rev-parse', '--show-toplevel'])
  if (!top.ok) return
  if (!(await git(top.out, ['worktree', 'remove', wtRoot])).ok) return
  // It may have started from a newer state than the folder has, which `branch -d` would take for unmerged work
  const own = await git(top.out, ['rev-list', '--count', `refs/heads/${opts.wd.branch}`, '--not', 'HEAD', '--remotes'])
  if (own.ok && own.out === '0') await git(top.out, ['branch', '-D', opts.wd.branch])
}
