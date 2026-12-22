// Ergebnis-Dateien von Läufen auf einem SSH-Ziel. Die Dateien bleiben am Ziel; verzeichnet werden sie als
// ssh://<host><absoluter Pfad> (nie mit einem gleichnamigen Pfad auf diesem Mac zu verwechseln).
// Vorschauen holt der vorhandene Kanal (ssh) in einen Zwischenspeicher im Datenordner – kleine Dateien von selbst,
// große erst auf Klick. Zugriff nur auf Dateien, die ein Chat von genau diesem Ziel verzeichnet hat.
// Docker braucht das nicht: der Arbeitsordner ist per Bind-Mount derselbe Pfad auf diesem Mac.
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
/** Bis zu dieser Größe holt eine Kachel ihre Vorschau von selbst; größere erst auf Klick */
export const REMOTE_PREVIEW_MAX = 8 * 1024 * 1024
/** Obergrenze für das Holen auf Klick */
export const REMOTE_FETCH_MAX = 2 * 1024 * 1024 * 1024
const LIST_MAX = 2000
/** Build-Nebenprodukte schon am Ziel aussortieren, damit sie LIST_MAX nicht aufbrauchen (genau prüft danach isBuildOutput) */
const SKIP_BUILD = `awk '{ l = tolower($0) } l !~ /\\/build\\/(intermediates|generated)\\// && (l !~ /\\/(build|dist|target)\\// || l ~ /\\.(${BUILD_RESULT_EXT.join('|')})$/)'`

export function remoteUrl(host: string, path: string): string {
  return `${REMOTE_PREFIX}${host}${path.startsWith('/') ? '' : '/'}${path}`
}

/** ssh://host/pfad → Host und Pfad am Ziel; null bei allem anderen */
export function parseRemoteUrl(url: string): { host: string; path: string } | null {
  if (!url.startsWith(REMOTE_PREFIX)) return null
  const rest = url.slice(REMOTE_PREFIX.length)
  const i = rest.indexOf('/')
  if (i <= 0) return null
  const host = rest.slice(0, i)
  const path = rest.slice(i)
  // Nur Hosts, wie sie im Arbeitsort stehen (Alias, Name, user@host) – nie mit „-“ vorn (wäre eine ssh-Option) –
  // und keine Pfadtricks
  if (!HOST_RE.test(host) || path.split('/').includes('..')) return null
  return { host, path }
}

const markerOf = (threadId: string) => `"\${TMPDIR:-/tmp}"/leitstand-mark-${threadId.replace(/[^A-Za-z0-9_-]/g, '')}`

/** Vor dem Lauf: Markierung am Ziel – danach zählen Dateien, die neuer sind */
export async function remoteMark(t: RemoteTarget, threadId: string): Promise<boolean> {
  const r = await runRemoteScript(t, `touch ${markerOf(threadId)}`, { timeoutMs: 10_000 })
  return r?.code === 0
}

/** Ausgabe des Sammelskripts: erste Zeile git=0|1, dann „Größe<TAB>Pfad“ (relativ mit ./ oder absolut bei gemeldeten) */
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
 * Nach dem Lauf: neue oder geänderte Dateien seit der Markierung (ohne versteckte Ordner und node_modules) plus gemeldete
 * Pfade im Arbeitsordner, gefiltert wie lokal. Die Markierung wird danach entfernt.
 */
export async function remoteCollect(t: RemoteTarget, root: string, threadId: string, reported: string[], exclude: Set<string>, opts: { scan?: boolean } = {}): Promise<ResultFile[]> {
  const m = markerOf(threadId)
  // scan: false – ein anderer Lauf arbeitete im selben Ordner; dann zählen nur gemeldete Dateien (Markierung trotzdem weg)
  const scan = opts.scan !== false
  const script = [
    `m=${m}`,
    `cd ${shq(root)} || exit 3`,
    `if [ -e .git ]; then echo git=1; else echo git=0; fi`,
    `if ${scan ? 'true' : 'false'} && [ -f "$m" ]; then find . \\( -type d \\( ${PRUNE_PATTERNS.map((p) => `-name '${p}'`).join(' -o ')} \\) \\) -prune -o -type f -newer "$m" -print 2>/dev/null | ${SKIP_BUILD} | head -n ${LIST_MAX} | while IFS= read -r f; do s=$(wc -c < "$f" 2>/dev/null | tr -d ' '); [ -n "$s" ] && printf '%s\\t%s\\n' "$s" "$f"; done; fi`,
    // Gemeldete Pfade (stdin, je Zeile einer): nur echte Dateien, keine Links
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
    // Nur im Arbeitsordner (gemeldete Pfade außerhalb bleiben draußen)
    if (!abs.startsWith(base + '/') || abs.split('/').includes('..')) continue
    const rel = abs.slice(base.length + 1)
    const url = remoteUrl(t.host, abs)
    // „./“ heißt: vom Vergleich gefunden, nicht von der Harness gemeldet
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
// Zugriff aus der Oberfläche

const CACHE_MS = 3000
let recordedCache: { at: number; files: Map<string, ResultFile> } | null = null

/** Alle verzeichneten SSH-Ergebnisse (Url → Datei) */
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

/** Ablage der Kopie: je Url ein Ordner, darin die Datei unter ihrem Namen (Quick Look und Finder brauchen die Endung) */
function cachePathOf(url: string): string {
  const name = url.split('/').pop() || 'datei'
  return join(remoteCacheDir(), createHash('sha1').update(url).digest('hex').slice(0, 16), name)
}

function cachedCopy(url: string, size: number): string | null {
  const p = cachePathOf(url)
  try {
    const st = statSync(p)
    if (st.size !== size) return null
    // Benutzt: Zugriffszeit für das Aufräumen; mtime bleibt (Schlüssel des Vorschaubild-Caches)
    utimesSync(p, new Date(), st.mtime)
    return p
  } catch {
    return null
  }
}

/** Grenzen des Zwischenspeichers: älteste Kopien zuerst weg, Ältere als maxAgeDays immer */
export const REMOTE_CACHE_LIMITS = { maxBytes: 2 * 1024 ** 3, maxAgeDays: 14 }
const CACHE_ENTRY_RE = /^[0-9a-f]{16}$/

/**
 * Räumt nur den eigenen Ordner remote-files auf (Unterordner mit 16 Hex-Zeichen, darin die Kopie). Läuft gerade eine
 * Übertragung, bleibt ihr Ordner stehen. Liefert, wie viele Kopien entfernt wurden.
 */
export function pruneRemoteCache(limits = REMOTE_CACHE_LIMITS, dir = remoteCacheDir(), now = Date.now()): number {
  let entries: { dir: string; size: number; used: number; busy: boolean }[] = []
  try {
    for (const name of readdirSync(dir)) {
      if (!CACHE_ENTRY_RE.test(name)) continue
      const d = join(dir, name)
      // Nur echte Ordner (kein Link nach draußen)
      if (!lstatSync(d).isDirectory()) continue
      let size = 0
      let used = 0
      let busy = false
      for (const f of readdirSync(d)) {
        const st = lstatSync(join(d, f))
        if (!st.isFile()) continue
        size += st.size
        used = Math.max(used, st.atimeMs, st.mtimeMs)
        // Halbe Datei einer laufenden Übertragung (jünger als eine Stunde) nicht anfassen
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
      /* nächstes Mal */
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
// Höchstens so viele Übertragungen gleichzeitig (sshd verwirft ab MaxStartups neue Verbindungen)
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
 * Lokale Kopie einer verzeichneten Datei (holt sie bei Bedarf über ssh). max: größer wird nicht geholt (null).
 * Gleichzeitige Anfragen für dieselbe Datei teilen sich einen Transfer.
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
  // Fortschritt an die Oberfläche, höchstens alle 250 ms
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

/** Holt eine Datei über den Kanal (ssh bzw. docker exec) nach dest; nur reguläre Dateien, Größe muss stimmen */
export function fetchRemoteFile(t: RemoteTarget, remotePath: string, dest: string, size: number, onProgress?: (received: number) => void): Promise<string | null> {
  mkdirSync(join(dest, '..'), { recursive: true })
  const part = `${dest}.part`
  // Kein Link, nur reguläre Datei – sonst nichts senden
  const { cmd, args } = scriptCommand(t, `p=${shq(remotePath)}; [ -f "$p" ] && [ ! -L "$p" ] && exec cat -- "$p"; exit 4`)
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: { ...process.env, PATH: childPathEnv() }, stdio: ['ignore', 'pipe', 'ignore'] })
    const out = createWriteStream(part)
    // Großzügig: 1 MB/s plus Verbindungsaufbau
    const timer = setTimeout(() => child.kill('SIGTERM'), 20_000 + Math.ceil(size / (1024 * 1024)) * 1000)
    child.stdout.pipe(out)
    let got = 0
    child.stdout.on('data', (b: Buffer) => {
      got += b.length
      // Datei ist inzwischen größer als verzeichnet: abbrechen statt endlos weiterzulesen
      if (got > size) return child.kill('SIGTERM')
      onProgress?.(got)
    })
    // Fertig erst, wenn der Prozess beendet UND die Datei geschrieben ist (Reihenfolge beider Ereignisse beliebig)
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

/** Anfang einer Textdatei direkt vom Ziel (ohne die ganze Datei zu holen) */
export async function remoteTextHead(url: string, maxBytes = 4000): Promise<string | null> {
  const f = recorded().get(url)
  const target = parseRemoteUrl(url)
  if (!f || !target || f.kind !== 'text') return null
  const local = cachedCopy(url, f.size)
  if (local) return null // Aufrufer liest die Kopie
  const r = await runRemoteScript({ kind: 'ssh', host: target.host }, `p=${shq(target.path)}; [ -f "$p" ] && [ ! -L "$p" ] && head -c ${maxBytes} -- "$p"`, { timeoutMs: 15_000 })
  return r?.code === 0 ? r.stdout : null
}

/** Kopie, falls schon geholt (für Text-Vorschau aus dem Zwischenspeicher) */
export function remoteCachedPath(url: string): string | null {
  const f = recorded().get(url)
  return f ? cachedCopy(url, f.size) : null
}
