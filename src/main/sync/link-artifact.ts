// Read link to a single artifact (scope 'artifact'): HTML page without design.json, Markdown, PDF, image, text file.
// Designs (with design.json) still go through link-content.ts (scope 'design').
// HTML: with "Run scripts" (default) a page without live runtime goes into the link including scripts (own
// script files embedded) and runs in the web view in <iframe sandbox="allow-scripts">
// (server/web/board-frame.js scriptFrame) – just like in the app's preview (libraries and network via https).
// Live pages (connectors, store, questions) and links without the option: without scripts – the fully rendered state from
// the preview (RenderedPage), otherwise the source without scripts with a note; shown in <iframe sandbox> without scripts.
// Limits: LINK_SNAPSHOT_MAX_BYTES for the whole snapshot; files (PDF, image) at most LINK_FILE_MAX_BYTES raw.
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
 * Largest file (PDF, image) that fits into a link: base64 adds a third, plus title and JSON frame.
 * 2 200 000 bytes raw amount to just under 2 940 000 bytes base64 – below LINK_SNAPSHOT_MAX_BYTES.
 */
export const LINK_FILE_MAX_BYTES = 2_200_000
/** Largest captured state of a page from the preview (characters); more is rejected before anything is embedded */
export const RENDERED_MAX_CHARS = LINK_SNAPSHOT_MAX_BYTES
/** Embedded stylesheets of a page together (raw bytes) */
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

/** Main file of an artifact – only inside the artifact folder (like library-browse.ts mainFile), otherwise null */
export function artifactFile(dataDir: string, path: string): string | null {
  const root = resolve(dataDir, 'artifacts')
  const f = resolve(root, path)
  return f.startsWith(root + sep) ? f : null
}

const mb = (n: number): string => (n / 1_000_000).toLocaleString(localeTag(), { maximumFractionDigits: 1 })

/** Does the page have scripts (script elements or on… handlers)? Then only a captured state shows what one sees in the app. */
export function hasScripts(html: string): boolean {
  return /<script\b/i.test(html) || /\son[a-z]+\s*=/i.test(html)
}

/**
 * Remove scripts: script and noscript elements (noscript would appear twice in the frame without scripts), on… handlers,
 * javascript: addresses and base addresses. Security does not depend on it (sandbox without allow-scripts), it saves space
 * and prevents the page from looking different in the frame than intended.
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
 * Embed own stylesheets (<link rel="stylesheet" href="relative.css">) as <style> – nothing loads later
 * in the web view. Only files in the version folder, no symlinks, at most STYLES_TOTAL_BYTES together.
 * Images in the embedded styles are then embedded by inlineBoardImages (url(...)).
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
    // </style> in the stylesheet would close the element prematurely
    return `<style>${css.toString('utf8').replace(/<\/style/gi, '<\\/style')}</style>`
  })
}

/** Markdown source of a Markdown artifact: the file itself or the .md next to the preview page */
function markdownSource(file: string): string {
  if (/\.(md|markdown)$/i.test(file)) return readFileSync(file, 'utf8')
  const dir = dirname(file)
  const md = readdirSync(dir).find((f) => /\.(md|markdown)$/i.test(f) && lstatSync(join(dir, f)).isFile())
  if (!md) throw new Error(t('This artifact\'s Markdown file is missing'))
  return readFileSync(join(dir, md), 'utf8')
}

/** Is the page a live page (valid alraune.json in the version folder)? */
function isLive(file: string): boolean {
  try {
    return readManifestFor(file) !== null
  } catch {
    return false
  }
}

/** What a link of this artifact would show; type null with reason if the kind does not work */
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

/** Check a file's size before reading it (clear message instead of a link that is too large) */
function readLimited(file: string, what: 'file' | 'image' | 'pdf', large = false): Buffer {
  const size = statSync(file).size
  // large links (SERVER_FEATURE_LINK_FILES): like a link file up to 24 MB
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
 * Content of an artifact link. rendered: captured state of the preview (only used for HTML pages).
 * budget: for embedded images of a page (images=false: placeholders only – second attempt for a page that is too large).
 * scripts: the link's "Run scripts" option – applies to pages without live runtime (they then run as in the app).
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
  // HTML page
  const dir = dirname(file)
  const root = join(dataDir, 'artifacts', dirname(a.path))
  let html: string
  let source: LinkArtifact['source']
  let renderedAt: string | undefined
  if (scripts && !info.runtime) {
    // Page with scripts but without live data: runs in the link as in the app (not the captured state – otherwise the
    // scripts would run a second time over an already modified page)
    const own = readFileSync(file, 'utf8')
    // With files (SERVER_FEATURE_LINK_FILES): page unchanged, files of the version folder next to it – as in the app. Also for
    // pages without scripts: only this frame may load web fonts, stylesheets and images over the network like the app
    if (files && inside(root, file)) {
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
  // embed first, then remove scripts: nothing a stylesheet brings along stays either
  html = stripScripts(inlineStylesheets(html, dir, root))
  const r = inlineBoardImages(html, dir, root, budget)
  const out: LinkArtifact = { ...base, type: 'html', html: r.html, source }
  if (renderedAt) out.renderedAt = renderedAt
  if (r.omitted) out.imagesOmitted = r.omitted
  return out
}

const isIso = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v))
