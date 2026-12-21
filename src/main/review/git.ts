// git-Aufrufe für Diff, Übernehmen und Verwerfen: immer execFile mit Argument-Array, nie eine Shell.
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

/** Wie git(), wirft aber mit deutscher Meldung bei Fehler und liefert stdout ohne Zeilenende. */
export async function gitOut(cwd: string, args: string[], env?: Record<string, string>): Promise<string> {
  const r = await git(cwd, args, env)
  if (!r.ok) throw new Error(t('git {command} failed: {error}', { command: args[0], error: r.err.split('\n')[0] || t('unknown error') }))
  return r.out.replace(/\n$/, '')
}

/** Einträge aus `git status --porcelain -z` (nur Pfade). */
export function parsePorcelainZ(out: string): string[] {
  const parts = out.split('\0')
  const files: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    if (p.length < 4) continue
    const x = p[0]
    files.push(p.slice(3))
    // Bei Umbenennung/Kopie folgt der alte Pfad als eigener Eintrag
    if (x === 'R' || x === 'C') i++
  }
  return files
}

// ---------------------------------------------------------------------------------------------
// Ausführungsort für git: lokal (execFile) oder am SSH-Ziel (je Aufruf ein `ssh -T`, Argumente gequotet).

export type GitRunner = (cwd: string, args: string[], env?: Record<string, string>, timeoutMs?: number) => Promise<GitResult>

export interface GitHost {
  /** null = lokal; sonst z. B. "ssh:mini". */
  location: string | null
  run: GitRunner
}

export const LOCAL_GIT: GitHost = { location: null, run: git }

/** Wie gitOut, aber am gegebenen Ort. */
export async function gitOutAt(host: GitHost, cwd: string, args: string[], env?: Record<string, string>): Promise<string> {
  const r = await host.run(cwd, args, env)
  if (!r.ok) throw new Error(t('git {command} failed: {error}', { command: args[0], error: r.err.split('\n')[0] || t('unknown error') }))
  return r.out.replace(/\n$/, '')
}
