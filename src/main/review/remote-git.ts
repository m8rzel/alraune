// Review and apply for projects at an SSH location: the same git steps as locally (diff.ts, merge.ts), only executed
// at the target – via runRemoteScript from locations/remote.ts (the same path as worktree creation and runs).
// Every git call is its own `ssh -T … exec /bin/sh -c '<script>'`; all arguments are POSIX-quoted.
// A thread's worktree lives at the target under <repo>.leitstand-worktrees/<threadId> (remoteWorktreeScript).
import { REMOTE_PATH_EXPORT, runRemoteScript, shq, type RemoteTarget } from '../locations/remote'
import type { GitHost, GitResult } from './git'
import { t as tr } from '@shared/i18n'

/** Diffs can be large (locally 64 MB). */
const REMOTE_MAX_BUFFER = 64 * 1024 * 1024

function envLines(env?: Record<string, string>): string[] {
  return Object.entries(env ?? {})
    .filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
    .map(([k, v]) => `${k}=${shq(v)}; export ${k}`)
}

/** Script for a git call at the target (visible for tests). */
export function remoteGitScript(cwd: string, args: string[], env?: Record<string, string>): string {
  return [
    REMOTE_PATH_EXPORT,
    'GIT_TERMINAL_PROMPT=0; export GIT_TERMINAL_PROMPT',
    ...envLines(env),
    `cd ${shq(cwd)} 2>/dev/null || { echo "${tr('Folder {path} is missing on the target', { path: cwd }).replace(/["$`\\]/g, '')}" >&2; exit 128; }`,
    `exec git ${args.map(shq).join(' ')}`
  ].join('\n')
}

function unreachable(t: RemoteTarget): GitResult {
  return { ok: false, code: -1, out: '', err: tr('{host} not reachable (ssh missing or timed out)', { host: t.host }) }
}

export function remoteGitHost(t: RemoteTarget): GitHost {
  return {
    location: `${t.kind}:${t.host}`,
    async run(cwd, args, env, timeoutMs) {
      const r = await runRemoteScript(t, remoteGitScript(cwd, args, env), { timeoutMs: timeoutMs ?? 60000, maxBuffer: REMOTE_MAX_BUFFER })
      if (!r) return unreachable(t)
      // 255 = ssh itself failed (connection, key)
      const err = r.stderr.trim() || (r.code === 255 ? tr('ssh connection to {host} failed', { host: t.host }) : r.code ? `Code ${r.code}` : '')
      return { ok: r.code === 0, code: r.code, out: r.stdout, err }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Check the thread's working folder at the target (one call)

export interface RemoteWorkdirProbe {
  state: 'ok' | 'noproject' | 'norepo' | 'noworktree' | 'foreign' | 'wrongbranch' | 'unreachable'
  repoTop: string | null
  root: string | null
  branch: string | null
  detail: string | null
}

/**
 * Checks at the target: the project folder is a repo, the thread's worktree lies exactly under
 * <repo>.leitstand-worktrees/<threadId> (never the project folder itself), belongs to the same repo, checked-out branch.
 */
export function remoteWorkdirScript(projectPath: string, worktreePath: string | null, threadId: string): string {
  const id = threadId.replace(/[^A-Za-z0-9_-]/g, '')
  const p = shq(projectPath)
  return [
    REMOTE_PATH_EXPORT,
    `[ -d ${p} ] || { echo R=noproject; exit 0; }`,
    `top=$(git -C ${p} rev-parse --show-toplevel 2>/dev/null) || { echo R=norepo; exit 0; }`,
    'topreal=$(cd "$top" && pwd -P)',
    'echo "TOP=$topreal"',
    `exp="$topreal.leitstand-worktrees/${id}"`,
    // The stored working folder can be a subfolder of the worktree (project in a subfolder of the repo)
    ...(worktreePath ? [`w=${shq(worktreePath)}`, '[ -d "$w" ] || w="$exp"'] : ['w="$exp"']),
    '[ -d "$w" ] || { echo R=noworktree; exit 0; }',
    'root=$(git -C "$w" rev-parse --show-toplevel 2>/dev/null) || { echo R=noworktree; exit 0; }',
    'rootreal=$(cd "$root" && pwd -P)',
    'echo "ROOT=$rootreal"',
    '[ "$rootreal" = "$exp" ] || { echo R=foreign; exit 0; }',
    'a=$(cd "$rootreal" && cd "$(git rev-parse --git-common-dir)" && pwd -P)',
    'b=$(cd "$topreal" && cd "$(git rev-parse --git-common-dir)" && pwd -P)',
    '[ -n "$a" ] && [ "$a" = "$b" ] || { echo R=foreign; exit 0; }',
    'echo "BR=$(git -C "$rootreal" symbolic-ref --short -q HEAD)"',
    'echo R=ok'
  ].join('\n')
}

export function parseRemoteWorkdir(out: string): RemoteWorkdirProbe {
  const kv: Record<string, string> = {}
  for (const line of out.split('\n')) {
    const i = line.indexOf('=')
    if (i > 0) kv[line.slice(0, i)] = line.slice(i + 1)
  }
  const state = (['ok', 'noproject', 'norepo', 'noworktree', 'foreign'] as const).find((s) => s === kv.R) ?? 'unreachable'
  return { state, repoTop: kv.TOP || null, root: kv.ROOT || null, branch: kv.BR ?? null, detail: null }
}

export async function probeRemoteWorkdir(t: RemoteTarget, projectPath: string, worktreePath: string | null, threadId: string, branch: string): Promise<RemoteWorkdirProbe> {
  const r = await runRemoteScript(t, remoteWorkdirScript(projectPath, worktreePath, threadId), { timeoutMs: 30000 })
  if (!r || r.code !== 0) return { state: 'unreachable', repoTop: null, root: null, branch: null, detail: r?.stderr.trim().split('\n').pop() || tr('timed out') }
  const p = parseRemoteWorkdir(r.stdout)
  if (p.state === 'ok' && p.branch !== branch) return { ...p, state: 'wrongbranch' }
  return p
}

// ---------------------------------------------------------------------------------------------
// State of the worktree at the target: HEAD, tree incl. uncommitted changes (temporary index at the target), changed files

export function remoteSnapshotScript(root: string): string {
  return [
    REMOTE_PATH_EXPORT,
    `cd ${shq(root)} || exit 128`,
    'tip=$(git rev-parse HEAD) || exit 1',
    'if [ -z "$(git status --porcelain --untracked-files=all)" ]; then tree=$(git rev-parse "HEAD^{tree}") || exit 1; else',
    '  tmp=$(mktemp -d "${TMPDIR:-/tmp}/leitstand-idx-XXXXXX") || exit 1',
    '  trap \'rm -rf "$tmp"\' EXIT',
    '  gp=$(git rev-parse --git-path index); case "$gp" in /*) ;; *) gp="$PWD/$gp";; esac',
    '  GIT_INDEX_FILE="$tmp/index"; export GIT_INDEX_FILE',
    '  if [ -f "$gp" ]; then cp "$gp" "$tmp/index" || exit 1; else git read-tree HEAD || exit 1; fi',
    '  git add -A -- . >/dev/null || exit 1',
    '  tree=$(git write-tree) || exit 1',
    '  unset GIT_INDEX_FILE',
    'fi',
    'printf "%s\\n%s\\n" "$tip" "$tree"',
    'git status --porcelain -z --untracked-files=all'
  ].join('\n')
}

/** Output: line 1 tip, line 2 tree, then `status --porcelain -z`. */
export function parseRemoteSnapshot(out: string): { tip: string; tree: string; status: string } | null {
  const a = out.indexOf('\n')
  const b = a < 0 ? -1 : out.indexOf('\n', a + 1)
  if (a < 0 || b < 0) return null
  const tip = out.slice(0, a).trim()
  const tree = out.slice(a + 1, b).trim()
  if (!/^[0-9a-f]{40,64}$/.test(tip) || !/^[0-9a-f]{40,64}$/.test(tree)) return null
  return { tip, tree, status: out.slice(b + 1) }
}

export async function remoteSnapshot(t: RemoteTarget, root: string): Promise<{ tip: string; tree: string; status: string }> {
  const r = await runRemoteScript(t, remoteSnapshotScript(root), { timeoutMs: 60000, maxBuffer: REMOTE_MAX_BUFFER })
  if (!r) throw new Error(tr('{host} not reachable (timed out)', { host: t.host }))
  const p = r.code === 0 ? parseRemoteSnapshot(r.stdout) : null
  if (!p) throw new Error(tr('Could not read the worktree state on the target: {error}', { error: r.stderr.trim().split('\n').pop() || tr('code {code}', { code: String(r.code) }) }))
  return p
}
