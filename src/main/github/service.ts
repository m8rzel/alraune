// GitHub via the user's gh CLI: status, repos (read-only), clone, set origin.
// Never sign in, never create repos on GitHub, never push – that stays with the user or the threads' PR buttons.
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { GithubBinding, GithubRepo, GithubStatus } from '@shared/api/github'
import type { Project } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { chosenProjectsDir } from '../projects/default-dir'
import { GH_LOGIN_COMMAND, ghBinary, githubRemote, isGithubUrl } from '../review/gh'
import { git, runCmd, type GitResult } from '../review/git'
import { childPathEnv } from '../harness/util'
import { isInbox } from '../threads/inbox'
import { PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'

const GH_ENV = { GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1' }
const NAME_RE = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*\/[A-Za-z0-9_.][A-Za-z0-9_.-]*$/
const CLONE_TIMEOUT_MS = 10 * 60_000

function gh(): string {
  const bin = ghBinary()
  if (!bin) throw new Error(t('The GitHub CLI (gh) is not installed – for example run “brew install gh”, then “gh auth login”.'))
  return bin
}

function ghError(what: string, r: { err: string; out: string }): Error {
  const line = (r.err || r.out).split('\n').map((l) => l.trim()).find(Boolean) ?? t('unknown error')
  if (/auth login|not logged|authentication/i.test(line)) return new Error(t('{what}: gh is not signed in – run “{command}” in the terminal.', { what, command: GH_LOGIN_COMMAND }))
  return new Error(`${what}: ${line}`)
}

export function validRepoName(nameWithOwner: string): boolean {
  return NAME_RE.test(nameWithOwner) && !nameWithOwner.split('/').some((p) => p === '.' || p === '..')
}

/** owner/name from a GitHub address (https, ssh, git@); null if none. */
export function nameFromUrl(url: string): string | null {
  const m = url.trim().match(/github\.com[:/]+([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i)
  return m ? `${m[1]}/${m[2]}` : null
}

export async function githubStatus(): Promise<GithubStatus> {
  const bin = ghBinary()
  if (!bin) return { installed: false, loggedIn: false, account: null, hint: t('gh is not installed (e.g. “brew install gh”), then run “gh auth login”.') }
  const r = await runCmd(bin, ['auth', 'status', '--hostname', 'github.com'], { cwd: homedir(), env: GH_ENV, timeoutMs: 15_000 })
  const text = `${r.out}\n${r.err}`
  const account = text.match(/account\s+([A-Za-z0-9-]+)/)?.[1] ?? text.match(/Logged in to github\.com as\s+([A-Za-z0-9-]+)/)?.[1] ?? null
  return r.ok ? { installed: true, loggedIn: true, account, hint: null } : { installed: true, loggedIn: false, account: null, hint: t('gh is not signed in – run “{command}” in the terminal.', { command: GH_LOGIN_COMMAND }) }
}

interface RawRepo {
  nameWithOwner?: string
  description?: string | null
  isPrivate?: boolean
  isFork?: boolean
  updatedAt?: string | null
  isArchived?: boolean
  url?: string
}

export function parseRepoList(json: string): GithubRepo[] {
  const raw = JSON.parse(json || '[]') as RawRepo[]
  return raw
    .filter((r) => r.nameWithOwner && validRepoName(r.nameWithOwner) && !r.isArchived)
    .map((r) => ({
      nameWithOwner: r.nameWithOwner!,
      description: r.description || null,
      isPrivate: !!r.isPrivate,
      isFork: !!r.isFork,
      updatedAt: r.updatedAt ?? null,
      url: r.url ?? `https://github.com/${r.nameWithOwner}`
    }))
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
}

/** Repos of the account or of an organization (read-only). */
export async function listRepos(owner?: string | null): Promise<GithubRepo[]> {
  if (owner && !/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(owner)) throw new Error(t('Invalid account or organization name'))
  const args = ['repo', 'list', ...(owner ? [owner] : []), '--limit', '1000', '--json', 'nameWithOwner,description,isPrivate,isFork,isArchived,updatedAt,url'] // without defaultBranchRef: costs seconds with many repos
  const r = await runCmd(gh(), args, { cwd: homedir(), env: GH_ENV, timeoutMs: 60_000 })
  if (!r.ok) throw ghError(t('Could not read repos'), r)
  return parseRepoList(r.out)
}

/** Organizations of the signed-in account. */
export async function listOwners(): Promise<string[]> {
  const r = await runCmd(gh(), ['api', '--paginate', 'user/orgs', '--jq', '.[].login'], { cwd: homedir(), env: GH_ENV, timeoutMs: 30_000 })
  if (!r.ok) throw ghError(t('Could not read organizations'), r)
  return r.out.split('\n').map((s) => s.trim()).filter((s) => /^[A-Za-z0-9][A-Za-z0-9-]*$/.test(s))
}

const CLONING_KEY = 'github.cloning'
const TEMP_RE = /^\.alraune-clone-[0-9a-f]{12}$/

function noteClone(path: string, running: boolean): void {
  const rest = getRepo().getSetting<string[]>(CLONING_KEY, []).filter((p) => p !== path)
  getRepo().setSetting(CLONING_KEY, running ? [...rest, path] : rest)
}

/** At the start: remove what clones left behind that were running when the app quit. */
export function sweepClones(): void {
  for (const path of getRepo().getSetting<string[]>(CLONING_KEY, [])) {
    // Drive not connected right now: try again at the next start
    if (!existsSync(dirname(path))) continue
    try {
      if (TEMP_RE.test(basename(path))) rmSync(path, { recursive: true, force: true })
      noteClone(path, false)
    } catch (err) {
      console.warn('[github] Unfinished clone:', err)
    }
  }
}

/** Like runCmd, but when it ends early everything it started ends with it: gh leaves the work to git. */
function runClone(args: string[], cwd: string, signal?: AbortSignal): Promise<GitResult> {
  return new Promise((resolve) => {
    const win = process.platform === 'win32'
    const child = spawn(gh(), args, { cwd, detached: !win, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, ...GH_ENV, GIT_TERMINAL_PROMPT: '0', PATH: childPathEnv() } })
    let err = ''
    child.stderr.on('data', (d: Buffer) => {
      if (err.length < 8000) err += d.toString()
    })
    const stop = (): void => {
      try {
        if (child.pid && win) execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], () => undefined)
        else if (child.pid) process.kill(-child.pid, 'SIGKILL')
      } catch {
        /* already ended */
      }
    }
    const timer = setTimeout(stop, CLONE_TIMEOUT_MS)
    signal?.addEventListener('abort', stop)
    process.once('exit', stop)
    const end = (code: number, problem = ''): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
      process.off('exit', stop)
      resolve({ ok: code === 0, code, out: '', err: err.trim() || problem })
    }
    child.on('error', (e) => end(1, e.message))
    child.on('close', (code) => end(code ?? 1))
  })
}

/**
 * Clones into <parentDir>/<name>. Aborts if the target folder already exists (nothing is overwritten).
 * The folder gets its name only when everything is there, so an interrupted clone never looks like a finished one.
 */
export async function cloneRepo(nameWithOwner: string, parentDir: string, signal?: AbortSignal): Promise<string> {
  if (!validRepoName(nameWithOwner)) throw new Error(t('Invalid repo name (expected: owner/name)'))
  if (!parentDir || !isAbsolute(parentDir)) throw new Error(t('The target folder must be an absolute path'))
  if (!existsSync(parentDir)) mkdirSync(parentDir, { recursive: true })
  if (!statSync(parentDir).isDirectory()) throw new Error(t('The target folder is not a folder'))
  const dest = join(parentDir, nameWithOwner.split('/')[1])
  const assertFree = (): void => {
    if (lstatSync(dest, { throwIfNoEntry: false })) throw new Error(t('“{path}” already exists – choose another target folder or open the existing repo as a project.', { path: dest }))
  }
  assertFree()
  const temp = join(parentDir, `.alraune-clone-${randomUUID().replace(/-/g, '').slice(0, 12)}`)
  noteClone(temp, true)
  try {
    const r = await runClone(['repo', 'clone', nameWithOwner, temp, '--', '--quiet'], parentDir, signal)
    signal?.throwIfAborted()
    if (!r.ok) throw ghError(t('Clone failed'), r)
    if (!existsSync(join(temp, '.git'))) throw new Error(t('Clone failed: no repo in the target folder'))
    assertFree()
    renameSync(temp, dest)
    return dest
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
    // Drive gone in the middle: stays noted for sweepClones
    if (existsSync(parentDir)) noteClone(temp, false)
  }
}

/** Clone and immediately create it as a local project (name = repo name). */
export async function cloneAsProject(nameWithOwner: string, parentDir: string, color?: string): Promise<Project> {
  const dest = await cloneRepo(nameWithOwner, parentDir)
  const p = getRepo().createProject({ name: nameWithOwner.split('/')[1], path: dest, color })
  getRepo().addEvent('project.created', { name: p.name, path: p.path, github: nameWithOwner }, p.id)
  emitUi({ type: 'projects.changed' })
  return p
}

async function gitProtocol(): Promise<'ssh' | 'https'> {
  const bin = ghBinary()
  if (!bin) return 'https'
  const r = await runCmd(bin, ['config', 'get', 'git_protocol', '--host', 'github.com'], { cwd: homedir(), env: GH_ENV, timeoutMs: 10_000 })
  return r.ok && r.out.trim() === 'ssh' ? 'ssh' : 'https'
}

function projectPath(projectId: string): string {
  const p = getRepo().getProject(projectId)
  if (!p) throw new Error(t('Project not found'))
  if (p.location !== 'local') throw new Error(t('GitHub can only be connected for projects on this Mac'))
  return p.path
}

export async function projectBinding(projectId: string): Promise<GithubBinding> {
  const path = projectPath(projectId)
  if (!existsSync(path)) return { isRepo: false, remote: null }
  const top = await git(path, ['rev-parse', '--show-toplevel'])
  if (!top.ok) return { isRepo: false, remote: null }
  const remote = (await githubRemote(top.out.trim())) ?? (await configuredGithubRemote(top.out.trim()))
  return { isRepo: true, remote: remote ? { ...remote, nameWithOwner: nameFromUrl(remote.url) } : null }
}

/** GitHub remote by its configured address (before insteadOf rewriting) – only for displaying the connection. */
async function configuredGithubRemote(repoTop: string): Promise<{ name: string; url: string } | null> {
  for (const name of (await git(repoTop, ['remote'])).out.split('\n').map((s) => s.trim()).filter(Boolean)) {
    const u = await git(repoTop, ['config', '--get', `remote.${name}.url`])
    if (u.ok && isGithubUrl(u.out)) return { name, url: u.out.trim() }
  }
  return null
}

/**
 * Add a GitHub repo as a remote (local only, nothing is pushed). Without origin it is called "origin"; if origin already
 * points elsewhere (e.g. Gitea), that one stays untouched and the new one is called "github". It first reads (fetch) and
 * checks that the local repo and the GitHub repo share a history – otherwise nothing is added.
 */
export async function bindProject(projectId: string, nameWithOwner: string): Promise<GithubBinding> {
  if (!validRepoName(nameWithOwner)) throw new Error(t('Invalid repo name (expected: owner/name)'))
  const path = projectPath(projectId)
  const before = await projectBinding(projectId)
  if (!before.isRepo) throw new Error(t('The project folder is not a Git repo – run “git init” or clone a repo first.'))
  if (before.remote) throw new Error(t('Already connected to {repo}.', { repo: before.remote.nameWithOwner ?? before.remote.url }))
  const name = (await git(path, ['remote', 'get-url', 'origin'])).ok ? 'github' : 'origin'
  if ((await git(path, ['remote', 'get-url', name])).ok) throw new Error(t('A remote “{name}” already exists – {product} does not change it.', { name, product: PRODUCT_NAME }))
  // Like gh itself clones: SSH if the user has set that in gh, otherwise HTTPS (sign-in then via gh)
  const url = (await gitProtocol()) === 'ssh' ? `git@github.com:${nameWithOwner}.git` : `https://github.com/${nameWithOwner}.git`
  const add = await git(path, ['remote', 'add', name, url])
  if (!add.ok) throw new Error(t('Could not set the remote: {error}', { error: add.err.split('\n')[0] }))
  const undo = async (msg: string): Promise<never> => {
    await git(path, ['remote', 'remove', name])
    throw new Error(msg)
  }
  const fetched = await git(path, ['fetch', '--quiet', name], { GIT_TERMINAL_PROMPT: '0' }, 5 * 60_000)
  if (!fetched.ok) return undo(t('GitHub repo not reachable: {error}', { error: fetched.err.split('\n')[0] || t('unknown error') }))
  const localHead = await git(path, ['rev-parse', '--verify', '--quiet', 'HEAD'])
  const remoteHeads = (await git(path, ['for-each-ref', '--format=%(objectname)', `refs/remotes/${name}/`])).out.split('\n').filter(Boolean)
  // Both sides have commits, but none in common: the next PR would push a foreign history
  if (localHead.ok && remoteHeads.length) {
    const shared = await Promise.all(remoteHeads.map((h) => git(path, ['merge-base', 'HEAD', h])))
    if (!shared.some((r) => r.ok && r.out.trim())) return undo(t('{repo} and this folder have no shared history – not connected.', { repo: nameWithOwner }))
  }
  return projectBinding(projectId)
}

/** The default folder from the settings; otherwise the parent folder that contains most local projects; otherwise ~/Projekte, otherwise home. */
export function defaultCloneDir(): string {
  const chosen = chosenProjectsDir(getRepo())
  if (chosen) return chosen
  const counts = new Map<string, number>()
  for (const p of getRepo().listProjects()) if (p.location === 'local' && isAbsolute(p.path) && !isInbox(p.id)) counts.set(dirname(p.path), (counts.get(dirname(p.path)) ?? 0) + 1)
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
  if (best && existsSync(best)) return best
  const projekte = join(homedir(), 'Projekte')
  return existsSync(projekte) ? projekte : homedir()
}
