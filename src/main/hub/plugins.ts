// Plugins in Claude Code's format (.claude-plugin/plugin.json with skills/, commands/, agents/, hooks/, .mcp.json) and
// marketplaces (.claude-plugin/marketplace.json). Leitstand keeps its own copies under <dataDir>/marketplaces and
// <dataDir>/plugins and passes active plugins to every Claude run via --plugin-dir. The other harnesses also get the
// skills from plugins (via the skill overview). Claude Code's configuration is only read, never written.
import { execFile, execFileSync, spawn } from 'node:child_process'
import { createReadStream, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { createGunzip } from 'node:zlib'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import {
  pluginCommandKinds,
  pluginRunsCommands,
  type ConnectorPick,
  type MarketplaceCandidate,
  type MarketplaceChanges,
  type MarketplaceCheck,
  type MarketplaceEntry,
  type MarketplaceView,
  type PluginCandidate,
  type PluginComponents,
  type PluginPickItem,
  type PluginView,
  type SourcePreview
} from '@shared/api/hub'
import { INBOX_PROJECT_ID } from '@shared/types'
import { t } from '@shared/i18n'
import { getCtx, getRepo } from '../context'
import { nowIso } from '../db/db'
import { emitUi } from '../bus'
import { childPathEnv, findBinary, launchable } from '../harness/util'
import { parseSkillMd, type SkillRef } from './skills'
import { hasSourceContent, sourceConnectors, sourceSkills } from './source-contents'

const db = () => getRepo().db
/** Names of marketplaces and plugins: they become folder names, hence strict. */
export const PLUGIN_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const MAX_PLUGIN_BYTES = 200 * 1024 * 1024
const GIT_TIMEOUT_MS = 180_000

interface MarketRow {
  name: string
  source: string
  origin: string
  created_at: string
  updated_at: string
}
interface PluginRow {
  id: string
  name: string
  marketplace: string
  version: string | null
  description: string
  source: string
  enabled: number
  off_harnesses: string
  created_at: string
  updated_at: string
}

/** Source of a marketplace or plugin (subset of Claude Code's format). */
type Source =
  | { source: 'github'; repo: string; ref?: string; sha?: string }
  | { source: 'url'; url: string; ref?: string; sha?: string }
  | { source: 'git-subdir'; url: string; path: string; ref?: string; sha?: string }
  | { source: 'local'; path: string }

/** Further source kinds that only plugins (not marketplaces) can have. */
type ExtraSource =
  | { source: 'npm'; package: string; version?: string; registry?: string }
  | { source: 'archive'; url: string; sha256?: string }
  | { source: 'command'; command: string; path?: string }
type PluginSource = Source | ExtraSource

const marketsRoot = () => join(getCtx().dataDir, 'marketplaces')
const pluginsRoot = () => join(getCtx().dataDir, 'plugins')
export const marketDir = (name: string) => join(marketsRoot(), name)
export const pluginDir = (marketplace: string, name: string) => join(pluginsRoot(), marketplace, name)
const trashDir = () => join(getCtx().dataDir, 'plugins-entfernt')

const jsonList = (v: unknown): string[] => {
  try {
    const x = JSON.parse(typeof v === 'string' && v ? v : '[]')
    return Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []
  } catch {
    return []
  }
}
const readJson = (p: string): Record<string, unknown> | null => {
  try {
    const x = JSON.parse(readFileSync(p, 'utf8'))
    return x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null
  } catch {
    return null
  }
}
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const checkName = (n: string, what: 'marketplace' | 'plugin') => {
  if (!PLUGIN_NAME_RE.test(n) || n.includes('..'))
    throw new Error(what === 'marketplace' ? t('Marketplace “{name}” is not a valid name', { name: n }) : t('Plugin “{name}” is not a valid name', { name: n }))
}

/** p lies within root (after resolving links, where present). */
function inside(root: string, p: string): boolean {
  const real = (x: string) => {
    try {
      return realpathSync(x)
    } catch {
      return resolve(x)
    }
  }
  const r = relative(real(root), real(p))
  return r === '' || (!r.startsWith('..') && !r.startsWith(sep) && !/^[A-Za-z]:/.test(r))
}

// ---------- Git ----------
// Sources you add yourself (marketplaces) may be private: then your existing Git sign-in applies
// (credential helper or SSH key), never with a dialog. Sources that a marketplace names for its plugins stay
// public and without sign-in – a third-party catalog must not be able to use your credentials.

/** git@host:path or ssh://… (only with sign-in, so only for sources added by yourself) */
const SSH_URL_RE = /^(?:ssh:\/\/[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9.-]*(?::\d+)?\/[^\s]+|[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9.-]*:[^\s/-][^\s]*)$/

export function gitUrlOf(src: Source, auth = false): string {
  const url = src.source === 'github' ? `https://github.com/${src.repo}.git` : src.source === 'local' ? '' : src.url
  if (src.source === 'github' && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(src.repo)) throw new Error(t('Please give the GitHub source as “owner/repo”'))
  if (/^https:\/\/[^\s@]+$/.test(url)) return url
  if (auth && SSH_URL_RE.test(url) && !url.startsWith('-')) return url
  throw new Error(auth ? t('Please enter “owner/repo”, an https address (without credentials) or an SSH address (git@…)') : t('Only public https addresses (without credentials) are supported'))
}

/** SSH without prompts – but only if you have not configured an SSH command yourself (environment or core.sshCommand). */
export function batchSsh(): Record<string, string> {
  if (process.env.GIT_SSH_COMMAND || process.env.GIT_SSH) return {}
  try {
    if (execFileSync('git', ['config', '--get', 'core.sshCommand'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()) return {}
  } catch {
    /* not set */
  }
  return { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=20' }
}

function git(args: string[], cwd?: string, auth = false): Promise<void> {
  // never a dialog or a password prompt; only https and ssh as transport (no ext::, file:// or similar)
  // Without sign-in only https: otherwise an "insteadOf" in your gitconfig could rewrite a third-party https address to SSH (with
  // your key). With sign-in your own SSH setup (core.sshCommand, agent) stays untouched.
  const quiet = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ALLOW_PROTOCOL: auth ? 'https:ssh' : 'https' }
  const env = auth ? { ...process.env, ...quiet, ...batchSsh() } : { ...process.env, ...quiet, GIT_ASKPASS: 'echo' }
  return new Promise((ok, fail) => {
    execFile('git', args, { cwd, timeout: GIT_TIMEOUT_MS, env, maxBuffer: 4 * 1024 * 1024 }, (err, _out, errOut) => {
      if (!err) return ok()
      const text = String(errOut || err.message).trim()
      const denied = /Authentication failed|could not read Username|Permission denied|Repository not found|terminal prompts disabled|returned error: 40[134]/i.test(text)
      if (auth && /Host key verification failed/i.test(text))
        return fail(new Error(t('The SSH server is not known on this computer yet. Connect once in the Terminal (e.g. “ssh -T git@github.com”) and confirm it, then try again.')))
      fail(
        new Error(
          denied
            ? auth
              ? t('No access to the repo. If it is private, sign in to Git (e.g. “gh auth login” or an SSH key) and try again.')
              : t("No access to the repo. A marketplace's plugin sources must be public.")
            : `git ${args[0]}: ${text.split('\n').slice(-2).join(' ')}`
        )
      )
    })
  })
}

/** Fetches a source into a fresh temporary folder (shallow, without history) and returns it. */
export async function fetchSource(src: Source, auth = false): Promise<string> {
  const url = gitUrlOf(src, auth)
  const tmp = mkdtempSync(join(tmpdir(), 'leitstand-git-'))
  const dest = join(tmp, 'repo')
  try {
    const ref = 'ref' in src ? src.ref : undefined
    await git(['clone', '--depth', '1', '--quiet', ...(auth ? [] : ['-c', 'credential.helper=']), ...(ref ? ['--branch', ref] : []), '--', url, dest], undefined, auth)
    const sha = 'sha' in src ? src.sha?.toLowerCase() : undefined
    if (sha) {
      // pinned state: fetch exactly this one, otherwise abort (never silently take the current one)
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(t('The given revision (sha) is invalid'))
      await git(['checkout', '--quiet', sha], dest, auth).catch(async () => {
        await git(['fetch', '--depth', '1', '--quiet', 'origin', sha], dest, auth)
        await git(['checkout', '--quiet', sha], dest, auth)
      })
    }
    return dest
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true })
    throw e
  }
}

// ---------- Further plugin sources: npm, archive, command ----------

export const NPM_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const NPM_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/
const ARCHIVE_MAX_BYTES = 100 * 1024 * 1024
const COMMAND_TIMEOUT_MS = 5 * 60_000

function run(file: string, args: string[], cwd: string, timeout: number, extraEnv: Record<string, string> = {}): Promise<string> {
  return new Promise((ok, fail) => {
    const l = launchable(file, args)
    execFile(l.cmd, l.args, { cwd, timeout, env: { ...process.env, PATH: childPathEnv(), ...extraEnv }, maxBuffer: 8 * 1024 * 1024, windowsVerbatimArguments: l.windowsVerbatimArguments, windowsHide: true }, (err, out, errOut) => {
      if (err) return fail(new Error(`${basename(file)}: ${String(errOut || err.message).trim().split('\n').slice(-2).join(' ')}`))
      ok(String(out))
    })
  })
}

/**
 * Extracts .tgz/.tar.gz/.zip with bsdtar (rejects paths with ".." and absolute paths). Beforehand the extracted
 * size is determined (tar.gz: gzip stream counted, zip: central directory) – above 200 MB nothing is extracted.
 */
/** bsdtar per system: macOS /usr/bin/tar, Windows tar.exe from System32, Linux bsdtar (libarchive-tools), otherwise GNU tar (without zip). */
function tarBinary(): string {
  if (process.platform === 'darwin') return '/usr/bin/tar'
  if (process.platform === 'win32') return join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
  return findBinary('bsdtar') ?? 'tar'
}

async function extract(file: string, into: string): Promise<void> {
  mkdirSync(into, { recursive: true })
  const head = readFileSync(file).subarray(0, 2)
  if (head[0] === 0x1f && head[1] === 0x8b) {
    // tar.gz: the extracted tar stream is an upper bound for everything that gets created – count it without writing
    await gunzipWithin(file, MAX_PLUGIN_BYTES)
  } else {
    // Zip: sizes from the central directory; every line must match strictly, otherwise nothing is extracted
    const listing = await run(tarBinary(), ['-tvf', file], into, 120_000)
    let total = 0
    for (const line of listing.split('\n').filter((l) => l.trim())) {
      const m = LISTING_RE.exec(line)
      if (!m) throw new Error(t('Archive table of contents not readable: not unpacked'))
      total += Number(m[1])
    }
    if (total > MAX_PLUGIN_BYTES) throw new Error(t('Unpacked, the package would be larger than 200 MB'))
  }
  await run(tarBinary(), ['-xf', file, '-C', into], into, 120_000)
}

const LISTING_RE = /^[-dlhbcps][rwxsStT-]{9}[@+]?\s+\d+\s+\S+\s+\S+\s+(\d+)\s+[A-Z][a-z]{2}\s+\d{1,2}\s+(?:\d{1,2}:\d{2}|\d{4})\s/

/** Counts the extracted bytes of a gzip stream and aborts above the limit. */
function gunzipWithin(file: string, limit: number): Promise<void> {
  return new Promise((ok, fail) => {
    let n = 0
    const input = createReadStream(file)
    const gz = createGunzip()
    const stop = (e: Error) => {
      input.destroy()
      gz.destroy()
      fail(e)
    }
    gz.on('data', (c: Buffer) => {
      n += c.length
      if (n > limit) stop(new Error(t('Unpacked, the package would be larger than 200 MB')))
    })
    gz.on('end', () => ok())
    gz.on('error', stop)
    input.on('error', stop)
    input.pipe(gz)
  })
}

/** https fetch where every redirect must stay https (at most 5). */
async function fetchHttps(url: string): Promise<Response> {
  let next = url
  for (let hop = 0; hop < 6; hop++) {
    if (!/^https:\/\/[^\s@]+$/.test(next)) throw new Error(t('Redirect to an insecure address'))
    const res = await fetch(next, { signal: AbortSignal.timeout(GIT_TIMEOUT_MS), redirect: 'manual' })
    const loc = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
    if (!loc) return res
    await res.body?.cancel().catch(() => undefined)
    next = new URL(loc, next).toString()
  }
  throw new Error(t('Too many redirects'))
}

/** Command in its own process group: on timeout everything it started ends too. */
function runGroup(command: string, cwd: string, timeout: number): Promise<void> {
  return new Promise((ok, fail) => {
    // Windows: via cmd.exe (shell: true) and without its own process group; there the timeout ends the tree via taskkill
    const win = process.platform === 'win32'
    const child = win
      ? spawn(command, { cwd, shell: true, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, PATH: childPathEnv() } })
      : spawn('/bin/sh', ['-c', command], { cwd, detached: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, PATH: childPathEnv() } })
    let errOut = ''
    child.stderr?.on('data', (d: Buffer) => {
      if (errOut.length < 8000) errOut += d.toString()
    })
    const timer = setTimeout(() => {
      try {
        if (child.pid && win) execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], () => undefined)
        else if (child.pid) process.kill(-child.pid, 'SIGKILL')
      } catch {
        /* already ended */
      }
      fail(new Error(t('The command took longer than 5 minutes and was stopped')))
    }, timeout)
    child.on('error', (e) => {
      clearTimeout(timer)
      fail(e)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) ok()
      else fail(new Error(t('Command exited with code {code}: {output}', { code, output: errOut.trim().split('\n').slice(-2).join(' ') })))
    })
  })
}

/** A single folder without its own manifest next to it: that is the plugin (common archive form). */
function unwrapSingle(dir: string): string {
  const entries = readdirSync(dir).filter((n) => n !== '__MACOSX' && n !== '.DS_Store')
  if (entries.length === 1 && statSync(join(dir, entries[0])).isDirectory()) return join(dir, entries[0])
  return dir
}

/** Fetches a non-Git source into a fresh temporary folder. Returns the root and the folder to clean up. */
async function fetchExtra(src: ExtraSource, confirmedCommand?: string): Promise<{ root: string; tmp: string }> {
  const tmp = mkdtempSync(join(tmpdir(), 'leitstand-quelle-'))
  try {
    if (src.source === 'npm') {
      if (!NPM_NAME_RE.test(src.package)) throw new Error(t('Invalid npm package name'))
      if (src.version && !NPM_VERSION_RE.test(src.version)) throw new Error(t('Invalid npm version'))
      if (src.registry && !/^https:\/\/[^\s@]+$/.test(src.registry)) throw new Error(t('The npm registry must be an https address without credentials'))
      const npm = findBinary('npm')
      if (!npm) throw new Error(t('npm is not installed on this computer'))
      // only fetch the package archive, run no scripts, install no dependencies
      const out = await run(
        npm,
        ['pack', src.version ? `${src.package}@${src.version}` : src.package, '--ignore-scripts', '--silent', '--pack-destination', tmp, ...(src.registry ? ['--registry', src.registry] : [])],
        tmp,
        GIT_TIMEOUT_MS,
        { npm_config_userconfig: process.platform === 'win32' ? 'NUL' : '/dev/null', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false' }
      )
      const tgz = out.trim().split('\n').pop()?.trim()
      if (!tgz || !/\.tgz$/.test(tgz) || tgz.includes('/')) throw new Error(t('npm did not deliver a package'))
      if (statSync(join(tmp, tgz)).size > ARCHIVE_MAX_BYTES) throw new Error(t('Package is larger than 100 MB'))
      await extract(join(tmp, tgz), join(tmp, 'x'))
      return { root: join(tmp, 'x', 'package'), tmp }
    }
    if (src.source === 'archive') {
      if (!/^https:\/\/[^\s@]+$/.test(src.url)) throw new Error(t('Archives only via https addresses without credentials'))
      const want = src.sha256?.toLowerCase()
      if (want && !/^[0-9a-f]{64}$/.test(want)) throw new Error(t('The given checksum (sha256) is invalid'))
      const res = await fetchHttps(src.url)
      if (!res.ok) throw new Error(t('Archive not retrievable (HTTP {status})', { status: res.status }))
      if (Number(res.headers.get('content-length') ?? 0) > ARCHIVE_MAX_BYTES) throw new Error(t('Archive is larger than 100 MB'))
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > ARCHIVE_MAX_BYTES) throw new Error(t('Archive is larger than 100 MB'))
      if (want && createHash('sha256').update(buf).digest('hex') !== want) throw new Error(t('Archive checksum does not match: not installed'))
      const zip = buf[0] === 0x50 && buf[1] === 0x4b
      const gz = buf[0] === 0x1f && buf[1] === 0x8b
      if (!zip && !gz) throw new Error(t('Only .zip and .tar.gz archives are supported'))
      const file = join(tmp, zip ? 'a.zip' : 'a.tgz')
      writeFileSync(file, buf)
      await extract(file, join(tmp, 'x'))
      return { root: unwrapSingle(join(tmp, 'x')), tmp }
    }
    // Command from the catalog: only if you confirmed exactly this command beforehand
    if (confirmedCommand !== src.command) throw new Error(t('This entry runs a command. Please confirm first'))
    const work = join(tmp, 'x')
    mkdirSync(work)
    await runGroup(src.command, work, COMMAND_TIMEOUT_MS)
    const root = src.path ? resolve(work, src.path) : work
    if (!inside(work, root)) throw new Error(t('Output folder is outside the working folder'))
    return { root, tmp }
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true })
    throw e
  }
}

/** Copies without .git and without links: third-party repos must not point to other folders via links. */
export function copyTree(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true })
  cpSync(from, to, {
    recursive: true,
    filter: (src) => {
      if (src.slice(from.length).split(/[/\\]/).includes('.git')) return false
      try {
        return !lstatSync(src).isSymbolicLink()
      } catch {
        return false
      }
    }
  })
}

function treeSize(dir: string, depth = 0): number {
  if (depth > 16) return Infinity
  let n = 0
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return 0
  }
  for (const name of names) {
    if (name === '.git') continue
    let st
    try {
      st = lstatSync(join(dir, name))
    } catch {
      continue
    }
    n += st.isDirectory() ? treeSize(join(dir, name), depth + 1) : st.isFile() ? st.size : 0
    if (n > MAX_PLUGIN_BYTES) return n
  }
  return n
}

// ---------- Marketplaces ----------

// Names Claude Code reserves for official marketplaces – only allowed from the repo owner "anthropics".
const RESERVED_MARKET_NAMES = new Set([
  'claude-code-marketplace',
  'claude-code-plugins',
  'claude-plugins-official',
  'anthropic-marketplace',
  'anthropic-plugins',
  'agent-skills',
  'knowledge-work-plugins',
  'life-sciences'
])
const OFFICIAL_OWNER = 'anthropics'

/** A name that looks official: reserved, contains "anthropic" or "claude" together with "official". */
export function looksOfficial(name: string): boolean {
  const n = name.toLowerCase()
  return RESERVED_MARKET_NAMES.has(n) || /anthropic/.test(n) || (/claude/.test(n) && /official/.test(n))
}
const fromOfficialOwner = (src: Source) =>
  src.source === 'github'
    ? src.repo.split('/')[0].toLowerCase() === OFFICIAL_OWNER
    : src.source === 'url' && /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)anthropics\//i.test(src.url)

/** Checks the name of a new marketplace: valid, not faking being official, not a duplicate (not even in different casing). */
export function checkMarketName(name: string, src: Source, replacing: string | null = null): void {
  checkName(name, 'marketplace')
  if (looksOfficial(name) && !fromOfficialOwner(src)) throw new Error(t('“{name}” is reserved for official marketplaces. This repo may not use the name', { name }))
  const clash = (db().prepare('SELECT name FROM hub_marketplaces').all() as { name: string }[]).find((r) => r.name.toLowerCase() === name.toLowerCase() && r.name !== replacing)
  if (clash) throw new Error(t('Marketplace “{name}” is already added', { name: clash.name }))
}

function readMarketplace(dir: string): { name: string; description: string; plugins: Record<string, unknown>[] } | null {
  const m = readJson(join(dir, '.claude-plugin', 'marketplace.json'))
  if (!m) return null
  const name = str(m.name)
  if (!name) return null
  const meta = (m.metadata && typeof m.metadata === 'object' ? m.metadata : {}) as Record<string, unknown>
  const plugins = Array.isArray(m.plugins) ? (m.plugins.filter((p) => p && typeof p === 'object') as Record<string, unknown>[]) : []
  return { name, description: str(m.description) ?? str(meta.description) ?? '', plugins }
}

const sourceText = (src: Source) => (src.source === 'github' ? src.repo : src.source === 'local' ? t('local') : src.url)

/** Origin is stored as a fixed German marker ('aus Claude Code', 'hinzugefügt', 'Marktplatz'); shown in the app language */
const ORIGIN_LABELS: Record<string, string> = { 'aus Claude Code': 'from Claude Code', hinzugefügt: 'added', Marktplatz: 'Marketplace' }
const originLabel = (origin: string): string => (ORIGIN_LABELS[origin] ? t(ORIGIN_LABELS[origin]) : origin)

/** Everything a source offers, as a comparable list (for "Check"): plugins, skills, connectors. */
function sourceItems(dir: string, m = readMarketplace(dir)): Record<string, unknown>[] {
  return [
    ...(m?.plugins ?? []),
    ...sourceSkills(dir).map((x) => ({ name: `Skill ${x.name}`, description: x.description })),
    ...sourceConnectors(dir).map((x) => ({ name: `Connector ${x.name}`, description: x.description, source: { url: x.url, command: x.command, args: x.args } }))
  ]
}

/** Name of a source without marketplace.json: repo name from the address. */
function sourceNameOf(src: Source): string | null {
  const base = (src.source === 'github' ? src.repo : src.source === 'url' ? src.url : '').replace(/\.git$/, '').split(/[/:]/).pop() ?? ''
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(base) ? base : null
}

function marketView(r: MarketRow): MarketplaceView {
  const m = readMarketplace(marketDir(r.name))
  const src = JSON.parse(r.source) as Source
  return {
    name: r.name,
    description: m?.description ?? '',
    source: sourceText(src),
    canUpdate: src.source !== 'local' || (r.origin === 'aus Claude Code' && claudeGitSourceFor(r.name) !== null),
    origin: originLabel(r.origin),
    plugins: m?.plugins.length ?? 0,
    skills: sourceSkills(marketDir(r.name)).length,
    connectors: sourceConnectors(marketDir(r.name)).length,
    missing: !m && !hasSourceContent(marketDir(r.name)),
    updatedAt: r.updated_at,
    autoCheck: autoCheckable(src),
    check: checks.get(r.name) ?? null
  }
}

export function listMarketplaces(): MarketplaceView[] {
  return (db().prepare('SELECT * FROM hub_marketplaces ORDER BY name').all() as MarketRow[]).map(marketView)
}

/** "owner/repo", https address or SSH address (git@host:path) of a Git repo, public or private. */
export function parseMarketplaceInput(input: string): Source {
  const s = input.trim().replace(/\/+$/, '')
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s)) return { source: 'github', repo: s.replace(/\.git$/, '') }
  const gh = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(\.git)?$/.exec(s)
  if (gh) return { source: 'github', repo: gh[1] }
  if (/^https:\/\/[^\s@]+$/.test(s) || SSH_URL_RE.test(s)) return { source: 'url', url: s }
  if (/^https:\/\/[^\s]*@/.test(s)) throw new Error(t('Please enter the address without credentials. Sign-in uses your Git sign-in'))
  throw new Error(t('Please enter “owner/repo” (GitHub), an https address or an SSH address (git@…) of a Git repo'))
}

/** Name of the source in the directory: from marketplace.json, otherwise from the address – if it offers anything at all. */
function nameIn(dir: string, src: Source): string {
  const m = readMarketplace(dir)
  if (m) return m.name
  if (!hasSourceContent(dir)) throw new Error(t('No plugins (.claude-plugin/marketplace.json), skills (skills/<name>/SKILL.md) or connectors (.mcp.json) found'))
  const n = sourceNameOf(src)
  if (!n) throw new Error(t('No name can be derived from the address. Please create a .claude-plugin/marketplace.json with “name”'))
  return n
}

function storeMarketplace(fromDir: string, src: Source, origin: string, replace = false, keepName?: string): MarketplaceView {
  const m = { name: keepName ?? nameIn(fromDir, src) }
  if (keepName && !readMarketplace(fromDir) && !hasSourceContent(fromDir)) throw new Error(t('The source no longer offers anything'))
  const exists = db().prepare('SELECT 1 FROM hub_marketplaces WHERE name = ?').get(m.name)
  checkMarketName(m.name, src, replace && exists ? m.name : null)
  const target = marketDir(m.name)
  if (treeSize(fromDir) > MAX_PLUGIN_BYTES) throw new Error(t('Marketplace “{name}” is larger than 200 MB', { name: m.name }))
  const staged = `${target}.neu-${Date.now()}`
  try {
    copyTree(fromDir, staged)
    rmSync(target, { recursive: true, force: true })
    renameSync(staged, target)
  } catch (e) {
    rmSync(staged, { recursive: true, force: true })
    throw e
  }
  const now = nowIso()
  if (exists) db().prepare('UPDATE hub_marketplaces SET source = ?, updated_at = ? WHERE name = ?').run(JSON.stringify(src), now, m.name)
  else db().prepare('INSERT INTO hub_marketplaces (name, source, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(m.name, JSON.stringify(src), origin, now, now)
  return marketView(db().prepare('SELECT * FROM hub_marketplaces WHERE name = ?').get(m.name) as MarketRow)
}

export async function addMarketplace(input: string): Promise<MarketplaceView> {
  const src = parseMarketplaceInput(input)
  const repo = await fetchSource(src, true)
  try {
    return storeMarketplace(repo, src, 'hinzugefügt')
  } finally {
    rmSync(dirname(repo), { recursive: true, force: true })
  }
}

// ---------- Sources: preview first, then add ----------

const previews = new Map<string, { dir: string; src: Source; at: number }>()

function dropPreview(token: string): void {
  const p = previews.get(token)
  if (p) rmSync(dirname(p.dir), { recursive: true, force: true })
  previews.delete(token)
}
process.on('exit', () => {
  for (const t of [...previews.keys()]) dropPreview(t)
})

/** Fetches the source into a temp folder and shows what is in it. It is only added with addPreviewedSource. */
export async function previewSource(input: string): Promise<SourcePreview> {
  const src = parseMarketplaceInput(input)
  const repo = await fetchSource(src, true)
  try {
    const name = nameIn(repo, src)
    checkMarketName(name, src, null)
    const m = readMarketplace(repo)
    const token = randomUUID()
    previews.set(token, { dir: repo, src, at: Date.now() })
    setTimeout(() => dropPreview(token), FETCHED_TTL_MS).unref?.()
    return {
      token,
      name,
      description: m?.description ?? '',
      source: sourceText(src),
      plugins: (m?.plugins ?? []).flatMap((p) => (str(p.name) ? [{ name: str(p.name)!, description: (str(p.description) ?? '').slice(0, 300) }] : [])),
      skills: sourceSkills(repo),
      connectors: sourceConnectors(repo)
    }
  } catch (e) {
    rmSync(dirname(repo), { recursive: true, force: true })
    throw e
  }
}

/** Discard the preview (dialog closed or address changed). */
export function discardPreview(token: string): void {
  dropPreview(token)
}

/** Adds exactly the state that was shown in the preview. */
export function addPreviewedSource(token: string): MarketplaceView {
  const p = previews.get(token)
  if (!p || Date.now() - p.at > FETCHED_TTL_MS) {
    dropPreview(token)
    throw new Error(t('Preview expired. Please view it again'))
  }
  previews.delete(token)
  try {
    const v = storeMarketplace(p.dir, p.src, 'hinzugefügt')
    emitUi({ type: 'marketplaces.updated' })
    return v
  } finally {
    rmSync(dirname(p.dir), { recursive: true, force: true })
  }
}

// ---------- Updating ----------
// Check first (fetch the source, show the difference), then apply on click. The fetched state is kept briefly
// so that "Apply" applies exactly what was shown. Installed plugins never change on their own in the process.

const checks = new Map<string, MarketplaceCheck>()
const fetched = new Map<string, { dir: string; at: number; source: string }>()
const FETCHED_TTL_MS = 15 * 60_000

const autoCheckable = (src: Source) => src.source === 'github' || (src.source === 'url' && src.url.startsWith('https://'))

function dropFetched(name: string): void {
  const f = fetched.get(name)
  if (f) rmSync(dirname(f.dir), { recursive: true, force: true })
  fetched.delete(name)
}
/** Remember the fetched state; after 15 min a timer clears it away (and all of them when the app quits). */
function keepFetched(name: string, dir: string, source: string): void {
  dropFetched(name)
  const entry = { dir, at: Date.now(), source }
  fetched.set(name, entry)
  setTimeout(() => {
    if (fetched.get(name) === entry) dropFetched(name)
  }, FETCHED_TTL_MS).unref?.()
}
process.on('exit', () => {
  for (const n of [...fetched.keys()]) dropFetched(n)
})

/** Difference between two catalogs by entry name; "changed" means a different version, source or description. */
export function diffCatalog(before: Record<string, unknown>[], after: Record<string, unknown>[]): MarketplaceChanges {
  const byName = (l: Record<string, unknown>[]) => new Map(l.flatMap((e) => (str(e.name) ? [[str(e.name)!, e] as const] : [])))
  const a = byName(before)
  const b = byName(after)
  const sig = (e: Record<string, unknown>) => JSON.stringify([e.version ?? null, e.source ?? null, e.description ?? null, e.strict ?? null])
  return {
    added: [...b.keys()].filter((n) => !a.has(n)),
    removed: [...a.keys()].filter((n) => !b.has(n)),
    changed: [...b.entries()].filter(([n, e]) => a.has(n) && sig(a.get(n)!) !== sig(e)).map(([n, e]) => ({ name: n, from: str(a.get(n)!.version) ?? null, to: str(e.version) ?? null }))
  }
}

/** Git source of a marketplace according to Claude Code's list (read only). */
function claudeGitSourceFor(name: string, home = homedir()): Source | null {
  const e = (readJson(join(claudePluginsDir(home), 'known_marketplaces.json')) ?? {})[name]
  return e && typeof e === 'object' ? claudeGitSource((e as Record<string, unknown>).source) : null
}

/**
 * Source for updating. Marketplaces previously taken over locally from Claude Code (e.g. with an SSH address) get
 * their Git source filled in from Claude Code's list, provided they have one there.
 */
function updateSource(r: MarketRow, home = homedir()): Source {
  const src = JSON.parse(r.source) as Source
  if (src.source !== 'local') return src
  if (r.origin === 'aus Claude Code') {
    const git = claudeGitSourceFor(r.name, home)
    // the source is only stored once the update succeeds (storeMarketplace)
    if (git) return git
  }
  throw new Error(t('This marketplace was imported locally. Import it again to update'))
}

const rowOf = (name: string) => {
  const r = db().prepare('SELECT * FROM hub_marketplaces WHERE name = ?').get(name) as MarketRow | undefined
  if (!r) throw new Error(t('Marketplace not found'))
  return r
}

/** Fetch the source and remember the difference to the registered catalog (added by yourself or taken over: with your Git sign-in). */
export async function checkMarketplace(name: string, home = homedir()): Promise<MarketplaceCheck> {
  const r = rowOf(name)
  let result: MarketplaceCheck
  try {
    const src = updateSource(r, home)
    const repo = await fetchSource(src, true)
    let nextName: string
    try {
      nextName = nameIn(repo, src)
    } catch (e) {
      rmSync(dirname(repo), { recursive: true, force: true })
      throw e
    }
    if (nextName !== name && readMarketplace(repo)) {
      rmSync(dirname(repo), { recursive: true, force: true })
      throw new Error(t('The repo is now called “{name}”. Please add it again', { name: nextName }))
    }
    // removed while fetching? Then remember nothing
    if (!db().prepare('SELECT 1 FROM hub_marketplaces WHERE name = ?').get(name)) {
      rmSync(dirname(repo), { recursive: true, force: true })
      throw new Error(t('Marketplace not found'))
    }
    keepFetched(name, repo, JSON.stringify(src))
    result = { at: nowIso(), changes: diffCatalog(sourceItems(marketDir(name)), sourceItems(repo)), error: null }
  } catch (e) {
    // an older fetched state must no longer be applied after a failed check
    dropFetched(name)
    if (!db().prepare('SELECT 1 FROM hub_marketplaces WHERE name = ?').get(name)) throw e
    result = { at: nowIso(), changes: null, error: e instanceof Error ? e.message : String(e) }
  }
  checks.set(name, result)
  emitUi({ type: 'marketplaces.updated' })
  return result
}

/** Applies the most recently checked state (or fetches anew if there is none or it is older than 15 min). */
export async function updateMarketplace(name: string, home = homedir()): Promise<MarketplaceView> {
  const r = rowOf(name)
  const src = updateSource(r, home)
  // take the fetched state out of the list immediately (a concurrent check then creates its own)
  const f = fetched.get(name)
  fetched.delete(name)
  const fresh = f && Date.now() - f.at < FETCHED_TTL_MS && f.source === JSON.stringify(src)
  if (f && !fresh) rmSync(dirname(f.dir), { recursive: true, force: true })
  const repo = fresh ? f.dir : await fetchSource(src, true)
  try {
    const m = readMarketplace(repo)
    if (m && m.name !== name) throw new Error(t('The repo is now called “{name}”. Please add it again', { name: m.name }))
    const v = storeMarketplace(repo, src, r.origin, true, m ? undefined : name)
    checks.set(name, { at: nowIso(), changes: { added: [], removed: [], changed: [] }, error: null })
    emitUi({ type: 'marketplaces.updated' })
    return { ...v, check: checks.get(name)! }
  } finally {
    rmSync(dirname(repo), { recursive: true, force: true })
  }
}

/** Background check of all https marketplaces (SSH only on click). Changes nothing, only remembers the difference. */
export async function checkMarketplacesInBackground(): Promise<void> {
  const rows = db().prepare('SELECT * FROM hub_marketplaces ORDER BY name').all() as MarketRow[]
  for (const r of rows) {
    if (!autoCheckable(JSON.parse(r.source) as Source)) continue
    await checkMarketplace(r.name).catch(() => undefined)
  }
}

/** What disappears when a marketplace is removed. */
export function marketplaceRemovalInfo(name: string): { entries: number; installed: string[] } {
  rowOf(name)
  checkName(name, 'marketplace')
  const installed = (db().prepare('SELECT name FROM hub_plugins WHERE marketplace = ? ORDER BY name').all(name) as { name: string }[]).map((x) => x.name)
  return { entries: readMarketplace(marketDir(name))?.plugins.length ?? 0, installed }
}

/** Removes only the marketplace; plugins installed from it stay. */
export function removeMarketplace(name: string): void {
  if (!db().prepare('SELECT 1 FROM hub_marketplaces WHERE name = ?').get(name)) throw new Error(t('Marketplace not found'))
  checkName(name, 'marketplace')
  if (existsSync(marketDir(name))) {
    mkdirSync(trashDir(), { recursive: true })
    renameSync(marketDir(name), join(trashDir(), `marktplatz-${name}-${Date.now()}`))
  }
  db().prepare('DELETE FROM hub_marketplaces WHERE name = ?').run(name)
  dropFetched(name)
  checks.delete(name)
}

const claudePluginsDir = (home: string) => join(home, '.claude', 'plugins')

/** Git source from Claude Code's entry: github, or git/url with an https or SSH address (not a single marketplace.json). */
function claudeGitSource(v: unknown): Source | null {
  const s = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  if (s.source === 'github' && str(s.repo)) return { source: 'github', repo: str(s.repo)!, ref: str(s.ref) }
  const url = str(s.url)
  if ((s.source === 'git' || s.source === 'url') && url && !/\.json$/i.test(url) && (/^https:\/\/[^\s@]+$/.test(url) || SSH_URL_RE.test(url))) return { source: 'url', url, ref: str(s.ref) }
  return null
}

/** Marketplaces Claude Code knows (read only). */
export function scanClaudeMarketplaces(home = homedir()): MarketplaceCandidate[] {
  const known = readJson(join(claudePluginsDir(home), 'known_marketplaces.json')) ?? {}
  const have = new Set((db().prepare('SELECT name FROM hub_marketplaces').all() as { name: string }[]).map((r) => r.name))
  return Object.entries(known).flatMap(([name, v]) => {
    const e = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
    const s = (e.source && typeof e.source === 'object' ? e.source : {}) as Record<string, unknown>
    const loc = str(e.installLocation)
    const m = loc ? readMarketplace(loc) : null
    const source = s.source === 'github' && str(s.repo) ? str(s.repo)! : (str(s.url) ?? str(s.path) ?? '')
    return [
      {
        name,
        source,
        plugins: m?.plugins.length ?? 0,
        exists: have.has(name),
        problem: !PLUGIN_NAME_RE.test(name) ? t('Name cannot be imported') : !m ? t('Local copy missing') : null
      }
    ]
  })
}

/** Takes over marketplaces from Claude Code's local copy (no network). The source stays for "Update". */
export function importClaudeMarketplaces(names: string[], home = homedir()): { imported: MarketplaceView[]; failed: { name: string; reason: string }[] } {
  const known = readJson(join(claudePluginsDir(home), 'known_marketplaces.json')) ?? {}
  const ok = new Set(scanClaudeMarketplaces(home).filter((c) => !c.problem && !c.exists).map((c) => c.name))
  const out: MarketplaceView[] = []
  const failed: { name: string; reason: string }[] = []
  for (const name of names) {
    if (!ok.has(name)) continue
    const e = known[name] as Record<string, unknown>
    const src: Source = claudeGitSource(e.source) ?? { source: 'local', path: str(e.installLocation)! }
    try {
      const v = storeMarketplace(str(e.installLocation)!, src, 'aus Claude Code')
      out.push(v.name !== name ? { ...v, warning: t('Added in Claude Code as “{name}”, the repo calls itself “{repo}”: imported as “{repo}”', { name, repo: v.name }) } : v)
    } catch (err) {
      failed.push({ name, reason: err instanceof Error ? err.message : String(err) })
    }
  }
  return { imported: out, failed }
}

// ---------- Catalog and installation ----------

/** git-subdir: "owner/repo" as shorthand as in Claude Code becomes the GitHub address. */
export const gitSubdirUrl = (u: string) => (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(u) ? `https://github.com/${u}.git` : u)

function entrySource(e: Record<string, unknown>): { kind: string; src: PluginSource | null; rel: string | null } {
  const s = e.source
  if (typeof s === 'string') return { kind: 'Marketplace', src: null, rel: s }
  if (s && typeof s === 'object') {
    const o = s as Record<string, unknown>
    const ref = str(o.ref)
    const sha = str(o.sha)
    if (o.source === 'github' && str(o.repo)) return { kind: 'GitHub', src: { source: 'github', repo: str(o.repo)!, ref, sha }, rel: null }
    if (o.source === 'url' && str(o.url)) return { kind: 'Git', src: { source: 'url', url: str(o.url)!, ref, sha }, rel: null }
    if (o.source === 'git-subdir' && str(o.url) && str(o.path)) {
      const url = gitSubdirUrl(str(o.url)!)
      return { kind: 'Git', src: { source: 'git-subdir', url, path: str(o.path)!, ref, sha }, rel: null }
    }
    if (o.source === 'npm' && str(o.package) && NPM_NAME_RE.test(str(o.package)!))
      return { kind: 'npm', src: { source: 'npm', package: str(o.package)!, version: str(o.version), registry: str(o.registry) }, rel: null }
    if (o.source === 'archive' && str(o.url)) return { kind: 'Archive file', src: { source: 'archive', url: str(o.url)!, sha256: str(o.sha256) }, rel: null }
    if (o.source === 'command' && str(o.command)) return { kind: 'Command', src: { source: 'command', command: str(o.command)!, path: str(o.path) }, rel: null }
    return { kind: String(o.source ?? 'unknown'), src: null, rel: null }
  }
  return { kind: 'unknown', src: null, rel: null }
}

/** Pinned state of a source for display (tag/branch, commit, npm version, checksum). */
function pinOf(src: PluginSource | null): string | null {
  if (!src) return null
  if (src.source === 'npm') return src.version ? `Version ${src.version}` : null
  if (src.source === 'archive') return src.sha256 ? `SHA-256 ${src.sha256.slice(0, 12)}` : null
  if (src.source === 'command' || src.source === 'local') return null
  if (src.sha) return `Commit ${src.sha.slice(0, 7)}`
  return src.ref ? t('Revision {ref}', { ref: src.ref }) : null
}

export function marketplaceCatalog(name: string): MarketplaceEntry[] {
  checkName(name, 'marketplace')
  const m = readMarketplace(marketDir(name))
  if (!m) {
    // Source with only skills/connectors: no plugins
    if (db().prepare('SELECT 1 FROM hub_marketplaces WHERE name = ?').get(name)) return []
    throw new Error(t('Marketplace not found'))
  }
  const installedRows = db().prepare('SELECT name, version, source FROM hub_plugins WHERE marketplace = ?').all(name) as { name: string; version: string | null; source: string }[]
  const installed = new Set(installedRows.map((r) => r.name))
  const installedVersion = new Map(installedRows.map((r) => [r.name, r.version]))
  const installedSig = new Map(
    installedRows.map((r) => {
      try {
        return [r.name, (JSON.parse(r.source) as { entry?: string }).entry ?? null] as const
      } catch {
        return [r.name, null] as const
      }
    })
  )
  // new version: the entry has changed since installation; older installations without a fingerprint only by version
  const newer = (pn: string, e: Record<string, unknown>) => {
    const sig = installedSig.get(pn)
    if (sig) return sig !== entrySig(e)
    const v = str(e.version)
    return !!v && !!installedVersion.get(pn) && installedVersion.get(pn) !== v
  }
  return m.plugins.flatMap((e) => {
    const pn = str(e.name)
    if (!pn) return []
    const { kind, src, rel } = entrySource(e)
    const author = e.author && typeof e.author === 'object' ? str((e.author as Record<string, unknown>).name) : undefined
    const relRoot = rel !== null ? resolve(marketDir(name), rel) : null
    const nameWarning = relRoot && inside(marketDir(name), relRoot) ? manifestNameWarning(pn, relRoot) : null
    return [
      {
        marketplace: name,
        name: pn,
        description: str(e.description) ?? '',
        category: str(e.category) ?? null,
        version: str(e.version) ?? null,
        author: author ?? null,
        homepage: str(e.homepage) ?? null,
        sourceKind: kind,
        pin: pinOf(src),
        command: src?.source === 'command' ? src.command : null,
        supported: PLUGIN_NAME_RE.test(pn) && ((rel !== null && inside(marketDir(name), resolve(marketDir(name), rel))) || src !== null),
        installed: installed.has(pn),
        updateAvailable: installed.has(pn) && newer(pn, e) ? { from: installedVersion.get(pn) ?? null, to: str(e.version) ?? null } : null,
        nameWarning
      }
    ]
  })
}

/** Warning if the plugin's manifest carries a different name than its entry in the marketplace. */
function manifestNameWarning(entryName: string, root: string): string | null {
  const mn = str(readJson(join(root, '.claude-plugin', 'plugin.json'))?.name)
  return mn && mn !== entryName ? t('The plugin calls itself “{manifest}” in its own manifest and “{entry}” in the marketplace. It runs as “{entry}”', { manifest: mn, entry: entryName }) : null
}

const COMPONENT_KEYS = ['skills', 'commands', 'agents', 'hooks', 'mcpServers', 'outputStyles', 'lspServers'] as const

/** Build the plugin folder from a marketplace entry. strict:false entries bring their manifest in the entry. */
function stagePlugin(entry: Record<string, unknown>, root: string, target: string): void {
  const manifest = readJson(join(root, '.claude-plugin', 'plugin.json'))
  const declared = COMPONENT_KEYS.filter((k) => entry[k] !== undefined)
  if (entry.strict === false && declared.length) {
    // only copy the specified parts (the source is often the whole marketplace repo)
    mkdirSync(target, { recursive: true })
    for (const k of declared) {
      const v = entry[k]
      for (const p of (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string')) {
        const from = resolve(root, p)
        if (!inside(root, from) || !existsSync(from)) continue
        copyTree(from, join(target, relative(root, from)))
      }
    }
  } else {
    copyTree(root, target)
  }
  if (!manifest || entry.strict === false) {
    const pj: Record<string, unknown> = { ...(manifest ?? {}), name: str(entry.name), version: str(entry.version) ?? manifest?.version, description: str(entry.description) ?? manifest?.description }
    for (const k of declared) pj[k] = entry[k]
    mkdirSync(join(target, '.claude-plugin'), { recursive: true })
    writeFileSync(join(target, '.claude-plugin', 'plugin.json'), JSON.stringify(pj, null, 2))
  }
}

/** Fingerprint of a catalog entry: if it changes, there is a new version (even without a version number). */
const entrySig = (e: Record<string, unknown>) => JSON.stringify([e.version ?? null, e.source ?? null, e.strict ?? null, ...COMPONENT_KEYS.map((k) => e[k] ?? null)])

function insertPlugin(name: string, marketplace: string, dir: string, source: unknown, origin: string, entry?: Record<string, unknown>): PluginView {
  const pj = readJson(join(dir, '.claude-plugin', 'plugin.json')) ?? {}
  const c = componentsOf(dir)
  const now = nowIso()
  db()
    .prepare('INSERT INTO hub_plugins (id, name, marketplace, version, description, source, enabled, off_harnesses, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    // Hooks, MCP and LSP servers start commands without asking: only active after being explicitly switched on
    .run(
      `${name}@${marketplace}`,
      name,
      marketplace,
      (entry && str(entry.version)) ?? str(pj.version) ?? null,
      str(pj.description) ?? '',
      JSON.stringify({ origin, source, ...(entry ? { entry: entrySig(entry) } : {}) }),
      pluginRunsCommands(c) ? 0 : 1,
      '[]',
      now,
      now
    )
  return pluginView(row(`${name}@${marketplace}`))
}

function moveIn(staged: string, marketplace: string, name: string): string {
  const target = pluginDir(marketplace, name)
  if (treeSize(staged) > MAX_PLUGIN_BYTES) throw new Error(t('“{name}” is larger than 200 MB', { name }))
  mkdirSync(dirname(target), { recursive: true })
  rmSync(target, { recursive: true, force: true })
  renameSync(staged, target)
  return target
}

/** Fetches a plugin per the catalog into a folder next to the target; the caller moves it in. */
async function buildPlugin(
  marketplace: string,
  name: string,
  stage: string,
  confirmedCommand?: string
): Promise<{ staged: string; source: unknown; entry: Record<string, unknown>; warning: string | null; cleanup: () => void }> {
  const m = readMarketplace(marketDir(marketplace))
  const entry = m?.plugins.find((p) => p.name === name)
  if (!entry) throw new Error(t('Plugin not found in the marketplace'))
  const { src, rel } = entrySource(entry)
  let tmpDir: string | null = null
  const cleanup = () => {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true })
  }
  try {
    let root: string
    if (rel !== null) {
      root = resolve(marketDir(marketplace), rel)
      if (!inside(marketDir(marketplace), root) || !existsSync(root)) throw new Error(t('Source path is outside the marketplace or missing'))
    } else if (src && (src.source === 'npm' || src.source === 'archive' || src.source === 'command')) {
      const x = await fetchExtra(src, confirmedCommand)
      tmpDir = x.tmp
      root = x.root
      if (!inside(x.tmp, root) || !existsSync(root)) throw new Error(t('The plugin folder is missing in the package'))
    } else if (src) {
      const got = await fetchSource(src)
      tmpDir = dirname(got)
      root = src.source === 'git-subdir' ? resolve(got, src.path) : got
      if (!inside(got, root) || !existsSync(root)) throw new Error(t('Subfolder not found in the repo'))
    } else throw new Error(t('This source type is not supported'))
    const warning = manifestNameWarning(name, root)
    stagePlugin(entry, root, join(stage, 'p'))
    return { staged: join(stage, 'p'), source: src ?? { source: 'marketplace', path: rel }, entry, warning, cleanup }
  } catch (e) {
    cleanup()
    throw e
  }
}

export async function installPlugin(marketplace: string, name: string, confirmedCommand?: string): Promise<PluginView> {
  checkName(marketplace, 'marketplace')
  checkName(name, 'plugin')
  if (db().prepare('SELECT 1 FROM hub_plugins WHERE id = ?').get(`${name}@${marketplace}`)) throw new Error(t('“{name}” is already installed', { name }))
  const stage = mkdtempSync(join(tmpdir(), 'leitstand-plugin-'))
  try {
    const b = await buildPlugin(marketplace, name, stage, confirmedCommand)
    try {
      const dir = moveIn(b.staged, marketplace, name)
      const view = insertPlugin(name, marketplace, dir, b.source, 'Marktplatz', b.entry)
      return b.warning ? { ...view, warning: b.warning } : view
    } finally {
      b.cleanup()
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

/**
 * Brings an installed plugin up to the catalog's state (only on click). The old state goes to the trash.
 * If the new version starts commands the old one did not start, it is switched off – you confirm switching it on anew.
 */
export async function updatePlugin(id: string, confirmedCommand?: string): Promise<PluginView> {
  const r = row(id)
  checkName(r.marketplace, 'marketplace')
  checkName(r.name, 'plugin')
  const dir = pluginDir(r.marketplace, r.name)
  const before = existsSync(dir) ? componentsOf(dir) : null
  const stage = mkdtempSync(join(tmpdir(), 'leitstand-plugin-'))
  try {
    const b = await buildPlugin(r.marketplace, r.name, stage, confirmedCommand)
    try {
      if (treeSize(b.staged) > MAX_PLUGIN_BYTES) throw new Error(t('“{name}” is larger than 200 MB', { name: r.name }))
      // only set the old state aside once the new one is ready; if inserting fails, the old one comes back
      const old = join(trashDir(), `${r.name}@${r.marketplace}-${Date.now()}`)
      if (existsSync(dir)) {
        mkdirSync(trashDir(), { recursive: true })
        renameSync(dir, old)
      }
      let target: string
      try {
        target = moveIn(b.staged, r.marketplace, r.name)
      } catch (e) {
        if (existsSync(old) && !existsSync(dir)) renameSync(old, dir)
        throw e
      }
      const after = componentsOf(target)
      const kinds = (c: PluginComponents | null) => (c ? pluginCommandKinds(c).join(',') : '')
      const newCommands = pluginRunsCommands(after) && kinds(after) !== kinds(before)
      const pj = readJson(join(target, '.claude-plugin', 'plugin.json')) ?? {}
      const origin = (() => {
        try {
          return (JSON.parse(r.source) as { origin?: string }).origin ?? 'Marktplatz'
        } catch {
          return 'Marktplatz'
        }
      })()
      db()
        .prepare('UPDATE hub_plugins SET version = ?, description = ?, source = ?, enabled = ?, updated_at = ? WHERE id = ?')
        .run(
          str(b.entry.version) ?? str(pj.version) ?? null,
          str(pj.description) ?? '',
          JSON.stringify({ origin, source: b.source, entry: entrySig(b.entry) }),
          newCommands ? 0 : r.enabled,
          nowIso(),
          id
        )
      const view = pluginView(row(id))
      return b.warning ? { ...view, warning: b.warning } : view
    } finally {
      b.cleanup()
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

/** Plugins installed in Claude Code (read only). */
export function scanClaudePlugins(home = homedir()): PluginCandidate[] {
  const inst = readJson(join(claudePluginsDir(home), 'installed_plugins.json'))
  const plugins = (inst?.plugins && typeof inst.plugins === 'object' ? inst.plugins : {}) as Record<string, unknown>
  const have = new Set((db().prepare('SELECT id FROM hub_plugins').all() as { id: string }[]).map((r) => r.id))
  return Object.entries(plugins).flatMap(([id, v]) => {
    const list = Array.isArray(v) ? (v as Record<string, unknown>[]) : []
    const e = list.find((x) => x.scope === 'user') ?? list[0]
    if (!e) return []
    const [name, marketplace = 'lokal'] = id.split('@')
    const path = str(e.installPath) ?? ''
    const pj = readJson(join(path, '.claude-plugin', 'plugin.json'))
    return [
      {
        id,
        name,
        marketplace,
        version: str(e.version) ?? null,
        description: str(pj?.description) ?? '',
        exists: have.has(id),
        problem: !PLUGIN_NAME_RE.test(name) || !PLUGIN_NAME_RE.test(marketplace) ? t('Name cannot be imported') : !path || !existsSync(path) ? t('Folder missing') : e.scope !== 'user' ? t('Installed for one project only') : null
      }
    ]
  })
}

export function importClaudePlugins(ids: string[], home = homedir()): { imported: PluginView[]; failed: { name: string; reason: string }[] } {
  const inst = readJson(join(claudePluginsDir(home), 'installed_plugins.json'))
  const plugins = (inst?.plugins ?? {}) as Record<string, Record<string, unknown>[]>
  const ok = new Map(scanClaudePlugins(home).filter((c) => !c.problem && !c.exists).map((c) => [c.id, c]))
  const imported: PluginView[] = []
  const failed: { name: string; reason: string }[] = []
  for (const id of ids) {
    const c = ok.get(id)
    if (!c) continue
    const e = plugins[id].find((x) => x.scope === 'user') ?? plugins[id][0]
    const from = str(e.installPath)!
    const stage = mkdtempSync(join(tmpdir(), 'leitstand-plugin-'))
    try {
      // Entries without their own manifest (strict:false) bring their details in entryDeclarations
      const decl = (e.entryDeclarations && typeof e.entryDeclarations === 'object' ? e.entryDeclarations : null) as Record<string, unknown> | null
      stagePlugin(decl ? { ...decl, name: c.name, version: c.version ?? undefined } : { name: c.name }, from, join(stage, 'p'))
      // Do not take Claude Code's markers along
      rmSync(join(stage, 'p', '.in_use'), { force: true, recursive: true })
      const dir = moveIn(join(stage, 'p'), c.marketplace, c.name)
      imported.push(insertPlugin(c.name, c.marketplace, dir, { source: 'claude-code', id }, 'aus Claude Code'))
    } catch (err) {
      failed.push({ name: c.name, reason: err instanceof Error ? err.message : String(err) })
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }
  return { imported, failed }
}

// ---------- Inventory ----------

function row(id: string): PluginRow {
  const r = db().prepare('SELECT * FROM hub_plugins WHERE id = ?').get(id) as PluginRow | undefined
  if (!r) throw new Error(t('Plugin not found'))
  return r
}

const mdFiles = (dir: string): number => {
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.md')).length
  } catch {
    return 0
  }
}

/** Skill folders of a plugin: skills/<name>/SKILL.md plus paths given in the manifest. */
function pluginSkillDirs(dir: string): string[] {
  const pj = readJson(join(dir, '.claude-plugin', 'plugin.json')) ?? {}
  const roots = new Set<string>([join(dir, 'skills')])
  const extra = pj.skills
  for (const p of (Array.isArray(extra) ? extra : [extra]).filter((x): x is string => typeof x === 'string')) {
    const abs = resolve(dir, p)
    if (inside(dir, abs)) roots.add(abs)
  }
  const out = new Set<string>()
  for (const r of roots) {
    if (existsSync(join(r, 'SKILL.md'))) out.add(r)
    try {
      for (const e of readdirSync(r)) if (existsSync(join(r, e, 'SKILL.md'))) out.add(join(r, e))
    } catch {
      /* missing */
    }
  }
  return [...out].sort()
}

export function componentsOf(dir: string): PluginComponents {
  const pj = readJson(join(dir, '.claude-plugin', 'plugin.json')) ?? {}
  return {
    skills: pluginSkillDirs(dir).length,
    commands: mdFiles(join(dir, 'commands')) + (Array.isArray(pj.commands) ? pj.commands.length : 0),
    agents: mdFiles(join(dir, 'agents')) + (Array.isArray(pj.agents) ? pj.agents.length : 0),
    hooks: existsSync(join(dir, 'hooks', 'hooks.json')) || pj.hooks !== undefined,
    mcp: existsSync(join(dir, '.mcp.json')) || pj.mcpServers !== undefined,
    lsp: existsSync(join(dir, '.lsp.json')) || pj.lspServers !== undefined
  }
}

function pluginView(r: PluginRow): PluginView {
  const dir = pluginDir(r.marketplace, r.name)
  const missing = !existsSync(join(dir, '.claude-plugin', 'plugin.json'))
  let origin = ''
  try {
    origin = String((JSON.parse(r.source) as { origin?: string }).origin ?? '')
  } catch {
    /* old */
  }
  return {
    id: r.id,
    name: r.name,
    marketplace: r.marketplace,
    version: r.version,
    description: r.description,
    origin: originLabel(origin),
    enabled: r.enabled === 1,
    offHarnesses: jsonList(r.off_harnesses),
    components: missing ? { skills: 0, commands: 0, agents: 0, hooks: false, mcp: false, lsp: false } : componentsOf(dir),
    missing,
    updatedAt: r.updated_at
  }
}

export function listPlugins(): PluginView[] {
  return (db().prepare('SELECT * FROM hub_plugins ORDER BY name, marketplace').all() as PluginRow[]).map(pluginView)
}

export function setPluginEnabled(id: string, enabled: boolean): PluginView {
  row(id)
  db().prepare('UPDATE hub_plugins SET enabled = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, nowIso(), id)
  return pluginView(row(id))
}

export function setPluginOffHarnesses(id: string, harnesses: string[]): PluginView {
  row(id)
  const list = [...new Set(harnesses.filter((h) => /^[a-z0-9-]{1,40}$/.test(h)))].sort()
  db().prepare('UPDATE hub_plugins SET off_harnesses = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(list), nowIso(), id)
  return pluginView(row(id))
}

/** Remove: folder to <dataDir>/plugins-entfernt (restorable), clean up deselection lists. */
export function uninstallPlugin(id: string): void {
  const r = row(id)
  const dir = pluginDir(r.marketplace, r.name)
  if (existsSync(dir)) {
    mkdirSync(trashDir(), { recursive: true })
    renameSync(dir, join(trashDir(), `${r.name}@${r.marketplace}-${Date.now()}`))
  }
  db().prepare('DELETE FROM hub_plugins WHERE id = ?').run(id)
  const rows = db().prepare("SELECT key FROM settings WHERE key LIKE 'threads.pluginsOff.%' OR key LIKE 'drafts.pluginsOff.%'").all() as { key: string }[]
  for (const { key } of rows) {
    const list = getRepo().getSetting<string[]>(key, [])
    if (list.includes(id)) getRepo().setSetting(key, list.filter((x) => x !== id))
  }
}

// ---------- Selection in the plus menu (threads and new chat only) ----------

const offKey = (pick: ConnectorPick): string | null =>
  pick.kind === 'thread' ? `threads.pluginsOff.${pick.threadId}` : pick.kind === 'draft' ? `drafts.pluginsOff.${pick.projectId}` : null

const offList = (pick: ConnectorPick): string[] => {
  const k = offKey(pick)
  return k ? getRepo().getSetting<string[]>(k, []) : []
}

export function pluginsForPick(pick: ConnectorPick): PluginPickItem[] {
  // The coordinator gets no plugins (hooks and commands do not fit its restricted permissions)
  if (pick.kind === 'coordinator') return []
  if (pick.kind === 'thread' && !getRepo().getThread(pick.threadId)) throw new Error(t('Thread not found'))
  const off = offList(pick)
  const harness = pick.kind === 'thread' ? (getRepo().getThread(pick.threadId)?.harness ?? null) : (pick.harness ?? null)
  return (db().prepare('SELECT * FROM hub_plugins WHERE enabled = 1 ORDER BY name').all() as PluginRow[]).map((r) => {
    const v = pluginView(r)
    const onlyClaude = v.components.skills === 0
    return {
      id: r.id,
      name: r.name,
      on: !off.includes(r.id),
      unavailable: v.missing
        ? t('Folder missing')
        : harness && v.offHarnesses.includes(harness)
          ? t('Turned off for this harness')
          : harness && harness !== 'claude-code' && onlyClaude
            ? t('Claude Code only (no skills in the plugin)')
            : null,
      onlyClaude
    }
  })
}

export function setPluginInPick(pick: ConnectorPick, id: string, on: boolean): PluginPickItem[] {
  row(id)
  const k = offKey(pick)
  if (!k) throw new Error(t('Plugins are only available in threads and new chats'))
  if (pick.kind === 'thread' && !getRepo().getThread(pick.threadId)) throw new Error(t('Thread not found'))
  if (pick.kind === 'draft' && !getRepo().getProject(pick.projectId) && pick.projectId !== INBOX_PROJECT_ID) throw new Error(t('Project not found'))
  const s = new Set(offList(pick))
  if (on) s.delete(id)
  else s.add(id)
  getRepo().setSetting(k, [...s])
  return pluginsForPick(pick)
}

export function adoptDraftPlugins(projectId: string, threadId: string): void {
  const off = offList({ kind: 'draft', projectId })
  if (!off.length) return
  getRepo().setSetting(`threads.pluginsOff.${threadId}`, off)
  getRepo().setSetting(`drafts.pluginsOff.${projectId}`, [])
}

/** All plugins Leitstand manages: in Claude runs their version from the Claude configuration is switched off. */
export function managedPluginIds(): string[] {
  return (db().prepare('SELECT id FROM hub_plugins ORDER BY id').all() as { id: string }[]).map((r) => r.id)
}

export interface ActivePlugin {
  id: string
  dir: string
  skills: SkillRef[]
}

/** Plugins for a thread run: Claude Code loads the folders, the other harnesses get their skills. */
export function activePlugins(pick: ConnectorPick, harness: string): ActivePlugin[] {
  if (pick.kind === 'coordinator') return []
  const off = offList(pick)
  return (db().prepare('SELECT * FROM hub_plugins WHERE enabled = 1 ORDER BY name').all() as PluginRow[])
    .filter((r) => !off.includes(r.id) && !jsonList(r.off_harnesses).includes(harness))
    .flatMap((r) => {
      const dir = pluginDir(r.marketplace, r.name)
      if (!existsSync(join(dir, '.claude-plugin', 'plugin.json'))) return []
      const skills = pluginSkillDirs(dir).flatMap((d) => {
        try {
          const p = parseSkillMd(readFileSync(join(d, 'SKILL.md'), 'utf8'))
          return p.description ? [{ name: `${r.name}:${p.name ?? d.split(sep).pop()}`, description: p.description, dir: d }] : []
        } catch {
          return []
        }
      })
      return [{ id: r.id, dir, skills }]
    })
}
