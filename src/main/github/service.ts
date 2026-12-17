// GitHub über die gh-CLI des Nutzers: Status, Repos (nur lesend), Klonen, origin setzen.
// Nie anmelden, nie Repos auf GitHub anlegen, nie pushen – das bleibt beim Nutzer bzw. bei den PR-Knöpfen der Threads.
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type { GithubBinding, GithubRepo, GithubStatus } from '@shared/api/github'
import type { Project } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { GH_LOGIN_COMMAND, ghBinary, githubRemote, isGithubUrl } from '../review/gh'
import { git, runCmd } from '../review/git'
import { isInbox } from '../threads/inbox'

const GH_ENV = { GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1' }
const NAME_RE = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*\/[A-Za-z0-9_.][A-Za-z0-9_.-]*$/
const CLONE_TIMEOUT_MS = 10 * 60_000

function gh(): string {
  const bin = ghBinary()
  if (!bin) throw new Error('Die GitHub-CLI (gh) ist nicht installiert – zum Beispiel mit „brew install gh“, danach „gh auth login“.')
  return bin
}

function ghError(what: string, r: { err: string; out: string }): Error {
  const line = (r.err || r.out).split('\n').map((l) => l.trim()).find(Boolean) ?? 'unbekannter Fehler'
  if (/auth login|not logged|authentication/i.test(line)) return new Error(`${what}: gh ist nicht angemeldet – im Terminal „${GH_LOGIN_COMMAND}“ ausführen.`)
  return new Error(`${what}: ${line}`)
}

export function validRepoName(nameWithOwner: string): boolean {
  return NAME_RE.test(nameWithOwner) && !nameWithOwner.split('/').some((p) => p === '.' || p === '..')
}

/** owner/name aus einer GitHub-Adresse (https, ssh, git@); null, wenn keine. */
export function nameFromUrl(url: string): string | null {
  const m = url.trim().match(/github\.com[:/]+([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i)
  return m ? `${m[1]}/${m[2]}` : null
}

export async function githubStatus(): Promise<GithubStatus> {
  const bin = ghBinary()
  if (!bin) return { installed: false, loggedIn: false, account: null, hint: 'gh ist nicht installiert (z. B. „brew install gh“), danach „gh auth login“.' }
  const r = await runCmd(bin, ['auth', 'status', '--hostname', 'github.com'], { cwd: homedir(), env: GH_ENV, timeoutMs: 15_000 })
  const text = `${r.out}\n${r.err}`
  const account = text.match(/account\s+([A-Za-z0-9-]+)/)?.[1] ?? text.match(/Logged in to github\.com as\s+([A-Za-z0-9-]+)/)?.[1] ?? null
  return r.ok ? { installed: true, loggedIn: true, account, hint: null } : { installed: true, loggedIn: false, account: null, hint: `gh ist nicht angemeldet – im Terminal „${GH_LOGIN_COMMAND}“ ausführen.` }
}

interface RawRepo {
  nameWithOwner?: string
  description?: string | null
  isPrivate?: boolean
  isFork?: boolean
  updatedAt?: string | null
  isArchived?: boolean
  url?: string
  defaultBranchRef?: { name?: string } | null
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
      url: r.url ?? `https://github.com/${r.nameWithOwner}`,
      defaultBranch: r.defaultBranchRef?.name || null
    }))
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
}

/** Repos des Kontos bzw. einer Organisation (nur lesend). */
export async function listRepos(owner?: string | null): Promise<GithubRepo[]> {
  if (owner && !/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(owner)) throw new Error('Ungültiger Konto- oder Organisationsname')
  const args = ['repo', 'list', ...(owner ? [owner] : []), '--limit', '1000', '--json', 'nameWithOwner,description,isPrivate,isFork,isArchived,updatedAt,url,defaultBranchRef']
  const r = await runCmd(gh(), args, { cwd: homedir(), env: GH_ENV, timeoutMs: 60_000 })
  if (!r.ok) throw ghError('Repos nicht lesbar', r)
  return parseRepoList(r.out)
}

/** Organisationen des angemeldeten Kontos. */
export async function listOwners(): Promise<string[]> {
  const r = await runCmd(gh(), ['api', '--paginate', 'user/orgs', '--jq', '.[].login'], { cwd: homedir(), env: GH_ENV, timeoutMs: 30_000 })
  if (!r.ok) throw ghError('Organisationen nicht lesbar', r)
  return r.out.split('\n').map((s) => s.trim()).filter((s) => /^[A-Za-z0-9][A-Za-z0-9-]*$/.test(s))
}

/** Klont nach <parentDir>/<name>. Bricht ab, wenn der Zielordner schon existiert (nichts wird überschrieben). */
export async function cloneRepo(nameWithOwner: string, parentDir: string): Promise<string> {
  if (!validRepoName(nameWithOwner)) throw new Error('Ungültiger Repo-Name (erwartet: besitzer/name)')
  if (!parentDir || !isAbsolute(parentDir)) throw new Error('Zielordner muss ein absoluter Pfad sein')
  if (!existsSync(parentDir)) mkdirSync(parentDir, { recursive: true })
  if (!statSync(parentDir).isDirectory()) throw new Error('Zielordner ist kein Ordner')
  const dest = join(parentDir, nameWithOwner.split('/')[1])
  if (existsSync(dest)) throw new Error(`„${dest}“ existiert schon – anderen Zielordner wählen oder das vorhandene Repo als Projekt öffnen.`)
  const r = await runCmd(gh(), ['repo', 'clone', nameWithOwner, dest, '--', '--quiet'], { cwd: parentDir, env: { ...GH_ENV, GIT_TERMINAL_PROMPT: '0' }, timeoutMs: CLONE_TIMEOUT_MS })
  if (!r.ok || !existsSync(join(dest, '.git'))) {
    // Halb angelegten Ordner wieder weg – er existierte vorher nicht (oben geprüft), es geht also nichts Fremdes verloren
    rmSync(dest, { recursive: true, force: true })
    throw r.ok ? new Error('Klonen fehlgeschlagen: kein Repo im Zielordner') : ghError('Klonen fehlgeschlagen', r)
  }
  return dest
}

/** Klonen und gleich als lokales Projekt anlegen (Name = Repo-Name). */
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
  if (!p) throw new Error('Projekt nicht gefunden')
  if (p.location !== 'local') throw new Error('GitHub-Anbindung geht nur für Projekte auf diesem Mac')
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

/** GitHub-Remote nach eingetragener Adresse (vor insteadOf-Umschreibung) – nur für die Anzeige der Anbindung. */
async function configuredGithubRemote(repoTop: string): Promise<{ name: string; url: string } | null> {
  for (const name of (await git(repoTop, ['remote'])).out.split('\n').map((s) => s.trim()).filter(Boolean)) {
    const u = await git(repoTop, ['config', '--get', `remote.${name}.url`])
    if (u.ok && isGithubUrl(u.out)) return { name, url: u.out.trim() }
  }
  return null
}

/**
 * GitHub-Repo als Remote eintragen (nur lokal, nichts wird gepusht). Ohne origin heißt er „origin“; zeigt origin schon
 * woanders hin (z. B. Gitea), bleibt der unangetastet und der neue heißt „github“. Vorher wird gelesen (fetch) und
 * geprüft, dass lokales Repo und GitHub-Repo eine gemeinsame Geschichte haben – sonst wird nichts eingetragen.
 */
export async function bindProject(projectId: string, nameWithOwner: string): Promise<GithubBinding> {
  if (!validRepoName(nameWithOwner)) throw new Error('Ungültiger Repo-Name (erwartet: besitzer/name)')
  const path = projectPath(projectId)
  const before = await projectBinding(projectId)
  if (!before.isRepo) throw new Error('Der Projektordner ist kein Git-Repo – erst „git init“ oder ein Repo klonen.')
  if (before.remote) throw new Error(`Schon verbunden mit ${before.remote.nameWithOwner ?? before.remote.url}.`)
  const name = (await git(path, ['remote', 'get-url', 'origin'])).ok ? 'github' : 'origin'
  if ((await git(path, ['remote', 'get-url', name])).ok) throw new Error(`Es gibt schon einen Remote „${name}“ – das ändert Leitstand nicht.`)
  // Wie gh selbst klont: SSH, wenn der Nutzer das in gh eingestellt hat, sonst HTTPS (Anmeldung dann über gh)
  const url = (await gitProtocol()) === 'ssh' ? `git@github.com:${nameWithOwner}.git` : `https://github.com/${nameWithOwner}.git`
  const add = await git(path, ['remote', 'add', name, url])
  if (!add.ok) throw new Error(`Remote konnte nicht gesetzt werden: ${add.err.split('\n')[0]}`)
  const undo = async (msg: string): Promise<never> => {
    await git(path, ['remote', 'remove', name])
    throw new Error(msg)
  }
  const fetched = await git(path, ['fetch', '--quiet', name], { GIT_TERMINAL_PROMPT: '0' }, 5 * 60_000)
  if (!fetched.ok) return undo(`GitHub-Repo nicht erreichbar: ${fetched.err.split('\n')[0] || 'unbekannter Fehler'}`)
  const localHead = await git(path, ['rev-parse', '--verify', '--quiet', 'HEAD'])
  const remoteHeads = (await git(path, ['for-each-ref', '--format=%(objectname)', `refs/remotes/${name}/`])).out.split('\n').filter(Boolean)
  // Beide Seiten haben Commits, aber keinen gemeinsamen: der nächste PR würde fremde Geschichte pushen
  if (localHead.ok && remoteHeads.length) {
    const shared = await Promise.all(remoteHeads.map((h) => git(path, ['merge-base', 'HEAD', h])))
    if (!shared.some((r) => r.ok && r.out.trim())) return undo(`${nameWithOwner} und dieser Ordner haben keine gemeinsame Geschichte – nicht verbunden.`)
  }
  return projectBinding(projectId)
}

/** Elternordner, in dem die meisten lokalen Projekte liegen; sonst ~/Projekte, sonst Home. */
export function defaultCloneDir(): string {
  const counts = new Map<string, number>()
  for (const p of getRepo().listProjects()) if (p.location === 'local' && isAbsolute(p.path) && !isInbox(p.id)) counts.set(dirname(p.path), (counts.get(dirname(p.path)) ?? 0) + 1)
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
  if (best && existsSync(best)) return best
  const projekte = join(homedir(), 'Projekte')
  return existsSync(projekte) ? projekte : homedir()
}
