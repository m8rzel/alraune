// git calls for diff, apply and discard: always execFile with an argument array, never a shell.
import { execFile } from 'node:child_process'
import { childPathEnv } from '../harness/util'
import { t } from '@shared/i18n'

export interface GitResult {
  ok: boolean
  code: number
  out: string
  err: string
}

export function runCmd(cmd: string, args: string[], opts: { cwd: string; env?: Record<string, string>; timeoutMs?: number }): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        cwd: opts.cwd,
        timeout: opts.timeoutMs ?? 60000,
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, PATH: childPathEnv(), GIT_TERMINAL_PROMPT: '0', ...(opts.env ?? {}) }
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0
        resolve({ ok: !err, code, out: String(stdout), err: String(stderr).trim() || (err ? err.message : '') })
      }
    )
  })
}

export function git(cwd: string, args: string[], env?: Record<string, string>, timeoutMs?: number): Promise<GitResult> {
  return runCmd('git', args, { cwd, env, timeoutMs })
}

/** Like git(), but throws with a German message on error and returns stdout without the trailing newline. */
export async function gitOut(cwd: string, args: string[], env?: Record<string, string>): Promise<string> {
  const r = await git(cwd, args, env)
  if (!r.ok) throw new Error(t('git {command} failed: {error}', { command: args[0], error: r.err.split('\n')[0] || t('unknown error') }))
  return r.out.replace(/\n$/, '')
}

/** Entries from `git status --porcelain -z` (paths only). */
export function parsePorcelainZ(out: string): string[] {
  const parts = out.split('\0')
  const files: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    if (p.length < 4) continue
    const x = p[0]
    files.push(p.slice(3))
    // On rename/copy the old path follows as a separate entry
    if (x === 'R' || x === 'C') i++
  }
  return files
}

/** Open paths that a merge writing `changed` would touch: the same path, or a file where the other side has a folder. */
export function overlappingPaths(open: string[], changed: string[]): string[] {
  const files = new Set(changed)
  const folders = new Set<string>()
  for (const c of changed) for (let i = c.indexOf('/'); i > 0; i = c.indexOf('/', i + 1)) folders.add(c.slice(0, i))
  return open.filter((raw) => {
    const p = raw.replace(/\/$/, '') // nested repos are reported as "folder/"
    if (files.has(p) || folders.has(p)) return true
    for (let i = p.indexOf('/'); i > 0; i = p.indexOf('/', i + 1)) if (files.has(p.slice(0, i))) return true
    return false
  })
}

// ---------------------------------------------------------------------------------------------
// Where git runs: locally (execFile) or at the SSH target (one `ssh -T` per call, arguments quoted).

export type GitRunner = (cwd: string, args: string[], env?: Record<string, string>, timeoutMs?: number) => Promise<GitResult>

export interface GitHost {
  /** null = local; otherwise e.g. "ssh:mini". */
  location: string | null
  run: GitRunner
}

export const LOCAL_GIT: GitHost = { location: null, run: git }

/** Like gitOut, but at the given location. */
export async function gitOutAt(host: GitHost, cwd: string, args: string[], env?: Record<string, string>): Promise<string> {
  const r = await host.run(cwd, args, env)
  if (!r.ok) throw new Error(t('git {command} failed: {error}', { command: args[0], error: r.err.split('\n')[0] || t('unknown error') }))
  return r.out.replace(/\n$/, '')
}
