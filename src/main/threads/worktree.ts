// Work folder per thread: own git worktree if the project folder is a git repo with at least one commit,
// otherwise the project folder itself. For SSH locations the worktree is created via git over ssh on the target
// (<repo>.leitstand-worktrees/<threadId>), for Docker locally (the container sees it via bind mount).
import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, relative } from 'node:path'
import { isInbox, scratchDirIn } from './inbox'
import { slugify } from '../db/repo'
import { getRepo } from '../context'
import { workLocationFor } from '../harness/types'
import { childPathEnv } from '../harness/util'
import { containerMountsPath } from '../locations/docker'
import { prepareRemoteWorktree } from '../locations/remote'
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
  const branch = branchNameFor(opts.title, opts.threadId)

  if (existsSync(join(wtRoot, '.git'))) {
    await excludeLeitstandDir(wtRoot)
    const b = await git(wtRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
    return { path: cwd, branch: b.ok ? b.out : branch, kind: 'worktree', note: t('Worktree {path} is reused.', { path: wtRoot }), reused: true }
  }
  mkdirSync(join(opts.dataDir, 'worktrees', opts.projectId), { recursive: true })
  const exists = await git(top.out, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
  const add = exists.ok
    ? await git(top.out, ['worktree', 'add', wtRoot, branch])
    : await git(top.out, ['worktree', 'add', wtRoot, '-b', branch])
  if (!add.ok) return plain(t('The worktree could not be created ({error}) – the thread works directly in the project folder.', { error: add.err.split('\n')[0] }))
  await excludeLeitstandDir(wtRoot)
  return { path: cwd, branch, kind: 'worktree', note: t('Own worktree on branch {branch}.', { branch }) }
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
 * (git worktree remove without --force) and the branch only without its own commits (git branch -d). Otherwise everything stays.
 */
export async function discardPreparedWorkdir(opts: { projectPath: string; dataDir: string; projectId: string; threadId: string; wd: Workdir }): Promise<void> {
  if (opts.wd.kind !== 'worktree' || !opts.wd.branch) return
  const wtRoot = join(opts.dataDir, 'worktrees', opts.projectId, opts.threadId)
  if (!existsSync(wtRoot)) return
  const top = await git(opts.projectPath, ['rev-parse', '--show-toplevel'])
  if (!top.ok) return
  if (!(await git(top.out, ['worktree', 'remove', wtRoot])).ok) return
  await git(top.out, ['branch', '-d', opts.wd.branch])
}
