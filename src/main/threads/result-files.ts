// Result files in the chat: snapshot of the work folder at the start of a run, at the end the new or changed
// files (plus what the harness reports as changed or explicitly attaches) as a "result_files" message. Files
// stay where they are – the chat only references them. Thumbnails: images directly,
// others via macOS Quick Look (qlmanage), otherwise an icon.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { constants, copyFile, lstat, readdir, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ResultFileEntry, ResultFileInfo } from '@shared/api/files'
import { INBOX_PROJECT_ID, type Message } from '@shared/types'
import { storedPath } from '../attachment-store'
import { emitUi } from '../bus'
import { REMOTE_PREFIX, remoteCacheDir } from './remote-result-files'
import { getCtx, getRepo } from '../context'
import { changedSince, isBuildOutput, isLocal, isMedia, isOpenable, isResultCandidate, kindOf, pathsInText, pathsOf, showAsResult, type ResultFile, type ResultFilesMeta, type Snapshot } from '@shared/result-files'
import { t as tr } from '@shared/i18n'

/** Limits so a huge folder (home, drive) doesn't hold up the run */
const SNAPSHOT_MAX_ENTRIES = 40_000
const SNAPSHOT_MAX_DEPTH = 8
const SNAPSHOT_MAX_MS = 2500
/** At most this many files per run as tiles; beyond that nothing is recorded */
export const RESULT_FILES_MAX = 200

export async function takeSnapshot(root: string): Promise<Snapshot | null> {
  const started = Date.now()
  const snap: Snapshot = {}
  let count = 0
  const walk = async (dir: string, depth: number): Promise<boolean> => {
    if (depth > SNAPSHOT_MAX_DEPTH) return true
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      return true
    }
    for (const name of names) {
      if (++count > SNAPSHOT_MAX_ENTRIES || Date.now() - started > SNAPSHOT_MAX_MS) return false
      const abs = join(dir, name)
      const rel = relative(root, abs)
      let st
      try {
        st = await lstat(abs)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) {
        // Don't even enter excluded folders (check via a placeholder file name)
        if (!isResultCandidate(join(rel, 'x')) || isBuildOutput(join(rel, 'x.png'))) continue
        if (!(await walk(abs, depth + 1))) return false
      } else if (st.isFile() && isResultCandidate(rel) && !isBuildOutput(rel)) snap[rel] = { mtime: Math.round(st.mtimeMs), size: st.size }
    }
    return true
  }
  // Too large or too slow: rather no tiles than a half comparison that reports everything as new
  return (await walk(root, 0)) ? snap : null
}

function isGitRepo(dir: string): boolean {
  let d = resolve(dir)
  for (let i = 0; i < 40; i++) {
    if (existsSync(join(d, '.git'))) return true
    const up = dirname(d)
    if (up === d) return false
    d = up
  }
  return false
}

function fileOf(path: string): ResultFile | null {
  try {
    const st = statSync(path)
    if (!st.isFile()) return null
    return { path, kind: kindOf(path), size: st.size, mtime: Math.round(st.mtimeMs) }
  } catch {
    return null
  }
}

/** Absolute path from a harness specification (relative to the work folder, ~ for the home folder) */
export function resolveFor(root: string | null, p: string): string {
  const t = p.trim()
  if (t === '~' || t.startsWith('~/')) return join(homedir(), t.slice(1))
  if (isAbsolute(t)) return resolve(t)
  return resolve(root ?? homedir(), t)
}

/**
 * Result of a run: new or changed files since the snapshot plus paths reported by the harness, filtered
 * (dependencies, temp, build byproducts, in git projects only non-source), without the already attached ones.
 */
export async function collectResultFiles(root: string, before: Snapshot | null, reported: string[], exclude: Set<string>): Promise<ResultFile[]> {
  const git = isGitRepo(root)
  const paths = new Set<string>()
  if (before) {
    const after = await takeSnapshot(root)
    if (after) for (const rel of changedSince(before, after)) paths.add(join(root, rel))
  }
  for (const p of reported) {
    const abs = resolveFor(root, p)
    const rel = relative(root, abs)
    // Reported files outside the work folder count too – but only on Desktop/Downloads (mayRecord)
    if ((!rel.startsWith('..') ? isResultCandidate(rel) : isResultCandidate(basename(abs))) && mayRecord(abs)) paths.add(abs)
  }
  const out: ResultFile[] = []
  for (const p of [...paths].sort()) {
    if (exclude.has(p) || !showAsResult(p, git)) continue
    const f = fileOf(p)
    if (f) out.push(f)
    if (out.length >= RESULT_FILES_MAX) break
  }
  return out
}

export function resultFilesMeta(files: ResultFile[], root: string | null): ResultFilesMeta {
  return { files, root, device: getCtx().deviceName }
}

/** Explicitly attached files (tool result_attach): must exist; folders are rejected */
export function attachFiles(root: string | null, paths: string[]): { files: ResultFile[]; missing: string[] } {
  const files: ResultFile[] = []
  const missing: string[] = []
  for (const p of paths.slice(0, RESULT_FILES_MAX)) {
    const abs = resolveFor(root, p)
    // No hidden files (~/.ssh, .env), no symlinks, nothing inside bundles – attached means readable in the UI
    const f = mayRecord(abs) || isTempMedia(abs) ? fileOf(abs) : null
    if (f) files.push(f)
    else missing.push(p)
  }
  return { files, missing }
}

// ---------------------------------------------------------------------------------------------
// Access from the UI: only to files a chat knows as a result or that are in a project/chat folder

function realOr(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

// Briefly cache roots and recorded results: a row of tiles asks per file (otherwise all
// projects, threads and result messages from the DB per call)
const ACCESS_CACHE_MS = 3000
let accessCache: { at: number; roots: string[]; recorded: Set<string> } | null = null

function accessState(): { roots: string[]; recorded: Set<string> } {
  if (accessCache && Date.now() - accessCache.at < ACCESS_CACHE_MS) return accessCache
  const repo = getRepo()
  const roots = new Set<string>()
  // Local and Docker projects (bind mount: the same path on this Mac); SSH paths are on another machine
  for (const p of repo.listProjects(true)) {
    // Docker only with a real folder here, never / or the whole home (incorrectly mounted container)
    const here = isLocal(p.location) || (!!p.location?.startsWith('docker:') && !!p.path && dockerRootOk(p.path))
    if (p.path && here) roots.add(realOr(p.path))
    for (const t of repo.listThreads(p.id)) if (t.worktreePath && here) roots.add(realOr(t.worktreePath))
  }
  // Copies of SSH results (only recorded ones are fetched)
  roots.add(realOr(remoteCacheDir()))
  const recorded = new Set(repo.listMessagesByKind('result_files').flatMap((m) => ((m.meta as unknown as ResultFilesMeta).files ?? []).map((f) => f.path)))
  accessCache = { at: Date.now(), roots: [...roots], recorded }
  return accessCache
}

/** Docker project folder as access root: must exist here and must be neither / nor home nor a folder above it */
function dockerRootOk(path: string): boolean {
  const real = realOr(path)
  if (!existsSync(real)) return false
  const home = realOr(homedir()) + sep
  return !home.startsWith(real.endsWith(sep) ? real : real + sep)
}

/** Outside the project/chat folders only these common storage locations (export to Desktop, Downloads) */
function outsideAllowed(real: string): boolean {
  return ['Desktop', 'Downloads'].map((d) => realOr(join(homedir(), d))).some((r) => real.startsWith(r + sep))
}

/** Result may be recorded: under a root or on Desktop/Downloads, nothing hidden, no symlink */
function mayRecord(abs: string): boolean {
  const real = realOr(abs)
  if (BUNDLE.test(real) || isSymlink(abs)) return false
  const root = accessState().roots.find((r) => real === r || real.startsWith(r.endsWith(sep) ? r : r + sep))
  return root ? !hasHiddenPart(relative(root, real)) : outsideAllowed(real) && !hasHiddenPart(real)
}

/**
 * Images and videos may also come from the system's temp folder: recordings and renderings usually end up there, and
 * attaching copies them anyway (keepMedia).
 */
function isTempMedia(abs: string): boolean {
  if (!isMedia({ kind: kindOf(abs) }) || isSymlink(abs)) return false
  const real = realOr(abs)
  const root = [tmpdir(), '/tmp'].map(realOr).find((r) => real.startsWith(r + sep))
  // Never via the temp folder into a project's hidden folders or the app's own data
  return !!root && !BUNDLE.test(real) && !hasHiddenPart(relative(root, real)) && !real.startsWith(realOr(getCtx().dataDir) + sep) && !accessState().roots.some((r) => real.startsWith(r + sep))
}

/** Hidden folders/files (~/.ssh, .env …) are never results; except Alraune's own storage .leitstand */
function hasHiddenPart(rel: string): boolean {
  return rel.split(sep).some((part) => part.startsWith('.') && part !== '.leitstand' && part !== '..')
}

/** Bundles (.app etc.) are folders – fileOf rejects folders anyway; additionally never anything inside a bundle */
const BUNDLE = /\.(app|bundle|framework|plugin|kext|pkg|mpkg|prefPane|appex|xpc)(\/|$)/i

/**
 * UI access (preview, Show in Finder, copy): only real files whose resolved path (symlinks
 * resolved) is under a project, worktree or chat folder or that a chat recorded as a result.
 */
export function mayAccess(path: string): boolean {
  if (!isAbsolute(path)) return false
  const abs = resolve(path)
  const real = realOr(abs)
  if (BUNDLE.test(real)) return false
  const { roots, recorded } = accessState()
  const root = roots.find((r) => real === r || real.startsWith(r.endsWith(sep) ? r : r + sep))
  if (root) return !hasHiddenPart(relative(root, real))
  // Copies of attached images and videos; the data folder itself may lie in a hidden folder (Linux: ~/.config)
  const kept = realOr(join(getCtx().dataDir, 'attachments'))
  if (recorded.has(abs) && real.startsWith(kept + sep)) return !isSymlink(abs) && !hasHiddenPart(relative(kept, real))
  // recorded (macOS: /tmp ↔ /private/tmp), no file as a symlink and nothing hidden along the way
  return (recorded.has(abs) || recorded.has(real)) && !isSymlink(abs) && !hasHiddenPart(real)
}

function isSymlink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink()
  } catch {
    return false
  }
}

/** The path that is actually opened/shown: symlinks resolved so extension check and opening mean the same file */
export function realTarget(path: string): string | null {
  if (!mayAccess(path)) return null
  const real = realOr(resolve(path))
  return fileOf(real) ? real : null
}

/** After recording new results, access applies immediately */
export function forgetAccessCache(): void {
  accessCache = null
}

export function requireAccess(path: string): string {
  if (!mayAccess(path)) throw new Error(tr('The chat has no access to this file'))
  return resolve(path)
}

/** "Open": the extension of the resolved target counts (bild.png → start.command is rejected) */
export function openTarget(path: string): string | null {
  const real = realTarget(path)
  return real && isOpenable(real) && isOpenable(path) ? real : null
}

export function fileInfos(paths: string[], root: string | null): ResultFileInfo[] {
  return paths.slice(0, 400).map((p) => {
    const abs = resolveFor(root, p)
    const f = mayAccess(abs) ? fileOf(abs) : null
    return { path: abs, exists: !!f, kind: kindOf(abs), size: f?.size ?? 0, mtime: f?.mtime ?? 0 }
  })
}

/** Images the window can display itself (inside <img> no scripts run, even in SVG) */
const WEB_IMAGES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.avif': 'image/avif' }
/** Up to this size an image that can't be shrunk goes to the window unchanged */
export const RAW_IMAGE_MAX = 10 * 1024 * 1024

/** Rotated photo (EXIF orientation ≠ 1)? The window rotates it correctly itself; shrinking would lose the information. */
export function isRotatedJpeg(bytes: Buffer): boolean {
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return false
  for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda; ) {
    const end = at + 2 + bytes.readUInt16BE(at + 2)
    if (bytes[at + 1] === 0xe1 && bytes.toString('latin1', at + 4, at + 10) === 'Exif\0\0') {
      const tiff = bytes.subarray(at + 10, end)
      if (tiff.length < 10) return false
      const le = tiff.toString('latin1', 0, 2) === 'II'
      const u16 = (o: number) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o))
      const ifd = le ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4)
      const count = ifd + 2 <= tiff.length ? u16(ifd) : 0
      for (let i = 0; i < count && ifd + 2 + i * 12 + 12 <= tiff.length; i++) {
        const entry = ifd + 2 + i * 12
        if (u16(entry) === 0x0112) return u16(entry + 8) > 1
      }
      return false
    }
    at = end
  }
  return false
}

/** Shrinks PNG/JPEG to at most size pixels edge length (PNG bytes); null = not readable */
export type ShrinkImage = (path: string, size: number) => Buffer | null

/**
 * Thumbnail as a data URL. Alraune shrinks PNG and JPEG itself (shrink), other web images go to the window
 * unchanged; only the rest (PDF, video, HEIC …) needs Quick Look. Cached by path, size and modification time.
 */
export async function thumbnail(path: string, size = 480, shrink?: ShrinkImage): Promise<string | null> {
  const abs = requireAccess(path)
  const f = fileOf(abs)
  if (!f) return null
  const dir = join(getCtx().dataDir, 'thumbs', 'files')
  mkdirSync(dir, { recursive: true })
  const key = createHash('sha1').update(`${abs}|${f.size}|${f.mtime}|${size}`).digest('hex')
  const out = join(dir, `${key}.png`)
  if (!existsSync(out)) {
    const ext = extname(abs).toLowerCase()
    const webType = WEB_IMAGES[ext]
    if (webType) {
      const shrinkable = webType === 'image/png' || (webType === 'image/jpeg' && !isRotatedJpeg(readFileSync(abs)))
      const small = shrinkable ? shrink?.(abs, size) : null
      if (small?.length) {
        writeFileSync(out, small)
        return `data:image/png;base64,${small.toString('base64')}`
      }
      if (f.size > 0 && f.size <= RAW_IMAGE_MAX) return `data:${webType};base64,${readFileSync(abs).toString('base64')}`
    }
    if (process.platform !== 'darwin') return null
    const tmp = join(dir, `tmp-${key}`)
    mkdirSync(tmp, { recursive: true })
    const ok = await new Promise<boolean>((done) => execFile('qlmanage', ['-t', '-s', String(size), '-o', tmp, abs], { timeout: 15_000 }, (err) => done(!err)))
    const made = join(tmp, `${basename(abs)}.png`)
    try {
      if (!ok || !existsSync(made)) return null
      copyFileSync(made, out)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
  return `data:image/png;base64,${readFileSync(out).toString('base64')}`
}

/** Beginning of a text file (preview); Markdown considerably longer because the preview shows it rendered as a whole */
export function textHead(path: string, maxBytes?: number): string | null {
  const abs = requireAccess(path)
  const f = fileOf(abs)
  if (!f || f.kind !== 'text') return null
  const buf = readFileSync(abs).subarray(0, maxBytes ?? (/\.(md|markdown)$/i.test(abs) ? 256 * 1024 : 4000))
  return buf.toString('utf8')
}

/** Copy into a folder; existing names get " (2)" etc. */
export function copyInto(paths: string[], target: string): string[] {
  mkdirSync(target, { recursive: true })
  const done: string[] = []
  for (const p of paths) {
    const abs = requireAccess(p)
    if (!fileOf(abs)) continue
    const ext = extname(abs)
    const stem = basename(abs, ext)
    let dest = join(target, basename(abs))
    for (let i = 2; existsSync(dest); i++) dest = join(target, `${stem} (${i})${ext}`)
    copyFileSync(abs, dest)
    done.push(dest)
  }
  return done
}

/**
 * Keep attached images and videos as copies in the data folder: the original often lies in a thread's worktree (gone once
 * the changes are applied) or in the temp folder, and the next version overwrites it.
 */
async function keepMedia(files: ResultFile[], projectId: string): Promise<{ files: ResultFile[]; failed: string[] }> {
  const out: ResultFile[] = []
  const failed: string[] = []
  for (const f of files) {
    if (!isMedia(f)) {
      out.push(f)
      continue
    }
    const dest = storedPath(basename(f.path), projectId)
    try {
      // On APFS a clone: no extra space, even for long videos
      await copyFile(f.path, dest, constants.COPYFILE_FICLONE)
      out.push({ ...f, path: dest, source: f.path })
    } catch (err) {
      console.error('[files] Attached file not copied:', err)
      await rm(dirname(dest), { recursive: true, force: true })
      // Without a copy the original still works – except in the temp folder, which the chat may not read
      if (mayRecord(f.path)) out.push(f)
      else failed.push(f.path)
    }
  }
  return { files: out, failed }
}

function postFiles(projectId: string, threadId: string | null, role: 'thread' | 'coordinator', files: ResultFile[], root: string | null, note: string | undefined, extra: Record<string, unknown> = {}): void {
  const m = getRepo().addMessage({ projectId, threadId, role, kind: 'result_files', content: (note ?? '').slice(0, 500), meta: { ...resultFilesMeta(files, root), attached: true, ...extra } })
  forgetAccessCache()
  emitUi({ type: 'message.created', projectId: m.projectId, threadId: m.threadId, message: m })
}

/** Tool result_attach: attach files to the chat as results. Images and videos also appear in the project chat, like artifacts. */
export async function attachToThread(threadId: string, paths: string[], note?: string): Promise<{ files: ResultFile[]; missing: string[] }> {
  const repo = getRepo()
  const t = repo.getThread(threadId)
  if (!t) throw new Error(tr('Thread not found'))
  const root = t.worktreePath ?? repo.getProject(t.projectId)?.path ?? null
  const found = attachFiles(root, paths)
  const { files, failed } = await keepMedia(found.files, t.projectId)
  if (files.length) postFiles(t.projectId, threadId, 'thread', files, root, note)
  const media = files.filter(isMedia)
  // "Ohne Projekt" has no project chat
  if (media.length && t.projectId !== INBOX_PROJECT_ID) postFiles(t.projectId, null, 'thread', media, root, note, { threadId, threadTitle: t.title })
  return { files, missing: [...found.missing, ...failed] }
}

/** The same for the coordinator: files from the project folder directly into the project chat */
export async function attachToProjectChat(projectId: string, paths: string[], note?: string): Promise<{ files: ResultFile[]; missing: string[] }> {
  const root = getRepo().getProject(projectId)?.path ?? null
  const found = attachFiles(root, paths)
  const { files, failed } = await keepMedia(found.files, projectId)
  if (files.length) postFiles(projectId, null, 'coordinator', files, root, note)
  return { files, missing: [...found.missing, ...failed] }
}

/** Answer of the tool to the harness */
export function attachedText(res: { files: ResultFile[]; missing: string[] }): string {
  const parts = [res.files.length ? `${res.files.length} file(s) attached` : 'Nothing attached']
  if (res.missing.length)
    parts.push(`not attached: ${res.missing.join(', ')} (missing, hidden, a symlink or outside the allowed folders – put the file into the working folder and attach it again)`)
  return parts.join(' – ')
}

// ---------------------------------------------------------------------------------------------
// Collections (chat, project) and retroactive tiles for older answers

function entriesOf(messages: Message[]): ResultFileEntry[] {
  const seen = new Set<string>()
  const out: ResultFileEntry[] = []
  for (const m of messages) {
    const meta = m.meta as unknown as ResultFilesMeta
    // Images and videos of a thread are in the project chat too, there with the thread in meta
    const threadId = m.threadId ?? (typeof m.meta.threadId === 'string' ? m.meta.threadId : null)
    for (const f of meta.files ?? []) {
      if (seen.has(f.path)) continue
      seen.add(f.path)
      // SSH results are on the target: considered present (the channel fetches the preview), local ones are checked
      if (f.path.startsWith(REMOTE_PREFIX)) {
        out.push({ ...f, threadId, root: meta.root ?? null, exists: true })
        continue
      }
      const now = mayAccess(f.path) ? fileOf(f.path) : null
      out.push({ ...f, size: now?.size ?? f.size, mtime: now?.mtime ?? f.mtime, threadId, root: meta.root ?? null, exists: !!now })
    }
  }
  return out
}

export function filesOfThread(threadId: string): ResultFileEntry[] {
  const t = getRepo().getThread(threadId)
  if (!t) return []
  return entriesOf(getRepo().listMessagesByKind('result_files', t.projectId).filter((m) => m.threadId === threadId))
}

export function filesOfProject(projectId: string): ResultFileEntry[] {
  return entriesOf(getRepo().listMessagesByKind('result_files', projectId))
}

/**
 * Older answers (before tiles): files named in the text that exist in the work folder. Read only – nothing is
 * stored, moved or deleted. Answers already followed by a tile message are left out.
 */
export function filesInText(threadId: string): { messageId: string; files: ResultFile[] }[] {
  const repo = getRepo()
  const t = repo.getThread(threadId)
  if (!t) return []
  const root = t.worktreePath ?? repo.getProject(t.projectId)?.path ?? null
  const msgs = repo.listMessages(t.projectId, threadId, 5000)
  const known = new Set(msgs.filter((m) => m.kind === 'result_files').flatMap((m) => ((m.meta as unknown as ResultFilesMeta).files ?? []).flatMap(pathsOf)))
  const git = root ? isGitRepo(root) : false
  const out: { messageId: string; files: ResultFile[] }[] = []
  for (const m of msgs) {
    if (m.kind !== 'text' || m.role === 'user' || !m.content) continue
    const files: ResultFile[] = []
    for (const p of pathsInText(m.content)) {
      const abs = resolveFor(root, p)
      if (known.has(abs) || !showAsResult(abs, git) || !mayAccess(abs)) continue
      const f = fileOf(abs)
      if (f && !files.some((x) => x.path === f.path)) files.push(f)
      if (files.length >= RESULT_FILES_MAX) break
    }
    if (files.length) {
      files.forEach((f) => known.add(f.path))
      out.push({ messageId: m.id, files })
    }
  }
  return out
}
