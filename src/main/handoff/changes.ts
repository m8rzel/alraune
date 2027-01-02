// What a handoff would replace at the target. After every handoff both devices remember the state of the project folder and
// the worktrees (checksum per file, commit per branch). Before the next one the target reports what changed there since,
// and the source drops everything it has itself: work that only happened on the source never triggers a notice.
// Not looked at: build folders, Git's own files except hooks, artifacts and Claude transcripts.
import { execFileSync } from 'node:child_process'
import { constants, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { cp } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { HandoffChanges } from '@shared/ipc'
import { t } from '@shared/i18n'
import type { Repo } from '../db/repo'
import { sha256Buffer, sha256File, toManifestEntry, volumeSpace, walkTree } from './files'
import { safeJoin, splitManifestPath } from './paths'
import { DEFAULT_EXCLUDE_DIRS, DEFAULT_EXCLUDE_FILES, FREE_SPACE_RESERVE, type BundleData, type BundleRoot, type ImportPlan, type ManifestEntry } from './types'

export interface ChangedFile {
  /** Like in the manifest: `<rootKey>/<rel>` */
  path: string
  kind: 'new' | 'changed' | 'deleted'
  sha256: string
  size: number
}

export interface ChangedRef {
  /** Folder of the repo as a manifest path ("project", "project/sub") */
  repo: string
  ref: string
  sha: string
  /** The ref did not exist after the last handoff */
  isNew: boolean
  /** Surely moved since the last handoff; false = no remembered state and the commit is older than the lock */
  recent: boolean
  /** Size of the .git folder, for the backup */
  repoBytes: number
}

/** Answer of the target to /handoff/check */
export interface TargetState {
  /** Checksum over all differences: the target compares it again right before writing. */
  state: string
  files: ChangedFile[]
  refs: ChangedRef[]
  freeBytes: number
}

/** What the source passes along once the user has confirmed */
export interface ReplaceOrder {
  /** false = the user knows that there is no room for a backup */
  backup: boolean
  /** Repos with commits that only exist at the target */
  repos: string[]
}

/** Nothing is replaced without a confirmation; the message is for callers that cannot ask (an older version). */
export class HandoffChangesError extends Error {
  constructor(readonly changes: HandoffChanges) {
    super(
      changes.unchecked
        ? t('{device} has an older version and can’t check whether something there would be replaced. Nothing was moved. Update it, or start the handoff on the computer and confirm it there.', { device: changes.device })
        : t('There are changes on {device} that would be replaced: {list}. Nothing was moved. Start the handoff on the computer and confirm it there.', {
            device: changes.device,
            list: changes.top.map((c) => c.name).join(', ') + (changes.total > changes.top.length ? ' …' : '')
          })
    )
  }
}

interface Baseline {
  /** Manifest path → checksum */
  files: Record<string, string>
  /** `<repo> <ref>` → commit */
  refs: Record<string, string>
}

const isWork = (r: BundleRoot) => r.kind === 'project' || r.kind === 'worktree'
/** Git's own files change on their own (index, gc); commits are compared through the refs. */
const isGitInternal = (path: string) => /(^|\/)\.git(\/|$)/.test(path) && !/(^|\/)\.git\/hooks\//.test(path)
/** The state belongs to the project, for chats without a project to the chat. */
const ownerOf = (data: BundleData, rootKey: string) => (data.threadScope ? (data.roots.find((r) => r.key === rootKey)?.threadId ?? rootKey) : data.projectId)
const baselineFile = (dataDir: string, owner: string) => join(dataDir, 'handoff', 'state', `${owner}.json`)

function readBaseline(dataDir: string, owner: string): Baseline | null {
  try {
    return JSON.parse(readFileSync(baselineFile(dataDir, owner), 'utf8')) as Baseline
  } catch {
    return null
  }
}

/** Remember the state both devices now share. */
export function saveBaseline(dataDir: string, data: BundleData, manifest: ManifestEntry[], refs: Record<string, string>): void {
  const work = new Set(data.roots.filter(isWork).map((r) => r.key))
  const byOwner = new Map<string, Baseline>()
  const of = (key: string) => {
    const owner = ownerOf(data, key)
    if (!byOwner.has(owner)) byOwner.set(owner, { files: {}, refs: {} })
    return byOwner.get(owner)!
  }
  for (const key of work) of(key)
  for (const e of manifest) {
    const { key } = splitManifestPath(e.path)
    if (work.has(key) && e.type !== 'dir' && !isGitInternal(e.path)) of(key).files[e.path] = e.sha256
  }
  for (const [k, sha] of Object.entries(refs)) of(splitManifestPath(k.slice(0, k.indexOf(' '))).key).refs[k] = sha
  for (const [owner, b] of byOwner) {
    const file = baselineFile(dataDir, owner)
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(`${file}.tmp`, JSON.stringify(b))
      renameSync(`${file}.tmp`, file)
    } catch (err) {
      // The handoff itself is through and must not fail here; without a state the next one compares cautiously
      console.warn('[handoff] State not saved:', (err as Error).message)
      try {
        rmSync(file, { force: true })
      } catch {
        /* the folder itself is unusable, then there is no old state either */
      }
    }
  }
}

// ---------------------------------------------------------------- Git

// A broken repo must fail instead of answering for the one around it
const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_CEILING_DIRECTORIES: dirname(dir) } })

const UNREADABLE = 'unreadable'

interface RepoRefs {
  key: string
  commonDir: string
  refs: { ref: string; sha: string; at: number }[]
}

/** Checksum of the files in which Git keeps its branches */
const rawRefs = (gitDir: string): string =>
  sha256Buffer(
    walkTree(gitDir, { excludeDirs: [], only: ['HEAD', 'packed-refs', 'refs'] })
      .filter((w) => w.type === 'file')
      .map((w) => {
        try {
          return `${w.rel}\0${readFileSync(w.abs, 'utf8')}`
        } catch {
          return w.rel
        }
      })
      .join('\n')
  )

/** Branches, tags, stash and detached worktrees of the repos in these folders; worktrees of the same repo count once. */
function readRepos(dirs: { key: string; dir: string }[]): RepoRefs[] {
  const out: RepoRefs[] = []
  for (const { key, dir } of dirs) {
    try {
      const commonDir = git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim()
      if (out.some((r) => r.commonDir === commonDir)) continue
      const refs = git(dir, 'for-each-ref', '--format=%(objectname) %(creatordate:unix) %(refname)', 'refs/heads', 'refs/tags', 'refs/stash')
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          const [sha, at, ...ref] = l.split(' ')
          return { ref: ref.join(' '), sha, at: Number(at) * 1000 }
        })
      for (const block of git(dir, 'worktree', 'list', '--porcelain').split('\n\n')) {
        const sha = /^HEAD ([0-9a-f]+)$/m.exec(block)?.[1]
        if (sha && /^detached$/m.test(block)) refs.push({ ref: `HEAD ${/^worktree (.*)$/m.exec(block)?.[1] ?? ''}`, sha, at: Number(git(dir, 'show', '-s', '--format=%ct', sha)) * 1000 })
      }
      out.push({ key, commonDir, refs })
    } catch {
      // Git can't say what is in there: a change unless the files with the branches are the same as at the last handoff
      out.push({ key, commonDir: join(dir, '.git'), refs: [{ ref: 'HEAD', sha: `${UNREADABLE}-${rawRefs(join(dir, '.git'))}`, at: Infinity }] })
    }
  }
  return out
}

/** Commits of all repos in the work state. */
export function currentRefs(data: BundleData, manifest: ManifestEntry[], dirOf: (path: string) => string): Record<string, string> {
  const work = new Set(data.roots.filter(isWork).map((r) => r.key))
  const dirs = manifest.filter((e) => e.path.endsWith('/.git') && work.has(splitManifestPath(e.path).key)).map((e) => ({ key: dirname(e.path), dir: dirname(dirOf(e.path)) }))
  return Object.fromEntries(readRepos(dirs).flatMap((r) => r.refs.map((x) => [`${r.key} ${x.ref}`, x.sha])))
}

// ---------------------------------------------------------------- Target

export interface TargetScan extends TargetState {
  repos: RepoRefs[]
}

/** What changed on this device since the last handoff. Without a remembered state: whatever is younger than the lock. */
export async function scanTarget(repo: Repo, dataDir: string, data: BundleData, plan: ImportPlan, excludeDirs?: string[]): Promise<TargetScan> {
  const exclude = new Set([...(data.excludeDirs ?? []), ...(excludeDirs ?? DEFAULT_EXCLUDE_DIRS)])
  const files: ChangedFile[] = []
  const gitDirs: { key: string; dir: string }[] = []
  const baselines = new Map<string, Baseline | null>()
  const infoOf = (rootKey: string) => {
    const owner = ownerOf(data, rootKey)
    if (!baselines.has(owner)) baselines.set(owner, readBaseline(dataDir, owner))
    const lockedAt = data.threadScope ? repo.getThread(owner)?.lockedAt : repo.getProject(data.projectId)?.lockedAt
    return { base: baselines.get(owner) ?? null, since: lockedAt ? Date.parse(lockedAt) : 0 }
  }
  for (const r of data.roots) {
    const rootAbs = plan.rootTargets[r.key]
    if (!isWork(r) || !existsSync(rootAbs)) continue
    const { base, since } = infoOf(r.key)
    const seen = new Set<string>()
    for (const w of walkTree(rootAbs, { excludeDirs: [...exclude] })) {
      const path = `${r.key}/${w.rel}`
      if (/(^|\/)\.git$/.test(w.rel)) gitDirs.push({ key: dirname(path), dir: dirname(w.abs) })
      if (w.type === 'dir' || isGitInternal(path)) continue
      const e = await toManifestEntry(r.key, w).catch(() => (existsSync(w.abs) ? { sha256: UNREADABLE, size: w.stat.size } : null))
      if (!e) continue // disappeared while reading
      seen.add(path)
      if (base ? base.files[path] === e.sha256 : w.stat.ctimeMs <= since) continue
      files.push({ path, kind: base && path in base.files ? 'changed' : 'new', sha256: e.sha256, size: e.size })
    }
    for (const path of Object.keys(base?.files ?? {})) {
      const { key, rel } = splitManifestPath(path)
      if (key !== r.key || seen.has(path)) continue
      const parts = rel.split('/')
      if (parts.some((p) => exclude.has(p)) || DEFAULT_EXCLUDE_FILES.includes(parts[parts.length - 1])) continue
      files.push({ path, kind: 'deleted', sha256: '', size: 0 })
    }
  }
  const repos = readRepos(gitDirs)
  const refs: ChangedRef[] = []
  for (const r of repos) {
    const { base, since } = infoOf(splitManifestPath(r.key).key)
    let repoBytes: number | null = null
    for (const x of r.refs) {
      const id = `${r.key} ${x.ref}`
      if (base && base.refs[id] === x.sha) continue
      repoBytes ??= walkTree(r.commonDir, { excludeDirs: [] }).reduce((s, w) => s + (w.type === 'file' ? w.stat.size : 0), 0)
      refs.push({ repo: r.key, ref: x.ref, sha: x.sha, isNew: !!base && !(id in base.refs), recent: !!base || x.at > since, repoBytes })
    }
  }
  const state = [...files.map((f) => `${f.path}\0${f.kind}\0${f.sha256}`), ...refs.map((r) => `${r.repo} ${r.ref}\0${r.sha}`)].sort().join('\n')
  return { state: sha256Buffer(state), files, refs, repos, freeBytes: Math.max(0, volumeSpace(dataDir).free - FREE_SPACE_RESERVE) }
}

/** The same question answered from the received manifest: for the backup, and for sources that don't ask beforehand. */
export function lostByManifest(scan: TargetScan, manifest: ManifestEntry[]): { files: ChangedFile[]; refs: ChangedRef[] } {
  const incoming = new Map(manifest.map((e) => [e.path, e.type === 'dir' ? '' : e.sha256]))
  return {
    files: scan.files.filter((f) => (f.kind === 'deleted' ? incoming.has(f.path) : incoming.get(f.path) !== f.sha256)),
    refs: scan.refs.filter((r) => r.recent && !incoming.has(`${r.repo}/.git/objects/${r.sha.slice(0, 2)}/${r.sha.slice(2)}`))
  }
}

/** Sockets and pipes (e.g. Git's file watcher) would abort the copy. */
const copyable = (abs: string): boolean => {
  const st = lstatSync(abs)
  return st.isFile() || st.isDirectory() || st.isSymbolicLink()
}

export const backupDir = (dataDir: string) => join(dataDir, 'handoff', 'replaced')

/**
 * Puts aside what is about to be replaced: the files, and for own commits the whole .git folder (fetchable, with stash).
 * Only the last backup per project stays. If the import after it failed, a second attempt keeps the first one inside.
 * Call finished() once the import is through. Returns null when there is nothing to keep.
 */
export async function setAside(dataDir: string, data: BundleData, plan: ImportPlan, scan: TargetScan, manifest: ManifestEntry[], repos: string[]): Promise<{ path: string; finished(): void } | null> {
  const jobs: { path: string; from: string }[] = []
  for (const r of scan.repos) if (repos.includes(r.key)) jobs.push({ path: `${r.key}/.git`, from: r.commonDir })
  for (const f of lostByManifest(scan, manifest).files) {
    const { key, rel } = splitManifestPath(f.path)
    if (f.kind !== 'deleted' && !jobs.some((j) => f.path.startsWith(`${j.path}/`))) jobs.push({ path: f.path, from: safeJoin(plan.rootTargets[key], rel) })
  }
  if (!jobs.length) return null
  const final = join(backupDir(dataDir), data.threadScope ? data.threadScope[0] : data.projectId)
  const fresh = `${final}.new`
  const pending = 'handoff-not-finished'
  try {
    rmSync(fresh, { recursive: true, force: true })
    mkdirSync(fresh, { recursive: true })
    writeFileSync(join(fresh, pending), '')
    // Clones on APFS: hardly takes any space
    for (const j of jobs) await cp(j.from, safeJoin(fresh, j.path), { recursive: true, force: true, preserveTimestamps: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE, filter: copyable })
  } catch (err) {
    rmSync(fresh, { recursive: true, force: true })
    throw new Error(t('The backup of the replaced files failed, so nothing was replaced: {error}', { error: (err as Error).message }))
  }
  if (existsSync(join(final, pending))) renameSync(final, join(fresh, 'earlier-attempt'))
  else rmSync(final, { recursive: true, force: true })
  renameSync(fresh, final)
  return { path: final, finished: () => rmSync(join(final, pending), { force: true }) }
}

// ---------------------------------------------------------------- Source

/** Checksum of a file here, null without one (folders count as none). */
async function shaHere(abs: string): Promise<string | null> {
  try {
    const st = lstatSync(abs)
    if (st.isSymbolicLink()) return sha256Buffer(readlinkSync(abs))
    return st.isFile() ? await sha256File(abs, st) : null
  } catch {
    return null
  }
}

const TOP = 6

/** Drops everything this device has itself. null = nothing would be lost. */
export async function lostAtTarget(target: TargetState, roots: BundleRoot[], device: string, titleOf: (threadId: string) => string | null): Promise<{ changes: HandoffChanges; order: ReplaceOrder } | null> {
  const here = (path: string): string | null => {
    const { key, rel } = splitManifestPath(path)
    const root = roots.find((r) => r.key === key)
    return root ? safeJoin(root.sourcePath, rel) : null
  }
  const label = (path: string): string => {
    const { key, rel } = splitManifestPath(path)
    const thread = roots.find((r) => r.key === key)?.threadId
    const title = thread ? titleOf(thread) : null
    return [title, rel].filter(Boolean).join(': ')
  }
  const files: ChangedFile[] = []
  for (const f of target.files) {
    const abs = here(f.path)
    if (!abs) continue
    const sha = await shaHere(abs)
    if (f.kind === 'deleted' ? sha === null : sha === f.sha256) continue
    files.push(f.kind === 'new' && sha !== null ? { ...f, kind: 'changed' } : f)
  }
  // One Git call per repo: a project can have hundreds of branches
  const known = new Map<string, Set<string>>()
  const knows = (dir: string, sha: string): boolean => {
    if (!known.has(dir)) {
      const ask = [...new Set(target.refs.map((r) => r.sha))].join('\n')
      let out = ''
      try {
        out = execFileSync('git', ['-C', dir, 'cat-file', '--batch-check=%(objectname)'], { input: `${ask}\n`, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(dir) } })
      } catch {
        /* no repo here: it knows nothing */
      }
      known.set(dir, new Set(out.split('\n')))
    }
    return known.get(dir)!.has(sha)
  }
  const refs = target.refs.filter((r) => {
    const dir = here(r.repo)
    if (!dir) return false
    const has = (...args: string[]) => {
      try {
        git(dir, ...args)
        return true
      } catch {
        return false
      }
    }
    if (!knows(dir, r.sha)) return true
    return r.isNew && /^refs\/(heads|tags)\//.test(r.ref) && !has('show-ref', '--verify', '--quiet', r.ref)
  })
  if (!files.length && !refs.length) return null
  const repos = new Map(refs.map((r) => [r.repo, r.repoBytes]))
  const bytes = files.reduce((s, f) => s + f.size, 0) + [...repos.values()].reduce((s, n) => s + n, 0)
  const backup = bytes <= target.freeBytes
  const rank = { changed: 0, new: 1, deleted: 2 }
  const refName = (r: ChangedRef) => (r.ref === 'refs/stash' ? 'stash' : r.ref.startsWith('HEAD ') ? 'HEAD' : r.ref.replace(/^refs\/(heads|tags)\//, ''))
  const top: HandoffChanges['top'] = [
    ...refs.map((r) => ({ name: [label(r.repo), refName(r)].filter(Boolean).join(': '), kind: 'commits' as const })),
    ...[...files].sort((a, b) => rank[a.kind] - rank[b.kind]).map((f) => ({ name: label(f.path), kind: f.kind }))
  ]
  return {
    changes: { device, states: [target.state], total: top.length, top: top.slice(0, TOP), noBackup: !backup, neededBytes: bytes },
    order: { backup, repos: [...repos.keys()] }
  }
}

/** "Take everything": one question for the project and the chats */
export function mergeChanges(list: HandoffChanges[]): HandoffChanges {
  return {
    device: list[0].device,
    states: list.flatMap((c) => c.states),
    total: list.reduce((s, c) => s + c.total, 0),
    top: list.flatMap((c) => c.top).slice(0, TOP),
    noBackup: list.some((c) => c.noBackup),
    neededBytes: list.reduce((s, c) => s + c.neededBytes, 0),
    unchecked: list.some((c) => c.unchecked)
  }
}
