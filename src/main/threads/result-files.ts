// Ergebnis-Dateien im Chat: Schnappschuss des Arbeitsordners zu Beginn eines Laufs, am Ende die neuen bzw. geänderten
// Dateien (dazu, was die Harness als geändert meldet oder ausdrücklich anhängt) als Nachricht „result_files“. Dateien
// bleiben, wo sie sind – der Chat verweist nur darauf. Vorschaubilder: Bilder direkt,
// anderes über macOS Quick Look (qlmanage), sonst Symbol.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ResultFileEntry, ResultFileInfo } from '@shared/api/files'
import type { Message } from '@shared/types'
import { emitUi } from '../bus'
import { REMOTE_PREFIX, remoteCacheDir } from './remote-result-files'
import { getCtx, getRepo } from '../context'
import { changedSince, isBuildOutput, isLocal, isOpenable, isResultCandidate, kindOf, pathsInText, showAsResult, type ResultFile, type ResultFilesMeta, type Snapshot } from '@shared/result-files'
import { t as tr } from '@shared/i18n'

/** Grenzen, damit ein riesiger Ordner (Home, Laufwerk) den Lauf nicht aufhält */
const SNAPSHOT_MAX_ENTRIES = 40_000
const SNAPSHOT_MAX_DEPTH = 8
const SNAPSHOT_MAX_MS = 2500
/** Höchstens so viele Dateien je Lauf als Kacheln; darüber hinaus wird nichts verzeichnet */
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
        // Ausgeschlossene Ordner gar nicht erst betreten (Prüfung über einen Platzhalter-Dateinamen)
        if (!isResultCandidate(join(rel, 'x')) || isBuildOutput(join(rel, 'x.png'))) continue
        if (!(await walk(abs, depth + 1))) return false
      } else if (st.isFile() && isResultCandidate(rel) && !isBuildOutput(rel)) snap[rel] = { mtime: Math.round(st.mtimeMs), size: st.size }
    }
    return true
  }
  // Zu groß oder zu langsam: lieber keine Kacheln als ein halber Vergleich, der alles als neu meldet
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

/** Absoluter Pfad aus einer Angabe der Harness (relativ zum Arbeitsordner, ~ für den Benutzerordner) */
export function resolveFor(root: string | null, p: string): string {
  const t = p.trim()
  if (t === '~' || t.startsWith('~/')) return join(homedir(), t.slice(1))
  if (isAbsolute(t)) return resolve(t)
  return resolve(root ?? homedir(), t)
}

/**
 * Ergebnis eines Laufs: neue oder geänderte Dateien seit dem Schnappschuss plus von der Harness gemeldete Pfade, gefiltert
 * (Abhängigkeiten, Temp, Build-Nebenprodukte, in Git-Projekten nur Nicht-Quelltext), ohne die schon angehängten.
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
    // Gemeldete Dateien außerhalb des Arbeitsordners zählen auch – aber nur auf Schreibtisch/Downloads (mayRecord)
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

/** Ausdrücklich angehängte Dateien (Werkzeug result_attach): müssen existieren; Ordner werden abgelehnt */
export function attachFiles(root: string | null, paths: string[]): { files: ResultFile[]; missing: string[] } {
  const files: ResultFile[] = []
  const missing: string[] = []
  for (const p of paths.slice(0, RESULT_FILES_MAX)) {
    const abs = resolveFor(root, p)
    // Keine versteckten Dateien (~/.ssh, .env), keine Symlinks, nichts in Bundles – angehängt heißt in der Oberfläche lesbar
    const f = mayRecord(abs) ? fileOf(abs) : null
    if (f) files.push(f)
    else missing.push(p)
  }
  return { files, missing }
}

// ---------------------------------------------------------------------------------------------
// Zugriff aus der Oberfläche: nur auf Dateien, die ein Chat als Ergebnis kennt oder die in einem Projekt-/Chat-Ordner liegen

function realOr(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

// Wurzeln und verzeichnete Ergebnisse kurz zwischenspeichern: eine Kachelreihe fragt je Datei nach (sonst je Aufruf alle
// Projekte, Threads und Ergebnis-Nachrichten aus der DB)
const ACCESS_CACHE_MS = 3000
let accessCache: { at: number; roots: string[]; recorded: Set<string> } | null = null

function accessState(): { roots: string[]; recorded: Set<string> } {
  if (accessCache && Date.now() - accessCache.at < ACCESS_CACHE_MS) return accessCache
  const repo = getRepo()
  const roots = new Set<string>()
  // Lokale und Docker-Projekte (Bind-Mount: derselbe Pfad auf diesem Mac); SSH-Pfade liegen auf einem anderen Rechner
  for (const p of repo.listProjects(true)) {
    // Docker nur mit echtem Ordner hier, nie / oder das ganze Home (falsch eingebundener Container)
    const here = isLocal(p.location) || (!!p.location?.startsWith('docker:') && !!p.path && dockerRootOk(p.path))
    if (p.path && here) roots.add(realOr(p.path))
    for (const t of repo.listThreads(p.id)) if (t.worktreePath && here) roots.add(realOr(t.worktreePath))
  }
  // Kopien von SSH-Ergebnissen (nur verzeichnete werden geholt)
  roots.add(realOr(remoteCacheDir()))
  const recorded = new Set(repo.listMessagesByKind('result_files').flatMap((m) => ((m.meta as unknown as ResultFilesMeta).files ?? []).map((f) => f.path)))
  accessCache = { at: Date.now(), roots: [...roots], recorded }
  return accessCache
}

/** Docker-Projektordner als Zugriffswurzel: muss hier existieren und darf weder / noch das Home oder ein Ordner darüber sein */
function dockerRootOk(path: string): boolean {
  const real = realOr(path)
  if (!existsSync(real)) return false
  const home = realOr(homedir()) + sep
  return !home.startsWith(real.endsWith(sep) ? real : real + sep)
}

/** Außerhalb der Projekt-/Chat-Ordner nur diese üblichen Ablageorte (Export auf den Schreibtisch, Downloads) */
function outsideAllowed(real: string): boolean {
  return ['Desktop', 'Downloads'].map((d) => realOr(join(homedir(), d))).some((r) => real.startsWith(r + sep))
}

/** Ergebnis darf verzeichnet werden: unter einer Wurzel oder auf Schreibtisch/Downloads, nichts Verstecktes, kein Symlink */
function mayRecord(abs: string): boolean {
  const real = realOr(abs)
  if (BUNDLE.test(real) || isSymlink(abs)) return false
  const root = accessState().roots.find((r) => real === r || real.startsWith(r.endsWith(sep) ? r : r + sep))
  return root ? !hasHiddenPart(relative(root, real)) : outsideAllowed(real) && !hasHiddenPart(real)
}

/** Versteckte Ordner/Dateien (~/.ssh, .env …) sind nie Ergebnisse; Alrauns eigene Ablage .leitstand ausgenommen */
function hasHiddenPart(rel: string): boolean {
  return rel.split(sep).some((part) => part.startsWith('.') && part !== '.leitstand' && part !== '..')
}

/** Bundles (.app usw.) sind Ordner – Ordner lehnt fileOf ohnehin ab; zusätzlich nie etwas in einem Bundle */
const BUNDLE = /\.(app|bundle|framework|plugin|kext|pkg|mpkg|prefPane|appex|xpc)(\/|$)/i

/**
 * Zugriff der Oberfläche (Vorschau, Im Finder zeigen, Kopieren): nur echte Dateien, deren aufgelöster Pfad (Symlinks
 * aufgelöst) unter einem Projekt-, Worktree- oder Chat-Ordner liegt oder die ein Chat als Ergebnis verzeichnet hat.
 */
export function mayAccess(path: string): boolean {
  if (!isAbsolute(path)) return false
  const abs = resolve(path)
  const real = realOr(abs)
  if (BUNDLE.test(real)) return false
  const { roots, recorded } = accessState()
  const root = roots.find((r) => real === r || real.startsWith(r.endsWith(sep) ? r : r + sep))
  if (root) return !hasHiddenPart(relative(root, real))
  // verzeichnet (macOS: /tmp ↔ /private/tmp), keine Datei als Symlink und nichts Verstecktes auf dem Weg
  return (recorded.has(abs) || recorded.has(real)) && !isSymlink(abs) && !hasHiddenPart(real)
}

function isSymlink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink()
  } catch {
    return false
  }
}

/** Der Pfad, der wirklich geöffnet/gezeigt wird: Symlinks aufgelöst, damit Endungsprüfung und Öffnen dieselbe Datei meinen */
export function realTarget(path: string): string | null {
  if (!mayAccess(path)) return null
  const real = realOr(resolve(path))
  return fileOf(real) ? real : null
}

/** Nach dem Verzeichnen neuer Ergebnisse gilt der Zugriff sofort */
export function forgetAccessCache(): void {
  accessCache = null
}

export function requireAccess(path: string): string {
  if (!mayAccess(path)) throw new Error(tr('The chat has no access to this file'))
  return resolve(path)
}

/** „Öffnen“: Endung des aufgelösten Ziels zählt (bild.png → start.command wird abgelehnt) */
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

/** Bilder, die das Fenster selbst anzeigen kann (im <img> laufen auch in SVG keine Skripte) */
const WEB_IMAGES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.avif': 'image/avif' }
/** Bis zu dieser Größe geht ein nicht verkleinerbares Bild unverändert ans Fenster */
export const RAW_IMAGE_MAX = 10 * 1024 * 1024

/** Gedrehtes Foto (EXIF-Ausrichtung ≠ 1)? Das Fenster dreht es selbst richtig, beim Verkleinern ginge die Angabe verloren. */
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

/** Verkleinert PNG/JPEG auf höchstens size Pixel Kantenlänge (PNG-Bytes); null = nicht lesbar */
export type ShrinkImage = (path: string, size: number) => Buffer | null

/**
 * Vorschaubild als data-URL. PNG und JPEG verkleinert Alraune selbst (shrink), andere Web-Bilder gehen unverändert ans
 * Fenster; nur der Rest (PDF, Video, HEIC …) braucht Quick Look. Zwischengespeichert nach Pfad, Größe und Änderungszeit.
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

/** Anfang einer Textdatei (Vorschau); Markdown deutlich länger, weil die Vorschau es gerendert als Ganzes zeigt */
export function textHead(path: string, maxBytes?: number): string | null {
  const abs = requireAccess(path)
  const f = fileOf(abs)
  if (!f || f.kind !== 'text') return null
  const buf = readFileSync(abs).subarray(0, maxBytes ?? (/\.(md|markdown)$/i.test(abs) ? 256 * 1024 : 4000))
  return buf.toString('utf8')
}

/** Kopie in einen Ordner; vorhandene Namen bekommen „ (2)“ usw. */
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

/** Werkzeug result_attach: Dateien als Ergebnis an den Chat hängen (Verweis, die Datei bleibt, wo sie ist) */
export function attachToThread(threadId: string, paths: string[], note?: string): { files: ResultFile[]; missing: string[] } {
  const repo = getRepo()
  const t = repo.getThread(threadId)
  if (!t) throw new Error(tr('Thread not found'))
  const root = t.worktreePath ?? repo.getProject(t.projectId)?.path ?? null
  const res = attachFiles(root, paths)
  if (res.files.length) {
    const m = repo.addMessage({ projectId: t.projectId, threadId, role: 'thread', kind: 'result_files', content: (note ?? '').slice(0, 500), meta: { ...resultFilesMeta(res.files, root), attached: true } })
    forgetAccessCache()
    emitUi({ type: 'message.created', projectId: m.projectId, threadId: m.threadId, message: m })
  }
  return res
}

// ---------------------------------------------------------------------------------------------
// Sammlungen (Chat, Projekt) und nachträgliche Kacheln für ältere Antworten

function entriesOf(messages: Message[]): ResultFileEntry[] {
  const seen = new Set<string>()
  const out: ResultFileEntry[] = []
  for (const m of messages) {
    const meta = m.meta as unknown as ResultFilesMeta
    for (const f of meta.files ?? []) {
      if (seen.has(f.path)) continue
      seen.add(f.path)
      // SSH-Ergebnisse liegen am Ziel: gelten als vorhanden (die Vorschau holt der Kanal), lokale werden geprüft
      if (f.path.startsWith(REMOTE_PREFIX)) {
        out.push({ ...f, threadId: m.threadId, root: meta.root ?? null, exists: true })
        continue
      }
      const now = mayAccess(f.path) ? fileOf(f.path) : null
      out.push({ ...f, size: now?.size ?? f.size, mtime: now?.mtime ?? f.mtime, threadId: m.threadId, root: meta.root ?? null, exists: !!now })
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
 * Ältere Antworten (vor den Kacheln): im Text genannte Dateien, die es im Arbeitsordner gibt. Nur gelesen – nichts wird
 * gespeichert, verschoben oder gelöscht. Antworten, auf die schon eine Kachel-Nachricht folgt, bleiben außen vor.
 */
export function filesInText(threadId: string): { messageId: string; files: ResultFile[] }[] {
  const repo = getRepo()
  const t = repo.getThread(threadId)
  if (!t) return []
  const root = t.worktreePath ?? repo.getProject(t.projectId)?.path ?? null
  const msgs = repo.listMessages(t.projectId, threadId, 5000)
  const known = new Set(msgs.filter((m) => m.kind === 'result_files').flatMap((m) => ((m.meta as unknown as ResultFilesMeta).files ?? []).map((f) => f.path)))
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
