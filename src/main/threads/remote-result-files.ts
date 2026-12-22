// Result files of runs on an SSH target. The files stay on the target; they are recorded as
// ssh://<host><absolute path> (never to be confused with a path of the same name on this Mac).
// Previews are fetched by the existing channel (ssh) into a cache in the data folder – small files automatically,
// large ones only on click. Access only to files that a chat recorded from exactly this target.
// Docker doesn't need this: the work folder is the same path on this Mac via bind mount.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { BUILD_RESULT_EXT, PRUNE_PATTERNS, isBuildOutput, isResultCandidate, kindOf, showAsResult, type ResultFile, type ResultFilesMeta } from '@shared/result-files'
import type { ResultFileInfo } from '@shared/api/files'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { HOST_RE } from '../harness/types'
import { childPathEnv } from '../harness/util'
import { runRemoteScript, scriptCommand, shq, type RemoteTarget } from '../locations/remote'

export const REMOTE_PREFIX = 'ssh://'
/** Up to this size a tile fetches its preview automatically; larger ones only on click */
export const REMOTE_PREVIEW_MAX = 8 * 1024 * 1024
/** Upper limit for fetching on click */
export const REMOTE_FETCH_MAX = 2 * 1024 * 1024 * 1024
const LIST_MAX = 2000
/** Sort out build byproducts already on the target so they don't use up LIST_MAX (isBuildOutput checks precisely afterwards) */
const SKIP_BUILD = `awk '{ l = tolower($0) } l !~ /\\/build\\/(intermediates|generated)\\// && (l !~ /\\/(build|dist|target)\\// || l ~ /\\.(${BUILD_RESULT_EXT.join('|')})$/)'`

export function remoteUrl(host: string, path: string): string {
  return `${REMOTE_PREFIX}${host}${path.startsWith('/') ? '' : '/'}${path}`
}

/** ssh://host/path → host and path on the target; null for anything else */
export function parseRemoteUrl(url: string): { host: string; path: string } | null {
  if (!url.startsWith(REMOTE_PREFIX)) return null
  const rest = url.slice(REMOTE_PREFIX.length)
  const i = rest.indexOf('/')
  if (i <= 0) return null
  const host = rest.slice(0, i)
  const path = rest.slice(i)
  // Only hosts as they appear in the work location (alias, name, user@host) – never with a leading "-" (would be an ssh option) –
  // and no path tricks
  if (!HOST_RE.test(host) || path.split('/').includes('..')) return null
  return { host, path }
}

const markerOf = (threadId: string) => `"\${TMPDIR:-/tmp}"/leitstand-mark-${threadId.replace(/[^A-Za-z0-9_-]/g, '')}`

/** Before the run: marker on the target – afterwards files that are newer count */
export async function remoteMark(t: RemoteTarget, threadId: string): Promise<boolean> {
  const r = await runRemoteScript(t, `touch ${markerOf(threadId)}`, { timeoutMs: 10_000 })
  return r?.code === 0
}

/** Output of the collection script: first line git=0|1, then "size<TAB>path" (relative with ./ or absolute for reported ones) */
export function parseRemoteList(out: string): { git: boolean; files: { size: number; path: string }[] } {
  const lines = out.split('\n')
  const git = lines[0]?.trim() === 'git=1'
  const files: { size: number; path: string }[] = []
  for (const l of lines.slice(1)) {
    const tab = l.indexOf('\t')
    if (tab <= 0) continue
    const size = Number(l.slice(0, tab))
    const path = l.slice(tab + 1)
    if (Number.isFinite(size) && path) files.push({ size, path })
  }
  return { git, files }
}

const posixJoin = (root: string, rel: string) => `${root.replace(/\/+$/, '')}/${rel.replace(/^\.\//, '')}`

/**
 * After the run: new or changed files since the marker (without hidden folders and node_modules) plus reported
 * paths in the work folder, filtered as locally. The marker is removed afterwards.
 */
export async function remoteCollect(t: RemoteTarget, root: string, threadId: string, reported: string[], exclude: Set<string>, opts: { scan?: boolean } = {}): Promise<ResultFile[]> {
  const m = markerOf(threadId)
  // scan: false – another run worked in the same folder; then only reported files count (marker removed anyway)
  const scan = opts.scan !== false
  const script = [
    `m=${m}`,
    `cd ${shq(root)} || exit 3`,
    `if [ -e .git ]; then echo git=1; else echo git=0; fi`,
    `if ${scan ? 'true' : 'false'} && [ -f "$m" ]; then find . \\( -type d \\( ${PRUNE_PATTERNS.map((p) => `-name '${p}'`).join(' -o ')} \\) \\) -prune -o -type f -newer "$m" -print 2>/dev/null | ${SKIP_BUILD} | head -n ${LIST_MAX} | while IFS= read -r f; do s=$(wc -c < "$f" 2>/dev/null | tr -d ' '); [ -n "$s" ] && printf '%s\\t%s\\n' "$s" "$f"; done; fi`,
    // Reported paths (stdin, one per line): only real files, no links
    `while IFS= read -r p; do [ -f "$p" ] && [ ! -L "$p" ] && printf '%s\\t%s\\n' "$(wc -c < "$p" | tr -d ' ')" "$p"; done`,
    `rm -f "$m"`
  ].join('\n')
  const r = await runRemoteScript(t, script, { timeoutMs: 30_000, stdin: reported.slice(0, 200).map((p) => p.replace(/^(\.\/)+/, '')).join('\n') + '\n', maxBuffer: 8 * 1024 * 1024 })
  if (!r || r.code !== 0) return []
  const { git, files } = parseRemoteList(r.stdout)
  const base = root.replace(/\/+$/, '')
  const seen = new Set<string>()
  const out: ResultFile[] = []
  for (const f of files) {
    const abs = f.path.startsWith('/') ? f.path : posixJoin(base, f.path)
    // Only in the work folder (reported paths outside stay out)
    if (!abs.startsWith(base + '/') || abs.split('/').includes('..')) continue
    const rel = abs.slice(base.length + 1)
    const url = remoteUrl(t.host, abs)
    // "./" means: found by the comparison, not reported by the harness
    if (f.path.startsWith('./') && isBuildOutput(rel)) continue
    if (seen.has(url) || exclude.has(url) || !isResultCandidate(rel) || !showAsResult(rel, git)) continue
    seen.add(url)
    out.push({ path: url, kind: kindOf(rel), size: f.size, mtime: Date.now() })
    if (out.length >= 200) break
  }
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

export function remoteResultFilesMeta(files: ResultFile[], host: string, root: string): ResultFilesMeta {
  return { files, root: remoteUrl(host, root), device: host, location: `ssh:${host}` }
}

// ---------------------------------------------------------------------------------------------
// Access from the UI

const CACHE_MS = 3000
let recordedCache: { at: number; files: Map<string, ResultFile> } | null = null

/** All recorded SSH results (URL → file) */
function recorded(): Map<string, ResultFile> {
  if (recordedCache && Date.now() - recordedCache.at < CACHE_MS) return recordedCache.files
  const files = new Map<string, ResultFile>()
  for (const m of getRepo().listMessagesByKind('result_files')) {
    const meta = m.meta as unknown as ResultFilesMeta
    if (!meta.location?.startsWith('ssh:')) continue
    for (const f of meta.files ?? []) if (f.path.startsWith(REMOTE_PREFIX)) files.set(f.path, f)
  }
  recordedCache = { at: Date.now(), files }
  return files
}

export function forgetRemoteCache(): void {
  recordedCache = null
}

export function isRemoteUrl(path: string): boolean {
  return path.startsWith(REMOTE_PREFIX)
}

export function remoteCacheDir(): string {
  return join(getCtx().dataDir, 'remote-files')
}

/** Storage of the copy: one folder per URL, containing the file under its name (Quick Look and Finder need the extension) */
function cachePathOf(url: string): string {
  const name = url.split('/').pop() || 'datei'
  return join(remoteCacheDir(), createHash('sha1').update(url).digest('hex').slice(0, 16), name)
}

function cachedCopy(url: string, size: number): string | null {
  const p = cachePathOf(url)
  try {
    const st = statSync(p)
    if (st.size !== size) return null
    // Used: access time for cleanup; mtime stays (key of the thumbnail cache)
    utimesSync(p, new Date(), st.mtime)
    return p
  } catch {
    return null
  }
}

/** Cache limits: oldest copies go first, ones older than maxAgeDays always */
export const REMOTE_CACHE_LIMITS = { maxBytes: 2 * 1024 ** 3, maxAgeDays: 14 }
const CACHE_ENTRY_RE = /^[0-9a-f]{16}$/

/**
 * Only cleans up its own remote-files folder (subfolders with 16 hex characters, containing the copy). If a transfer
 * is currently running, its folder stays. Returns how many copies were removed.
 */
export function pruneRemoteCache(limits = REMOTE_CACHE_LIMITS, dir = remoteCacheDir(), now = Date.now()): number {
  let entries: { dir: string; size: number; used: number; busy: boolean }[] = []
  try {
    for (const name of readdirSync(dir)) {
      if (!CACHE_ENTRY_RE.test(name)) continue
      const d = join(dir, name)
      // Only real folders (no link to the outside)
      if (!lstatSync(d).isDirectory()) continue
      let size = 0
      let used = 0
      let busy = false
      for (const f of readdirSync(d)) {
        const st = lstatSync(join(d, f))
        if (!st.isFile()) continue
        size += st.size
        used = Math.max(used, st.atimeMs, st.mtimeMs)
        // Don't touch the half file of a running transfer (younger than one hour)
        if (f.endsWith('.part') && now - st.mtimeMs < 3600_000) busy = true
      }
      entries.push({ dir: d, size, used, busy })
    }
  } catch {
    return 0
  }
  const inflightDirs = new Set([...inflight.keys()].map((u) => join(cachePathOf(u), '..')))
  entries = entries.filter((e) => !e.busy && !inflightDirs.has(e.dir)).sort((a, b) => a.used - b.used)
  let total = entries.reduce((s, e) => s + e.size, 0)
  let removed = 0
  for (const e of entries) {
    const old = now - e.used > limits.maxAgeDays * 86400_000
    if (!old && total <= limits.maxBytes) continue
    try {
      for (const f of readdirSync(e.dir)) if (lstatSync(join(e.dir, f)).isFile()) rmSync(join(e.dir, f), { force: true })
      rmdirSync(e.dir)
      total -= e.size
      removed++
    } catch {
      /* next time */
    }
  }
  return removed
}

export function remoteInfo(url: string): ResultFileInfo {
  const f = recorded().get(url)
  const target = parseRemoteUrl(url)
  if (!f || !target) return { path: url, exists: false, kind: kindOf(url), size: 0, mtime: 0 }
  return { path: url, exists: true, kind: f.kind, size: f.size, mtime: f.mtime, remote: target.host, cached: !!cachedCopy(url, f.size) }
}

const inflight = new Map<string, Promise<string | null>>()
// At most this many transfers at once (sshd drops new connections beyond MaxStartups)
const PARALLEL = 3
let active = 0
const waiting: (() => void)[] = []
async function slot<T>(job: () => Promise<T>): Promise<T> {
  if (active >= PARALLEL) await new Promise<void>((r) => waiting.push(r))
  active++
  try {
    return await job()
  } finally {
    active--
    waiting.shift()?.()
  }
}

/**
 * Local copy of a recorded file (fetches it via ssh if needed). max: larger isn't fetched (null).
 * Concurrent requests for the same file share one transfer.
 */
export function ensureLocalCopy(url: string, max = REMOTE_FETCH_MAX): Promise<string | null> {
  const f = recorded().get(url)
  const target = parseRemoteUrl(url)
  if (!f || !target) return Promise.resolve(null)
  const have = cachedCopy(url, f.size)
  if (have) return Promise.resolve(have)
  if (f.size > max) return Promise.resolve(null)
  const running = inflight.get(url)
  if (running) return running
  // Progress to the UI, at most every 250 ms
  let last = 0
  const progress = (received: number) => {
    const now = Date.now()
    if (now - last < 250 && received !== f.size) return
    last = now
    emitUi({ type: 'files.progress', path: url, received, total: f.size })
  }
  const p = slot(() => fetchRemoteFile({ kind: 'ssh', host: target.host }, target.path, cachePathOf(url), f.size, progress))
    .finally(() => inflight.delete(url))
    .then((r) => {
      if (r) setTimeout(() => pruneRemoteCache(), 1000).unref?.()
      return r
    })
  inflight.set(url, p)
  return p
}

/** Fetches a file via the channel (ssh or docker exec) to dest; only regular files, size must match */
export function fetchRemoteFile(t: RemoteTarget, remotePath: string, dest: string, size: number, onProgress?: (received: number) => void): Promise<string | null> {
  mkdirSync(join(dest, '..'), { recursive: true })
  const part = `${dest}.part`
  // No link, only a regular file – otherwise send nothing
  const { cmd, args } = scriptCommand(t, `p=${shq(remotePath)}; [ -f "$p" ] && [ ! -L "$p" ] && exec cat -- "$p"; exit 4`)
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: { ...process.env, PATH: childPathEnv() }, stdio: ['ignore', 'pipe', 'ignore'] })
    const out = createWriteStream(part)
    // Generous: 1 MB/s plus connection setup
    const timer = setTimeout(() => child.kill('SIGTERM'), 20_000 + Math.ceil(size / (1024 * 1024)) * 1000)
    child.stdout.pipe(out)
    let got = 0
    child.stdout.on('data', (b: Buffer) => {
      got += b.length
      // File is meanwhile larger than recorded: abort instead of reading on endlessly
      if (got > size) return child.kill('SIGTERM')
      onProgress?.(got)
    })
    // Done only when the process has exited AND the file is written (order of both events arbitrary)
    let code: number | null | undefined
    let written = false
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (ok && existsSync(part) && statSync(part).size === size) {
        renameSync(part, dest)
        return resolve(dest)
      }
      rmSync(part, { force: true })
      resolve(null)
    }
    const check = () => {
      if (code !== undefined && written) finish(code === 0)
    }
    child.on('error', () => {
      out.destroy()
      finish(false)
    })
    child.on('close', (c) => {
      code = c
      check()
    })
    out.on('close', () => {
      written = true
      check()
    })
    out.on('error', () => finish(false))
  })
}

/** Beginning of a text file directly from the target (without fetching the whole file) */
export async function remoteTextHead(url: string, maxBytes = 4000): Promise<string | null> {
  const f = recorded().get(url)
  const target = parseRemoteUrl(url)
  if (!f || !target || f.kind !== 'text') return null
  const local = cachedCopy(url, f.size)
  if (local) return null // Caller reads the copy
  const r = await runRemoteScript({ kind: 'ssh', host: target.host }, `p=${shq(target.path)}; [ -f "$p" ] && [ ! -L "$p" ] && head -c ${maxBytes} -- "$p"`, { timeoutMs: 15_000 })
  return r?.code === 0 ? r.stdout : null
}

/** Copy, if already fetched (for text preview from the cache) */
export function remoteCachedPath(url: string): string | null {
  const f = recorded().get(url)
  return f ? cachedCopy(url, f.size) : null
}
