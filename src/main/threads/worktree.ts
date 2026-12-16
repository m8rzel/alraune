// Arbeitsordner je Thread: eigener Git-Worktree, wenn der Projektordner ein Git-Repo mit mindestens einem Commit ist,
// sonst der Projektordner selbst.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { join, relative } from 'node:path'
import { slugify } from '../db/repo'
import { childPathEnv } from '../harness/util'

export interface Workdir {
  /** Arbeitsordner (cwd) des Threads. */
  path: string
  branch: string | null
  kind: 'worktree' | 'project'
  /** Erklärung für die Statuszeile im Thread. */
  note: string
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

export async function prepareWorkdir(opts: { projectPath: string; dataDir: string; projectId: string; threadId: string; title: string }): Promise<Workdir> {
  const plain = (note: string): Workdir => ({ path: opts.projectPath, branch: null, kind: 'project', note })
  if (!existsSync(opts.projectPath)) return plain(`Projektordner ${opts.projectPath} fehlt – Thread arbeitet ohne eigenen Worktree.`)

  const top = await git(opts.projectPath, ['rev-parse', '--show-toplevel'])
  if (!top.ok) return plain('Projektordner ist kein Git-Repo – Thread arbeitet direkt im Projektordner.')
  const head = await git(opts.projectPath, ['rev-parse', '--verify', '--quiet', 'HEAD'])
  if (!head.ok) return plain('Git-Repo hat noch keinen Commit – Thread arbeitet direkt im Projektordner.')

  const wtRoot = join(opts.dataDir, 'worktrees', opts.projectId, opts.threadId)
  // Projektordner kann ein Unterordner des Repos sein → derselbe Unterordner im Worktree
  const sub = relative(realpathSync(top.out), realpathSync(opts.projectPath))
  const cwd = sub ? join(wtRoot, sub) : wtRoot
  const branch = branchNameFor(opts.title, opts.threadId)

  if (existsSync(join(wtRoot, '.git'))) {
    const b = await git(wtRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
    return { path: cwd, branch: b.ok ? b.out : branch, kind: 'worktree', note: `Worktree ${wtRoot} wird weiter genutzt.` }
  }
  mkdirSync(join(opts.dataDir, 'worktrees', opts.projectId), { recursive: true })
  const exists = await git(top.out, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
  const add = exists.ok
    ? await git(top.out, ['worktree', 'add', wtRoot, branch])
    : await git(top.out, ['worktree', 'add', wtRoot, '-b', branch])
  if (!add.ok) return plain(`Worktree konnte nicht angelegt werden (${add.err.split('\n')[0]}) – Thread arbeitet direkt im Projektordner.`)
  return { path: cwd, branch, kind: 'worktree', note: `Eigener Worktree auf Branch ${branch}.` }
}
