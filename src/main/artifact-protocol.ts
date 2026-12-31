// Sealed-off artifact preview: own scheme leitstand-artifact://<artifactId>/<path>.
// Only serves files from <dataDir>/artifacts/<project folder of the artifact>, without access to the app; network open for normal pages, blocked for live pages (see OPEN_CSP/LIVE_CSP).
import { protocol } from 'electron'
import { readFile, realpath } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, extname, join, normalize, relative, resolve, sep } from 'node:path'
import { getCtx, getRepo } from './context'
import { withEditor } from './hub/design-editor'
import { withPagePins, withPageScroll } from './hub/page-pins'
import { withPageZoom } from './hub/page-zoom'
import { isBoardPath, withPlayLinks } from './hub/design-play'
import { printPageHtml } from './hub/design-print'
import { parseManifest } from './hub/design'
import { designDirOf } from './hub/library'
import { isModelArtifact } from './cad/models'
import { assetPlaceholder, expectedAsset } from './sync/design-assets'
import { DESIGN_BOARD_ID_RE, DRAFT_BOARD_ID } from '@shared/api/hub'
import { readManifestFor } from './runtime/manifest'
import { withRuntime } from './runtime/page-script'
import { upgradeLegacyMarkdownPage } from './hub/markdown-page'
import { peers } from './handoff/peers'

export const ARTIFACT_SCHEME = 'leitstand-artifact'

/** Must run before app.whenReady(). */
export function registerArtifactScheme(): void {
  protocol.registerSchemesAsPrivileged([
    // Hidden windows for 3D models (cad/builder.ts); only answered in their own session
    { scheme: 'alraune-cad', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: false, stream: true } },
    { scheme: ARTIFACT_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false, stream: true } },
    // PDF preview of attachments (Chromium's own PDF viewer in the iframe); only serves known attachments
    { scheme: 'leitstand-attachment', privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false, stream: true } }
  ])
}

/**
 * Normal pages and boards may load everything from the network that a design needs: libraries from CDNs (three.js,
 * GSAP, p5, D3 …), fonts, images, textures, models, WebAssembly, workers. The page still stays sealed off:
 * iframe sandbox="allow-scripts" without allow-same-origin (own, opaque origin, no access to the app).
 */
export const OPEN_CSP =
  "default-src 'self' https: data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https: data: blob:; " +
  "style-src 'self' 'unsafe-inline' https: data: blob:; img-src 'self' https: data: blob:; font-src 'self' https: data: blob:; " +
  "media-src 'self' https: data: blob:; connect-src 'self' https: wss: data: blob:; worker-src 'self' https: data: blob:"
/**
 * Live pages (valid alraune.json) read data from the user's connectors – it must not leak out to the network:
 * no own network (connect-src 'none'), no foreign scripts, styles, images or fonts. Network only via the
 * broker's fetch capability (runtime/fetch.ts).
 */
export const LIVE_CSP = "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' data: blob:; style-src 'self' 'unsafe-inline' data:; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'"
const CSP = LIVE_CSP

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.pdf': 'application/pdf',
  '.csv': 'text/csv; charset=utf-8', '.tsv': 'text/tab-separated-values; charset=utf-8'
}
export const mimeFor = (f: string): string => MIME[extname(f).toLowerCase()] ?? 'application/octet-stream'
/**
 * The UI shows PDFs without a sandbox in the built-in viewer – so the response itself must not load anything else.
 * live: the version has a live manifest (urlHasRuntimeManifest) → strict CSP without network, otherwise open.
 */
export const cspFor = (f: string, live = false): string => (extname(f).toLowerCase() === '.pdf' ? "default-src 'none'" : live ? LIVE_CSP : OPEN_CSP)

/**
 * Resolves a request URL to a file path, or null if it would break out of the artifact folder.
 * Older versions via a first segment @v<n> (e.g. leitstand-artifact://art_x/@v2/boards/login.html).
 */
export function resolveArtifactFile(
  url: string,
  artifactsRoot: string,
  lookup: (id: string, version?: number) => { path: string; draft?: boolean } | null
): string | null {
  const u = new URL(url)
  let rel: string
  try {
    rel = decodeURIComponent(u.pathname).replace(/^\/+/, '')
  } catch {
    return null // broken percent-encoding → 404
  }
  const ver = /^@v(\d{1,6})(?:\/|$)/.exec(rel)
  if (ver) rel = rel.slice(ver[0].length)
  const art = lookup(u.hostname, ver ? Number(ver[1]) : undefined)
  if (!art) return null
  const base = resolve(artifactsRoot, dirname(art.path))
  // HTML draft (no design yet): boards/seite.html is the page itself, boards/<x> lies next to it –
  // that way the editing surface shows and edits it like a board with relative images and styles
  if (art.draft && rel.startsWith('boards/')) rel = rel === `boards/${DRAFT_BOARD_ID}.html` ? '' : rel.slice('boards/'.length)
  const file = rel ? resolve(base, normalize(rel)) : resolve(artifactsRoot, art.path)
  if (file !== base && !file.startsWith(base + sep)) return null
  return file
}

/** Board file of the current version (boards/<id>.html, without @v<n>) – only there does the protocol insert the editor. */
export function isEditableBoard(pathname: string, file: string): boolean {
  const m = /^\/boards\/([^/]+)\.html$/.exec(pathname)
  return !!m && DESIGN_BOARD_ID_RE.test(m[1]) && file.endsWith('.html')
}

/**
 * Image of a design that sync expects but is still fetching: placeholder instead of "not found" (current
 * version only; null: no expected image).
 */
export function pendingAssetPlaceholder(url: string, file: string): string | null {
  const u = new URL(url)
  if (/^\/@v\d/.test(u.pathname)) return null
  const a = getRepo().getArtifact(u.hostname)
  const dir = a ? designDirOf(a.kind, a.path) : null
  if (!a || !dir) return null
  const rel = relative(dir, file)
  if (!rel || rel.startsWith('..') || rel.includes('\0')) return null
  const path = rel.split(sep).join('/')
  return expectedAsset(getRepo(), a.id, path) ? assetPlaceholder(path) : null
}

/** Artifact (current or older version) for resolveArtifactFile. */
function lookupArtifact(id: string, version?: number): { path: string; draft?: boolean } | null {
  const a = getRepo().getArtifact(id)
  if (a && (version === undefined || version === a.version)) return { path: a.path, draft: a.kind === 'html' && !designDirOf(a.kind, a.path) && !isModelArtifact(a.kind, a.path) }
  if (!a) return null
  const v = getRepo().db.prepare('SELECT kind, path FROM hub_artifact_versions WHERE artifact_id = ? AND version = ?').get(id, version) as
    | { kind: string; path: string }
    | undefined
  // the editing surface also shows older states of a draft (before conversion) as a board
  return v ? { path: v.path, draft: v.kind === 'html' && !designDirOf('html', v.path) && !isModelArtifact('html', v.path) } : null
}

/**
 * Does the version behind this address have a valid live manifest (alraune.json in the version folder)? Only then does
 * the protocol insert the runtime script and block navigation out of the page (runtime/page-script.ts).
 */
export function urlHasRuntimeManifest(url: string): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.protocol !== `${ARTIFACT_SCHEME}:`) return false
  const ver = /^\/@v(\d{1,6})(?:\/|$)/.exec(u.pathname)
  const art = lookupArtifact(u.hostname, ver ? Number(ver[1]) : undefined)
  return !!art && !!readManifestFor(join(getCtx().dataDir, 'artifacts', art.path))
}

/**
 * File of an artifact for the preview in the iPhone app (remote.ts): the same resolution and CSP as the own
 * scheme, without editor, playback and print additions. rel: path in the artifact, empty = main file; @v<n>/… for older states.
 */
export async function readArtifactForRemote(artifactId: string, rel: string, runtimeVersion: number | null = null): Promise<{ body: Buffer; contentType: string; csp: string } | null> {
  if (!/^[\w-]{1,80}$/.test(artifactId)) return null
  const url = `${ARTIFACT_SCHEME}://${artifactId}/${rel.split('/').map(encodeURIComponent).join('/')}`
  const root = join(getCtx().dataDir, 'artifacts')
  const file = resolveArtifactFile(url, root, lookupArtifact)
  if (!file) return null
  // Stricter for the iPhone than the own scheme: only files that really (after symlinks) lie in the artifact data folder,
  // never an absolute artifact path into a repo
  const real = await realpath(file).catch(() => null)
  const realRoot = await realpath(root).catch(() => null)
  if (!real || !realRoot || !real.startsWith(realRoot + sep)) return null
  let body = await readFile(real).catch(() => null)
  if (!body) return null
  const md = upgradeLegacyMarkdownPage(real, body)
  if (md) body = Buffer.from(md, 'utf8')
  // Live page in the iPhone preview: the same runtime script; the app answers it via remote control (read-only)
  // only the version the token is bound to (no older one under @v<n>/, no newer one since)
  const runtime = runtimeVersion !== null && getRepo().getArtifact(artifactId)?.version === runtimeVersion
  const live = urlHasRuntimeManifest(url)
  if (runtime && !/^@v\d+(\/|$)/.test(rel) && /\.html?$/i.test(file) && live) body = Buffer.from(withRuntime(body.toString('utf8')), 'utf8')
  return { body, contentType: mimeFor(file), csp: cspFor(file, live) }
}

/**
 * Artifact of another computer (handoff/peers.ts): the same preview the phone gets, with its CSP. Only the ban on embedding
 * goes, because there the app is the page's own origin and here it isn't; the sandbox of the frame stays.
 */
export async function artifactFromPeer(url: string): Promise<Response | null> {
  const u = new URL(url)
  const res = await peers()?.artifact(u.hostname, u.pathname.replace(/^\/+/, ''))?.catch((err: Error) => new Response(err.message, { status: 502 }))
  if (!res) return null
  const csp = (res.headers.get('content-security-policy') ?? CSP).replace(/;\s*frame-ancestors[^;]*/i, '')
  // Zoom and playback belong to the view here, the other computer delivers the bare page
  const zoom = u.searchParams.get('ls-zoom') === '1'
  const play = u.searchParams.get('ls-play') === '1' && isBoardPath(u.pathname)
  let body: ReadableStream | string | null = res.body
  if (res.ok && (zoom || play) && /^text\/html\b/i.test(res.headers.get('content-type') ?? '')) {
    const html = await res.text()
    body = play ? withPlayLinks(html) : withPageZoom(html)
  }
  return new Response(body, {
    status: res.status,
    headers: { 'Content-Type': res.headers.get('content-type') ?? 'text/plain; charset=utf-8', 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' }
  })
}

export function handleArtifactProtocol(): void {
  protocol.handle(ARTIFACT_SCHEME, async (req) => {
    const there = await artifactFromPeer(req.url)
    if (there) return there
    const file = resolveArtifactFile(req.url, join(getCtx().dataDir, 'artifacts'), lookupArtifact)
    if (!file) return new Response('Nicht gefunden', { status: 404 })
    let body: Buffer | string | null = await readFile(file).catch(() => null)
    if (!body) {
      const ph = pendingAssetPlaceholder(req.url, file)
      if (ph) return new Response(ph, { status: 200, headers: { 'Content-Type': 'image/svg+xml', 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } })
      return new Response('Nicht gefunden', { status: 404 })
    }
    // Older Markdown artifacts: serve the raw text preview rendered
    body = upgradeLegacyMarkdownPage(file, body) ?? body
    // Board editor: only current boards of a design, only at the UI's request
    const u = new URL(req.url)
    if (u.searchParams.get('ls-edit') === '1' && isEditableBoard(u.pathname, file)) body = withEditor(body.toString('utf8'))
    // Playback: links to other boards jump via a message to the UI (older versions too)
    else if (u.searchParams.get('ls-play') === '1' && isBoardPath(u.pathname) && file.endsWith('.html')) body = withPlayLinks(body.toString('utf8'))
    // PDF export: print page of all boards instead of the overview (design folders only)
    else if (u.searchParams.get('ls-print') === '1' && basename(file) === 'index.html' && existsSync(join(dirname(file), 'design.json')))
      body = printPageHtml(parseManifest(readFileSync(join(dirname(file), 'design.json'), 'utf8')))
    // Comment pins on plain HTML pages (not in design folders)
    else if (u.searchParams.get('ls-pins') === '1' && /\.html?$/i.test(file) && !isEditableBoard(u.pathname, file) && !existsSync(join(dirname(file), 'design.json'))) body = withPagePins(body.toString('utf8'))
    // Page view: keep the scroll position when switching to in-place editing and back
    if (u.searchParams.get('ls-scroll') === '1' && /\.html?$/i.test(file)) body = withPageScroll(body.toString('utf8'))
    // Zoom in the content area
    if (u.searchParams.get('ls-zoom') === '1' && /\.html?$/i.test(file)) body = withPageZoom(body.toString('utf8'))
    // Live artifact: bridge to the UI (not in the board editor and not on the print page)
    const editing = u.searchParams.get('ls-edit') === '1' || u.searchParams.get('ls-print') === '1'
    const live = urlHasRuntimeManifest(req.url)
    if (!editing && /\.html?$/i.test(file) && live) body = withRuntime(body.toString('utf8'))
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': mimeFor(file), 'Content-Security-Policy': cspFor(file, live), 'X-Content-Type-Options': 'nosniff' }
    })
  })
}
