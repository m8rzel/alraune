// Lese-Link auf ein einzelnes Artefakt (scope 'artifact'): HTML-Seite ohne design.json, Markdown, PDF, Bild, Textdatei.
// Designs (mit design.json) laufen weiter über link-content.ts (scope 'design').
// HTML: Mit „Skripte ausführen“ (Standard) kommt eine Seite ohne Live-Laufzeit samt Skripten in den Link (eigene
// Skriptdateien eingebettet) und läuft in der Web-Ansicht in <iframe sandbox="allow-scripts">
// (server/web/board-frame.js scriptFrame) – so wie in der Vorschau der App (Bibliotheken und Netz über https).
// Live-Seiten (Connectors, Speicher, Fragen) und Links ohne die Option: ohne Skripte – der fertig gerenderte Stand aus
// der Vorschau (RenderedPage), sonst der Quelltext ohne Skripte mit Hinweis; gezeigt in <iframe sandbox> ohne Skripte.
// Grenzen: LINK_SNAPSHOT_MAX_BYTES für die ganze Momentaufnahme; Dateien (PDF, Bild) höchstens LINK_FILE_MAX_BYTES roh.
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { LINK_FILES_SNAPSHOT_MAX_BYTES, type LinkArtifact } from '@protocol'
import type { ArtifactLinkInfo, RenderedPage } from '@shared/api/share'
import type { Repo } from '../db/repo'
import { readManifestFor } from '../runtime/manifest'
import { designDir, inlineBoardImages, inlineScripts, inside, LINK_SNAPSHOT_MAX_BYTES, type ImageBudget } from './link-content'
import { localeTag, t } from '@shared/i18n'
import { collectLinkFiles, LINK_FILE_EACH_MAX_BYTES, type FileBudget } from './link-files'

/**
 * Größte Datei (PDF, Bild), die in einen Link passt: base64 macht ein Drittel mehr, dazu kommen Titel und JSON-Rahmen.
 * 2 200 000 Byte roh ergeben knapp 2 940 000 Byte base64 – unter LINK_SNAPSHOT_MAX_BYTES.
 */
export const LINK_FILE_MAX_BYTES = 2_200_000
/** Größter erfasster Stand einer Seite aus der Vorschau (Zeichen); mehr wird abgelehnt, bevor etwas eingebettet wird */
export const RENDERED_MAX_CHARS = LINK_SNAPSHOT_MAX_BYTES
/** Eingebettete Stylesheets einer Seite zusammen (Rohbytes) */
const STYLES_TOTAL_BYTES = 512 * 1024

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml'
}
const TEXT_EXT = new Set(['.txt', '.csv', '.tsv', '.json', '.yaml', '.yml', '.xml', '.log', '.ts', '.tsx', '.js', '.jsx', '.css', '.py', '.go', '.sh', '.sql', '.toml', '.ini'])

export interface ArtifactRow {
  id: string
  project_id: string
  title: string
  kind: string
  path: string
  version: number
}

export function artifactRow(repo: Repo, id: string): ArtifactRow | null {
  return (repo.db.prepare('SELECT id, project_id, title, kind, path, version FROM artifacts WHERE id = ?').get(id) as ArtifactRow | undefined) ?? null
}

/** Hauptdatei eines Artefakts – nur innerhalb des Artefakt-Ordners (wie library-browse.ts mainFile), sonst null */
export function artifactFile(dataDir: string, path: string): string | null {
  const root = resolve(dataDir, 'artifacts')
  const f = resolve(root, path)
  return f.startsWith(root + sep) ? f : null
}

const mb = (n: number): string => (n / 1_000_000).toLocaleString(localeTag(), { maximumFractionDigits: 1 })

/** Hat die Seite Skripte (script-Elemente oder on…-Handler)? Dann zeigt nur ein erfasster Stand, was man in der App sieht. */
export function hasScripts(html: string): boolean {
  return /<script\b/i.test(html) || /\son[a-z]+\s*=/i.test(html)
}

/**
 * Skripte entfernen: script- und noscript-Elemente (noscript erschiene im Rahmen ohne Skripte doppelt), on…-Handler,
 * javascript:-Adressen und Basis-Adressen. Sicherheit hängt nicht daran (sandbox ohne allow-scripts), es spart Platz
 * und verhindert, dass die Seite im Rahmen anders aussieht als gedacht.
 */
export function stripScripts(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*\/?>/gi, '')
    .replace(/<noscript\b[\s\S]*?<\/noscript\s*>/gi, '')
    .replace(/<base\b[^>]*>/gi, '')
    .replace(/(<[^>]*?)\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '$1')
    .replace(/(\b(?:href|src|action|formaction)\s*=\s*)(["'])\s*javascript:[^"']*\2/gi, '$1$2#$2')
}

/**
 * Eigene Stylesheets (<link rel="stylesheet" href="relativ.css">) als <style> einbetten – in der Web-Ansicht lädt
 * nichts nach. Nur Dateien im Versionsordner, keine Verknüpfungen, zusammen höchstens STYLES_TOTAL_BYTES.
 * Bilder in den eingebetteten Stilen bettet danach inlineBoardImages ein (url(...)).
 */
export function inlineStylesheets(html: string, dir: string, root: string): string {
  let left = STYLES_TOTAL_BYTES
  return html.replace(/<link\b[^>]*>/gi, (tag) => {
    if (!/\brel\s*=\s*["']?stylesheet/i.test(tag)) return tag
    const href = /\bhref\s*=\s*(["'])([^"']*)\1/i.exec(tag)?.[2] ?? /\bhref\s*=\s*([^\s>]+)/i.exec(tag)?.[1]
    if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return ''
    let clean: string
    try {
      clean = decodeURIComponent(href.split(/[?#]/)[0])
    } catch {
      return ''
    }
    const file = isAbsolute(clean) ? null : resolve(dir, clean)
    if (!file || !existsSync(file) || lstatSync(file).isSymbolicLink() || !inside(root, file)) return ''
    const css = readFileSync(file)
    if (css.length > left) return ''
    left -= css.length
    // </style> im Stylesheet würde das Element vorzeitig schließen
    return `<style>${css.toString('utf8').replace(/<\/style/gi, '<\\/style')}</style>`
  })
}

/** Markdown-Quelle eines Markdown-Artefakts: die Datei selbst oder die .md neben der Vorschau-Seite */
function markdownSource(file: string): string {
  if (/\.(md|markdown)$/i.test(file)) return readFileSync(file, 'utf8')
  const dir = dirname(file)
  const md = readdirSync(dir).find((f) => /\.(md|markdown)$/i.test(f) && lstatSync(join(dir, f)).isFile())
  if (!md) throw new Error(t('This artifact\'s Markdown file is missing'))
  return readFileSync(join(dir, md), 'utf8')
}

/** Ist die Seite eine Live-Seite (gültiges alraune.json im Versionsordner)? */
function isLive(file: string): boolean {
  try {
    return readManifestFor(file) !== null
  } catch {
    return false
  }
}

/** Was ein Link von diesem Artefakt zeigen würde; type null mit Begründung, wenn die Art nicht geht */
export function artifactLinkInfo(repo: Repo, dataDir: string, id: string): ArtifactLinkInfo {
  const a = artifactRow(repo, id)
  if (!a) return { type: null, reason: t('Artifact not found'), live: false, runtime: false }
  return infoFor(a, dataDir)
}

function infoFor(a: ArtifactRow, dataDir: string): ArtifactLinkInfo {
  if (a.kind === 'link') return { type: null, reason: t('A linked artifact is already an address – share it directly.'), live: false, runtime: false }
  if (a.kind === 'html' && designDir(dataDir, a)) return { type: 'design', reason: null, live: false, runtime: false }
  const file = artifactFile(dataDir, a.path)
  if (!file || !existsSync(file)) return { type: null, reason: t('This artifact\'s file is missing on this device'), live: false, runtime: false }
  const ext = extname(file).toLowerCase()
  if (a.kind === 'html') {
    let scripts = false
    try {
      scripts = hasScripts(readFileSync(file, 'utf8'))
    } catch {
      scripts = false
    }
    const runtime = isLive(file)
    return { type: 'html', reason: null, live: runtime || scripts, runtime }
  }
  if (a.kind === 'markdown') return { type: 'markdown', reason: null, live: false, runtime: false }
  if (a.kind === 'image' || IMAGE_MIME[ext]) {
    return IMAGE_MIME[ext] ? { type: 'image', reason: null, live: false, runtime: false } : { type: null, reason: ext ? t('Images in {ext} format cannot be used in read links', { ext }) : t('Images without a file extension cannot be used in read links'), live: false, runtime: false }
  }
  if (ext === '.pdf') return { type: 'pdf', reason: null, live: false, runtime: false }
  if (ext === '.md' || ext === '.markdown') return { type: 'markdown', reason: null, live: false, runtime: false }
  if (TEXT_EXT.has(ext)) return { type: 'text', reason: null, live: false, runtime: false }
  return {
    type: null,
    reason: t('Files like “{name}” cannot be shared as a read link – only pages, designs, Markdown, PDF, images and text files.', { name: basename(file) }),
    live: false,
    runtime: false
  }
}

/** Größe einer Datei prüfen, bevor sie gelesen wird (klare Meldung statt eines zu großen Links) */
function readLimited(file: string, what: 'file' | 'image' | 'pdf', large = false): Buffer {
  const size = statSync(file).size
  // große Links (SERVER_FEATURE_LINK_FILES): wie eine Link-Datei bis 24 MB
  const max = large ? LINK_FILE_EACH_MAX_BYTES : LINK_FILE_MAX_BYTES
  if (size > max) {
    const vars = { size: mb(size), max: mb(max) }
    const text = {
      file: t('The file is too large for a read link ({size} MB, at most {max} MB). Please make it smaller or share it another way.', vars),
      image: t('The image is too large for a read link ({size} MB, at most {max} MB). Please make it smaller or share it another way.', vars),
      pdf: t('The PDF is too large for a read link ({size} MB, at most {max} MB). Please make it smaller or share it another way.', vars)
    }
    throw new Error(text[what])
  }
  return readFileSync(file)
}

/**
 * Inhalt eines Artefakt-Links. rendered: erfasster Stand der Vorschau (nur für HTML-Seiten verwendet).
 * budget: für eingebettete Bilder einer Seite (images=false: nur Platzhalter – zweiter Versuch bei zu großer Seite).
 * scripts: Option „Skripte ausführen“ des Links – gilt für Seiten ohne Live-Laufzeit (die laufen dann wie in der App).
 */
export function artifactFor(
  repo: Repo,
  dataDir: string,
  projectId: string,
  id: string,
  rendered: RenderedPage | null,
  budget: ImageBudget,
  scripts = false,
  files: FileBudget | null = null
): LinkArtifact {
  const a = artifactRow(repo, id)
  if (!a || a.project_id !== projectId) throw new Error(t('Artifact not found'))
  const info = infoFor(a, dataDir)
  if (!info.type) throw new Error(info.reason ?? t('This artifact cannot be shared as a read link'))
  if (info.type === 'design') throw new Error(t('Designs go through the “design” target'))
  const file = artifactFile(dataDir, a.path)!
  const title = a.title || basename(file)
  const base = { id: a.id, title, fileName: basename(file) }
  if (info.type === 'markdown') return { ...base, type: 'markdown', text: markdownSource(file) }
  if (info.type === 'text') return { ...base, type: 'text', text: readLimited(file, 'file', budget.large).toString('utf8') }
  if (info.type === 'image') return { ...base, type: 'image', mime: IMAGE_MIME[extname(file).toLowerCase()], data: readLimited(file, 'image', budget.large).toString('base64') }
  if (info.type === 'pdf') {
    const data = readLimited(file, 'pdf', budget.large)
    if (data.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error(t('The file is not a valid PDF'))
    return { ...base, type: 'pdf', mime: 'application/pdf', data: data.toString('base64') }
  }
  // HTML-Seite
  const dir = dirname(file)
  const root = join(dataDir, 'artifacts', dirname(a.path))
  let html: string
  let source: LinkArtifact['source']
  let renderedAt: string | undefined
  if (scripts && !info.runtime) {
    // Seite mit Skripten, aber ohne Live-Daten: läuft im Link wie in der App (nicht der erfasste Stand – sonst liefen die
    // Skripte ein zweites Mal über eine schon veränderte Seite)
    const own = readFileSync(file, 'utf8')
    // Mit Dateien (SERVER_FEATURE_LINK_FILES): Seite unverändert, Dateien des Versionsordners daneben – wie in der App
    if (files && hasScripts(own) && inside(root, file)) {
      const path = relative(realpathSync(root), realpathSync(file)).split(sep).join('/')
      const f = collectLinkFiles(root, files, new Set([path]))
      const out: LinkArtifact = { ...base, type: 'html', html: own.replace(/<base\b[^>]*>/gi, ''), source: 'page', scripts: true, path, files: f.files }
      if (f.omitted) out.filesOmitted = f.omitted
      return out
    }
    const page = inlineScripts(inlineStylesheets(readFileSync(file, 'utf8'), dir, root), dir, root)
    const r = inlineBoardImages(page, dir, root, budget)
    const out: LinkArtifact = { ...base, type: 'html', html: r.html, source: 'page' }
    if (hasScripts(page)) out.scripts = true
    if (r.omitted) out.imagesOmitted = r.omitted
    return out
  }
  if (rendered && typeof rendered.html === 'string' && rendered.html.trim()) {
    const maxChars = budget.large ? LINK_FILES_SNAPSHOT_MAX_BYTES : RENDERED_MAX_CHARS
    if (rendered.html.length > maxChars) throw new Error(t('The captured page is too large ({size} MB, at most {max} MB).', { size: mb(rendered.html.length), max: mb(maxChars) }))
    html = rendered.html
    source = 'rendered'
    renderedAt = isIso(rendered.at) ? rendered.at : new Date().toISOString()
  } else {
    html = readFileSync(file, 'utf8')
    source = info.live ? 'source' : 'page'
  }
  // erst einbetten, dann Skripte entfernen: auch nichts, was ein Stylesheet mitbringt, bleibt stehen
  html = stripScripts(inlineStylesheets(html, dir, root))
  const r = inlineBoardImages(html, dir, root, budget)
  const out: LinkArtifact = { ...base, type: 'html', html: r.html, source }
  if (renderedAt) out.renderedAt = renderedAt
  if (r.omitted) out.imagesOmitted = r.omitted
  return out
}

const isIso = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v))
