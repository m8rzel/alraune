// Keeps the project folder up to date: threads work in their own worktrees, so what they push (or what comes from another
// computer) would otherwise never reach it. Fetches only the upstream of the checked-out branch, quietly and rarely, and
// moves the folder forward only if nothing can be lost: `merge --ff-only`, no uncommitted changes, no own commits, no thread
// working in it, no merge or rebase in progress. Never stash, reset, rebase, force, switch branches, create commits or push.
// Folders without git, remote or upstream, offline and without credentials: nothing happens. Folders over SSH: not covered.
import { existsSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative } from 'node:path'
import type { FolderState } from '@shared/folder-state'
import { canUpdateFolder, folderReason } from '@shared/folder-state'
import type { Project, ThreadStatus } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { git, overlappingPaths, parsePorcelainZ } from '../review/git'
import { t } from '@shared/i18n'

/** Time between two fetches of the same branch, unless something was just pushed or merged. */
export const FETCH_GAP_MS = 60_000
/** Nobody waits longer than this for a fetch. A large one then finishes in the background and counts from the next look on. */
const FETCH_WAIT_MS = 10_000
const FETCH_TIMEOUT_MS = 5 * 60_000
/** A thread start waits this long at most; the fetch then finishes in the background. */
const START_WAIT_MS = 3_000
/** Updating the files must never be cut off halfway; only a hanging filter (e.g. Git LFS) is ended at some point. */
export const UPDATE_TIMEOUT_MS = 10 * 60_000
const BUSY: ThreadStatus[] = ['running', 'queued', 'needs_you']
const IN_PROGRESS = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'rebase-merge', 'rebase-apply', 'index.lock']
/** Runs unattended: no hooks from the repo. */
export const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null']

interface Upstream {
  /** Root of the repo. */
  top: string
  branch: string
  remote: string
  /** Branch on the remote, e.g. refs/heads/main. */
  remoteRef: string
  /** Local copy of it, e.g. refs/remotes/origin/main. */
  ref: string
}

/** Is there a repo at all? Known without starting git, because this also runs after every thread run. */
function insideRepo(path: string): boolean {
  for (let dir = real(path); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return true
    if (dir === dirname(dir)) return false
  }
}

/** Upstream of the checked-out branch; null without git, commit, remote or upstream and with a detached HEAD. */
async function upstreamOf(path: string): Promise<Upstream | null> {
  if (!path || !existsSync(path) || !insideRepo(path)) return null
  const top = await git(path, ['rev-parse', '--show-toplevel'])
  const head = top.ok ? await git(path, ['symbolic-ref', '-q', 'HEAD']) : top
  if (!head.ok) return null
  const info = await git(path, ['for-each-ref', '--format=%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)', head.out.trim()])
  const [ref = '', remote = '', remoteRef = ''] = info.out.trim().split('\0')
  if (!ref.startsWith('refs/remotes/') || !remote || !remoteRef) return null
  return { top: top.out.trim(), branch: head.out.trim().replace(/^refs\/heads\//, ''), remote, remoteRef, ref }
}

interface Position {
  head: string
  upstream: string
  ahead: number
  behind: number
}

async function positionOf(u: Upstream): Promise<Position | null> {
  const [ids, count] = await Promise.all([git(u.top, ['rev-parse', 'HEAD', u.ref]), git(u.top, ['rev-list', '--left-right', '--count', `HEAD...${u.ref}`])])
  if (!ids.ok || !count.ok) return null
  const [head, upstream] = ids.out.trim().split('\n')
  const [ahead, behind] = count.out.trim().split(/\s+/).map(Number)
  return { head, upstream, ahead, behind }
}

// ---------------------------------------------------------------------------------------------
// Fetch

/** Nobody is there to answer: no terminal prompt, no password window, no question about unknown hosts. */
async function quietEnv(top: string): Promise<Record<string, string>> {
  const env: Record<string, string> = { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', GCM_INTERACTIVE: 'never' }
  const own = process.env.GIT_SSH_COMMAND || (await git(top, ['config', '--get', 'core.sshCommand'])).out.trim()
  // The user's own ssh command stays; options are only added if it is a plain ssh
  if (own ? /^(?:\S*\/)?ssh(?:\s|$)/.test(own) : !process.env.GIT_SSH) env.GIT_SSH_COMMAND = `${own || 'ssh'} -o BatchMode=yes -o ConnectTimeout=8`
  return env
}

const fetches = new Map<string, { at: number; run: Promise<void> | null }>()

/** Fetch only this one branch into its remote-tracking ref. Errors do not matter: then the last known state counts. */
async function fetchUpstream(u: Upstream, minGapMs: number): Promise<void> {
  if (minGapMs === Infinity) return
  const key = `${u.top}\0${u.ref}`
  const last = fetches.get(key)
  if (last?.run && minGapMs > 0) return atMost(last.run, FETCH_WAIT_MS)
  // Something was just pushed or merged: a fetch that is already under way may not have seen it
  if (last?.run) await atMost(last.run, FETCH_WAIT_MS)
  const again = fetches.get(key)
  if (again?.run) return atMost(again.run, FETCH_WAIT_MS)
  if (again && Date.now() - again.at < minGapMs) return
  if (standsStill(u.top)) return
  const run = (async () => {
    const args = ['-c', 'credential.interactive=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--refmap=', u.remote, `+${u.remoteRef}:${u.ref}`]
    await git(u.top, args, await quietEnv(u.top), FETCH_TIMEOUT_MS)
  })().finally(() => fetches.set(key, { at: Date.now(), run: null }))
  fetches.set(key, { at: Date.now(), run })
  return atMost(run, FETCH_WAIT_MS)
}

// ---------------------------------------------------------------------------------------------
// Update

const locks = new Map<string, Promise<unknown>>()
/** One at a time per repo: updating here and applying a thread (review/merge.ts) both move the checked-out branch. */
export function withFolderLock<T>(repoTop: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(repoTop) ?? Promise.resolve()).then(fn, fn)
  const settled = run.catch(() => undefined)
  locks.set(repoTop, settled)
  void settled.then(() => locks.get(repoTop) === settled && locks.delete(repoTop))
  return run
}

const real = (p: string): string => {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}
const inside = (dir: string, path: string): boolean => {
  const rel = relative(real(dir), real(path))
  return !rel || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** Projects of this computer in this repo (a project can be a subfolder, and several can share a repo). */
export function projectsIn(top: string): Project[] {
  try {
    return getRepo()
      .listProjects(true)
      .filter((p) => !(p.location ?? 'local').startsWith('ssh:') && !!p.path && inside(top, p.path))
  } catch {
    return [] // no context (tests)
  }
}

const held = new Set<string>()

/**
 * A device handoff is moving this project: its folder stays as it is until the returned function is called. Waits for a fetch
 * and an update that are under way. Otherwise the folder would change while it is packed, or after it is locked, and the next handoff would warn.
 */
export async function holdFolder(projectId: string): Promise<() => void> {
  held.add(projectId)
  const path = getRepo().getProject(projectId)?.path
  const top = path && existsSync(path) && insideRepo(path) ? await git(path, ['rev-parse', '--show-toplevel']) : null
  if (top?.ok) {
    const running = [...fetches].flatMap(([key, f]) => (f.run && key.startsWith(`${top.out.trim()}\0`) ? [f.run] : []))
    await atMost(Promise.all(running), FETCH_WAIT_MS)
    await withFolderLock(top.out.trim(), async () => undefined)
  }
  return () => void held.delete(projectId)
}

/** Being handed off right now, or everything in it runs on another computer. Looked up again after the fetch, which takes a while. */
function standsStill(top: string): boolean {
  const here = projectsIn(top)
  return here.some((p) => held.has(p.id)) || (here.length > 0 && here.every((p) => !!p.lockedByDevice))
}

/** Is a thread working directly in the folder, without its own worktree? */
const threadWorksIn = (top: string): boolean => projectsIn(top).some((p) => getRepo().listThreads(p.id).some((x) => !x.branch && !!x.worktreePath && BUSY.includes(x.status) && inside(top, x.worktreePath)))

/** State of a folder that is behind; null = up to date. */
async function inspect(u: Upstream, pos: Position): Promise<FolderState | null> {
  if (!pos.behind) return null
  const state = (blocker: FolderState['blocker'], files = 0): FolderState => ({ branch: u.branch, behind: pos.behind, blocker, files })
  const gitDir = (await git(u.top, ['rev-parse', '--absolute-git-dir'])).out.trim()
  if (IN_PROGRESS.some((f) => existsSync(join(gitDir, f)))) return state('operation')
  if (pos.ahead) return state('diverged')
  if (threadWorksIn(u.top)) return state('thread')
  const status = await git(u.top, ['--no-optional-locks', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'])
  if (!status.ok) return state('operation')
  const open = parsePorcelainZ(status.out)
  if (!open.length) return state(null)
  const changed = await git(u.top, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', pos.head, pos.upstream])
  const files = overlappingPaths(open, changed.out.split('\0').filter(Boolean)).length
  return files ? state('overlap', files) : state('changes')
}

/** git itself refuses if a file would be overwritten, also an ignored one (--no-overwrite-ignore). */
async function fastForward(u: Upstream, to: string): Promise<string | null> {
  const r = await git(u.top, [...NO_HOOKS, 'merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', '-q', to], await quietEnv(u.top), UPDATE_TIMEOUT_MS)
  return r.ok ? null : r.err
}

type Moved = (repoTop: string, known: boolean) => Promise<void>
const movedHooks = new Set<Moved>()
/** Commit each folder was at when last looked at: the user may also have pulled or merged by hand. */
const seenHeads = new Map<string, string>()
/** Called when a folder is at another commit than before (review/arrived.ts: threads whose changes came with it). known = false: first look since the app started. */
export function onFolderMoved(fn: Moved): void {
  movedHooks.add(fn)
}

export interface SyncOptions {
  /** 0 = fetch now, Infinity = only what is already known locally. */
  minGapMs?: number
  /** On click: also with uncommitted changes the update does not touch. Fails with the reason if it is not possible. */
  byUser?: boolean
}

/** Fetch and, if safe, move the folder forward. Returns what is left to say; null = up to date or not our business. */
export async function syncFolder(path: string, opts: SyncOptions = {}): Promise<FolderState | null> {
  const first = await upstreamOf(path)
  if (!first) return null
  await fetchUpstream(first, opts.minGapMs ?? FETCH_GAP_MS)
  const { state, moved, error } = await withFolderLock(first.top, async () => {
    // Read again: the branch may have been switched during the fetch
    const u = standsStill(first.top) ? null : await upstreamOf(path)
    const pos = u && (await positionOf(u))
    const state = u && pos ? await inspect(u, pos) : null
    if (!u || !pos || !state || !(opts.byUser ? canUpdateFolder(state) : state.blocker === null)) return { state, moved: false, error: null }
    const error = await fastForward(u, pos.upstream)
    if (error) console.warn('[folder] Not updated:', error.split('\n')[0])
    return { state: error ? state : null, moved: !error, error }
  })
  const head = (await git(first.top, ['rev-parse', 'HEAD'])).out.trim()
  const seen = seenHeads.get(first.top)
  seenHeads.set(first.top, head)
  if (moved || head !== seen) for (const fn of movedHooks) await fn(first.top, moved || !!seen).catch((err) => console.warn('[folder] After the update:', err))
  if (opts.byUser && state) throw new Error(error ? t('Not updated, nothing was changed: {error}', { error: error.split('\n')[0] }) : folderReason(state))
  return state
}

const syncable = (p: Project | null): p is Project => !!p && !p.lockedByDevice && !(p.location ?? 'local').startsWith('ssh:')
const shown = new Map<string, string>()

/** Same for a project, and tells the UI if there is something new. */
export async function syncProject(projectId: string, opts: SyncOptions = {}): Promise<FolderState | null> {
  const p = getRepo().getProject(projectId)
  if (!syncable(p)) return null
  if (opts.byUser && held.has(projectId)) throw new Error(t('A device handoff is already running for this project'))
  const state = await syncFolder(p.path, opts)
  const now = JSON.stringify(state)
  if ((shown.get(projectId) ?? 'null') !== now) {
    shown.set(projectId, now)
    emitUi({ type: 'project.folder', projectId })
  }
  return state
}

/** Resolves after ms at the latest; the work itself continues. */
const atMost = (work: Promise<unknown>, ms: number): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    void work.catch((err) => console.warn('[folder]', err)).then(() => (clearTimeout(timer), resolve()))
  })

/** Bring the folder up to date before something builds on it, without ever holding it up for long. */
export const freshen = (path: string, minGapMs = FETCH_GAP_MS): Promise<void> => atMost(syncFolder(path, { minGapMs }), START_WAIT_MS)

/**
 * Commit a new thread starts from. Usually the folder's own state, which includes commits that are not pushed yet. Only if
 * the folder has nothing of its own and could not be updated (e.g. uncommitted changes), the newer state of its upstream.
 */
export async function threadStartPoint(path: string): Promise<string> {
  const u = await upstreamOf(path)
  const pos = u && (await positionOf(u))
  return pos && pos.behind && !pos.ahead ? pos.upstream : 'HEAD'
}
