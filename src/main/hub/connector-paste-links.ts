// Reads links for "Paste a link or configuration": GitHub (README and package file, private repos through the user's
// own gh or Git sign-in), npm and PyPI. Only reads text; nothing from the repo is executed, installed or kept.
import { lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { t } from '@shared/i18n'
import { ghBinary } from '../review/gh'
import { runCmd } from '../review/git'
import { catalogRaw } from './connector-catalog'
import { fetchJson, limitedText, packageSpec, pasteRegistries } from './connector-paste-pin'
import { readDocument, type RawEntry } from './connector-paste-parse'
import { batchSsh, fetchSource } from './plugins'
import { parseJson, parseTomlLite } from './toml-lite'

const MAX_FILE = 1024 * 1024

export type PasteLink =
  | { kind: 'github'; owner: string; repo: string; ref: string; dir: string }
  | { kind: 'npm'; name: string; version: string }
  | { kind: 'pypi'; name: string; version: string }
  | { kind: 'server'; url: string }

const NAME = /^(?!\.{1,2}$)[\w.-]{1,100}$/

/** Is the pasted text a single link? null = something else (JSON, command …). */
export function parseLink(text: string): PasteLink | null {
  const s = text.trim().replace(/^<(.*)>$/, '$1')
  if (!s || /\s/.test(s)) return null
  const ssh = /^(?:git\+)?(?:ssh:\/\/)?git@github\.com[:/](.+)$/i.exec(s) ?? /^github:(.+)$/i.exec(s)
  const web = ssh ? `https://github.com/${ssh[1]}` : /^(github\.com|www\.npmjs\.com|npmjs\.com|pypi\.org)\//i.test(s) ? `https://${s}` : s.replace(/^git\+(?=https:)/i, '')
  if (!/^https?:\/\//i.test(web)) return null
  let u: URL
  try {
    u = new URL(web)
  } catch {
    throw new Error(t('Invalid URL'))
  }
  if (u.username || u.password) throw new Error(t('Please do not put credentials in the URL; enter them as a header'))
  const host = u.hostname.toLowerCase().replace(/^www\./, '')
  let p: string[]
  try {
    p = u.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  } catch {
    throw new Error(t('Invalid URL'))
  }
  if (host === 'github.com') {
    const owner = p[0] ?? ''
    const repo = (p[1] ?? '').replace(/\.git$/, '')
    if (!NAME.test(owner) || !NAME.test(repo)) throw new Error(t('This GitHub link does not lead to a repo. It should look like https://github.com/owner/repo.'))
    const inTree = p[2] === 'tree' || p[2] === 'blob'
    let dir = inTree ? p.slice(4) : []
    if (p[2] === 'blob') dir = dir.slice(0, -1)
    const ref = inTree ? (p[3] ?? '') : /^#[\w./-]+$/.test(u.hash) && ssh ? u.hash.slice(1) : ''
    if ([...dir, ref].some((x) => x === '..' || x === '.' || /[/\\?#\u0000-\u001f]/.test(x))) throw new Error(t('Invalid URL'))
    return { kind: 'github', owner, repo, ref, dir: dir.join('/') }
  }
  if (host === 'npmjs.com' && p[0] === 'package') {
    const scoped = p[1]?.startsWith('@')
    const name = scoped ? `${p[1]}/${p[2] ?? ''}` : (p[1] ?? '')
    const v = p.slice(scoped ? 3 : 2)
    if (!/^(@[\w.~-]+\/)?[\w.~-]+$/.test(name)) throw new Error(t('Invalid npm package name'))
    return { kind: 'npm', name, version: v[0] === 'v' && /^[\w.+-]+$/.test(v[1] ?? '') ? v[1] : '' }
  }
  if (host === 'pypi.org' && p[0] === 'project' && NAME.test(p[1] ?? '')) return { kind: 'pypi', name: p[1], version: /^[\w.+!-]+$/.test(p[2] ?? '') ? p[2] : '' }
  if (/^(gitlab\.com|bitbucket\.org|codeberg\.org|gist\.github\.com|raw\.githubusercontent\.com|npmjs\.com|pypi\.org|hub\.docker\.com|registry\.npmjs\.org)$/.test(host))
    throw new Error(t('Links from {host} can’t be read. Paste the JSON block or the command from its instructions.', { host }))
  return { kind: 'server', url: web }
}

// ---------- GitHub ----------

let apiBase = 'https://api.github.com'
/** Tests only: a different GitHub. */
export function setGithubApi(url: string): void {
  apiBase = url.replace(/\/$/, '')
}

/** Neither public nor readable with the user's sign-in. */
export class NoRepoAccess extends Error {}

/** GitHub answers no more anonymous questions (60 per hour) and there is no sign-in either. */
class GithubBusy extends Error {}

/**
 * A text from the GitHub API: first anonymously, then through the user's signed-in gh. null = not there or no access.
 * `open`: the repo is known to be public, so "not found" is final and gh only helps against the hourly limit.
 */
export async function githubText(path: string, accept: string, open = false): Promise<string | null> {
  let missing = false
  try {
    const r = await fetch(`${apiBase}/${path}`, { signal: AbortSignal.timeout(15_000), headers: { Accept: accept, 'User-Agent': 'mcp-connector-setup' } })
    if (r.ok) return await limitedText(r, MAX_FILE)
    await r.body?.cancel().catch(() => undefined)
    missing = r.status === 404
  } catch {
    /* offline or blocked: maybe gh gets through */
  }
  if (missing && open) return null
  const gh = ghBinary()
  if (gh) {
    const r = await runCmd(gh, ['api', '--hostname', 'github.com', '-H', `Accept: ${accept}`, path], { cwd: homedir(), timeoutMs: 20_000, env: { GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } })
    if (r.ok) return r.out.length <= MAX_FILE ? r.out : null
    missing ||= /HTTP 404/.test(r.err)
  }
  if (!missing && open) throw new GithubBusy()
  return null
}

/** Commit a branch or tag currently points to. With `ask` also through the user's Git sign-in (never with a dialog). */
export async function githubCommit(repo: string, ref: string, ask: boolean): Promise<string | null> {
  const sha = (await githubText(`repos/${repo}/commits/${encodeURIComponent(ref)}`, 'application/vnd.github.sha'))?.trim() ?? ''
  if (/^[0-9a-f]{40}$/.test(sha)) return sha
  if (!ask || process.env.LEITSTAND_TEST === '1') return null
  const env = { GCM_INTERACTIVE: 'never', GIT_ALLOW_PROTOCOL: 'https:ssh', ...batchSsh() }
  for (const url of [`https://github.com/${repo}.git`, `git@github.com:${repo}.git`]) {
    const r = await runCmd('git', ['ls-remote', '--', url, ref], { cwd: homedir(), timeoutMs: 20_000, env })
    const hit = /^([0-9a-f]{40})\t/.exec(r.ok ? r.out : '')
    if (hit) return hit[1]
  }
  return null
}

interface RepoFiles {
  readme: string
  /** Another file from the same folder, only fetched when needed */
  file: (name: string) => Promise<string | null>
  /** Public without any sign-in? Decides whether a start uses https or the user's SSH key. */
  open: boolean
  done: () => void
}

const RAW = 'application/vnd.github.raw+json'

async function repoFiles(l: Extract<PasteLink, { kind: 'github' }>): Promise<RepoFiles> {
  const repo = `repos/${l.owner}/${l.repo}`
  const info = await githubText(repo, 'application/vnd.github+json')
  let open = false
  if (info !== null) {
    try {
      open = (JSON.parse(info) as { private?: boolean }).private === false
    } catch {
      /* unknown: treat as private */
    }
    const q = l.ref ? `?ref=${encodeURIComponent(l.ref)}` : ''
    const dir = l.dir.split('/').filter(Boolean).map(encodeURIComponent).join('/')
    try {
      const readme = (await githubText(`${repo}/readme${dir ? `/${dir}` : ''}${q}`, RAW, open)) ?? ''
      return { readme, open, done: () => undefined, file: (n) => githubText(`${repo}/contents/${dir ? `${dir}/` : ''}${n}${q}`, RAW, open).catch(() => null) }
    } catch (err) {
      if (!(err instanceof GithubBusy)) throw err
    }
  }
  // Neither public nor via gh: the user's Git sign-in (credential helper or SSH key), as for sources
  let dest: string | null = null
  for (const url of [`https://github.com/${l.owner}/${l.repo}.git`, `git@github.com:${l.owner}/${l.repo}.git`]) {
    dest = await cloneRepo(url, l.ref).catch(() => null)
    if (dest) break
  }
  if (!dest) throw new NoRepoAccess()
  const top = dest
  const done = () => rmSync(dirname(top), { recursive: true, force: true })
  try {
    const root = l.dir ? join(top, l.dir) : top
    // No links on the way to the folder: a repo must not point to files outside of it
    for (let d = root; d.length > top.length; d = dirname(d)) if (!lstatSync(d).isDirectory()) throw new Error()
    const read = (n: string): string | null => {
      try {
        const st = lstatSync(join(root, n))
        return st.isFile() && st.size <= MAX_FILE ? readFileSync(join(root, n), 'utf8') : null
      } catch {
        return null
      }
    }
    const name = readdirSync(root).find((n) => /^readme(\.(md|markdown|rst|txt))?$/i.test(n))
    return { readme: (name && read(name)) || '', open, done, file: async (n) => read(n) }
  } catch {
    done()
    throw new Error(t('Folder “{path}” does not exist in {repo}.', { path: l.dir, repo: `${l.owner}/${l.repo}` }))
  }
}

let cloneRepo = (url: string, ref: string): Promise<string> => fetchSource({ source: 'url', url, ...(ref ? { ref } : {}) }, true)
/** Tests only: Git access without a network. */
export function setPasteClone(fn: typeof cloneRepo): void {
  cloneRepo = fn
}

const json = (s: string | null): Record<string, unknown> | null => {
  try {
    const v = s ? parseJson(s) : null
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}
const raw = (name: string, command: string, args: string[]): RawEntry => ({ name, command, args, env: [], headers: [], url: null, type: '', inputs: new Map() })

/** Does this published package name the repo as its source? Otherwise somebody else may own the name. */
async function published(kind: 'npm' | 'pypi', name: string, repo: string): Promise<boolean> {
  try {
    const j = await fetchJson(kind === 'npm' ? `${pasteRegistries().npm}/${name.replace('/', '%2F')}/latest` : `${pasteRegistries().pypi}/pypi/${encodeURIComponent(name)}/json`)
    const about = kind === 'npm' ? j?.repository : [(j?.info as Record<string, unknown> | undefined)?.project_urls, (j?.info as Record<string, unknown> | undefined)?.home_page]
    return JSON.stringify(about ?? '').toLowerCase().includes(`github.com/${repo.toLowerCase()}`)
  } catch {
    return false
  }
}

/** Without a configuration in the README: from server.json (MCP registry format) or the package file. */
async function fromPackage(f: RepoFiles, l: Extract<PasteLink, { kind: 'github' }>): Promise<RawEntry[]> {
  const repo = `${l.owner}/${l.repo}`
  const server = json(await f.file('server.json'))
  if (server) {
    const found = catalogRaw(server)
    if (found.length) return found
  }
  const at = l.ref ? l.ref : ''
  const pkg = json(await f.file('package.json'))
  const name = typeof pkg?.name === 'string' ? pkg.name : ''
  if (pkg?.bin && /mcp/i.test(`${name} ${JSON.stringify(pkg.dependencies ?? {})}`)) {
    if (name && pkg.private !== true && (await published('npm', name, repo))) return [raw(name, 'npx', ['-y', name])]
    // npm can only fetch the root of a repo
    if (!l.dir) return [raw(name || l.repo, 'npx', ['-y', `git+${f.open ? 'https://' : 'ssh://git@'}github.com/${repo}.git${at ? `#${at}` : ''}`])]
  }
  try {
    const pyproject = await f.file('pyproject.toml')
    const project = pyproject ? (parseTomlLite(pyproject).project as Record<string, unknown> | undefined) : undefined
    const script = Object.keys((project?.scripts as object | undefined) ?? {})[0]
    const py = typeof project?.name === 'string' ? project.name : ''
    if (script && /mcp/i.test(`${py} ${JSON.stringify(project?.dependencies ?? [])}`)) {
      if (await published('pypi', py, repo)) return [raw(py, 'uvx', script === py ? [py] : ['--from', py, script])]
      return [raw(py, 'uvx', ['--from', `git+${f.open ? 'https://' : 'ssh://git@'}github.com/${repo}.git${at ? `@${at}` : ''}${l.dir ? `#subdirectory=${l.dir}` : ''}`, script])]
    }
  } catch {
    /* unreadable pyproject.toml */
  }
  return []
}

export interface LinkContent {
  source: string
  doc: string
  entries: RawEntry[]
}

/** Contents behind a link. Throws an understandable error that offers pasting the JSON block. */
export async function readLink(l: PasteLink): Promise<LinkContent> {
  if (l.kind === 'server') return { source: '', doc: '', entries: [{ name: null, command: null, args: [], env: [], headers: [], url: l.url, type: '', inputs: new Map() }] }
  if (l.kind === 'github') {
    let f: RepoFiles
    try {
      f = await repoFiles(l)
    } catch (err) {
      if (!(err instanceof NoRepoAccess)) throw err
      throw new Error(t('{repo} can’t be read. If it is private, sign in once with “gh auth login” in the Terminal, or paste the JSON block from its instructions here.', { repo: `${l.owner}/${l.repo}` }))
    }
    let entries: RawEntry[]
    try {
      entries = readDocument(f.readme)
      if (!entries.length) entries = await fromPackage(f, l)
    } finally {
      f.done()
    }
    if (!entries.length) throw new Error(t('No MCP configuration found in {repo}. Paste the JSON block or the command from its instructions here.', { repo: `${l.owner}/${l.repo}` }))
    return { source: `github.com/${l.owner}/${l.repo}`, doc: f.readme, entries }
  }
  const npm = l.kind === 'npm'
  let j: Record<string, unknown> | null
  try {
    j = await fetchJson(npm ? `${pasteRegistries().npm}/${l.name.replace('/', '%2F')}` : `${pasteRegistries().pypi}/pypi/${encodeURIComponent(l.name)}/json`)
  } catch {
    throw new Error(t('{source} is not reachable. Try again later or paste the JSON block.', { source: npm ? 'npm' : 'PyPI' }))
  }
  if (!j) throw new Error(t('The package “{name}” was not found on {source}.', { name: l.name, source: npm ? 'npm' : 'PyPI' }))
  const readme = npm ? j.readme : (j.info as Record<string, unknown> | undefined)?.description
  const doc = typeof readme === 'string' ? readme : ''
  // Only configurations that start this very package; the version from the link applies
  const kind = npm ? 'npm' : 'pypi'
  const plain = (n: string) => (npm ? n : n.replace(/\[.*$/, '').toLowerCase().replace(/[._-]+/g, '-'))
  const mine = readDocument(doc).flatMap((e) => {
    const s = e.command ? packageSpec(e.command, e.args) : null
    if (s?.kind !== kind || plain(s.name) !== plain(l.name)) return []
    return [l.version ? { ...e, args: e.args.map((a, i) => (i === s.argIndex ? `${s.name}${npm ? '@' : '=='}${l.version}` : a)) } : e]
  })
  const spec = l.version ? `${l.name}${npm ? '@' : '=='}${l.version}` : l.name
  return { source: `${npm ? 'npm' : 'PyPI'}: ${l.name}`, doc, entries: mine.length ? mine : [raw(l.name, npm ? 'npx' : 'uvx', npm ? ['-y', spec] : [spec])] }
}
