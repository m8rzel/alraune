// Abgeschottete Artefakt-Vorschau: eigenes Schema leitstand-artifact://<artifactId>/<pfad>.
// Liefert nur Dateien aus <dataDir>/artifacts/<projektordner des Artefakts>, ohne Zugriff auf die App; Netz offen für normale Seiten, gesperrt für Live-Seiten (siehe OPEN_CSP/LIVE_CSP).
import { protocol } from 'electron'
import { readFile, realpath } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, extname, join, normalize, relative, resolve, sep } from 'node:path'
import { getCtx, getRepo } from './context'
import { withEditor } from './hub/design-editor'
import { withPagePins } from './hub/page-pins'
import { isBoardPath, withPlayLinks } from './hub/design-play'
import { printPageHtml } from './hub/design-print'
import { parseManifest } from './hub/design'
import { designDirOf } from './hub/library'
import { assetPlaceholder, expectedAsset } from './sync/design-assets'
import { DESIGN_BOARD_ID_RE, DRAFT_BOARD_ID } from '@shared/api/hub'
import { readManifestFor } from './runtime/manifest'
import { withRuntime } from './runtime/page-script'
import { upgradeLegacyMarkdownPage } from './hub/markdown-page'

export const ARTIFACT_SCHEME = 'leitstand-artifact'

/** Muss vor app.whenReady() laufen. */
export function registerArtifactScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: ARTIFACT_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false, stream: true } },
    // PDF-Vorschau von Anhängen (Chromiums eigener PDF-Betrachter im iframe); liefert nur bekannte Anhänge
    { scheme: 'leitstand-attachment', privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false, stream: true } }
  ])
}

/**
 * Normale Seiten und Boards dürfen alles aus dem Netz laden, was ein Design braucht: Bibliotheken von CDNs (three.js,
 * GSAP, p5, D3 …), Schriften, Bilder, Texturen, Modelle, WebAssembly, Worker. Die Seite bleibt trotzdem abgeschottet:
 * iframe sandbox="allow-scripts" ohne allow-same-origin (eigener, undurchsichtiger Ursprung, kein Zugriff auf die App).
 */
export const OPEN_CSP =
  "default-src 'self' https: data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https: data: blob:; " +
  "style-src 'self' 'unsafe-inline' https: data: blob:; img-src 'self' https: data: blob:; font-src 'self' https: data: blob:; " +
  "media-src 'self' https: data: blob:; connect-src 'self' https: wss: data: blob:; worker-src 'self' https: data: blob:"
/**
 * Live-Seiten (gültiges alraune.json) lesen Daten aus den Connectors des Nutzers – die dürfen nicht ins Netz abfließen:
 * kein eigenes Netz (connect-src 'none'), keine fremden Skripte, Stile, Bilder oder Schriften. Netz nur über die
 * Fähigkeit fetch des Vermittlers (runtime/fetch.ts).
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
 * PDFs zeigt die Oberfläche ohne sandbox im eingebauten Betrachter – dafür darf die Antwort selbst nichts nachladen.
 * live: die Version hat ein Live-Manifest (urlHasRuntimeManifest) → strenge CSP ohne Netz, sonst offen.
 */
export const cspFor = (f: string, live = false): string => (extname(f).toLowerCase() === '.pdf' ? "default-src 'none'" : live ? LIVE_CSP : OPEN_CSP)

/**
 * Löst eine Anfrage-URL auf einen Dateipfad auf oder null, wenn sie aus dem Artefakt-Ordner ausbrechen würde.
 * Ältere Versionen über ein erstes Segment @v<n> (z. B. leitstand-artifact://art_x/@v2/boards/login.html).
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
    return null // kaputte Prozentkodierung → 404
  }
  const ver = /^@v(\d{1,6})(?:\/|$)/.exec(rel)
  if (ver) rel = rel.slice(ver[0].length)
  const art = lookup(u.hostname, ver ? Number(ver[1]) : undefined)
  if (!art) return null
  const base = resolve(artifactsRoot, dirname(art.path))
  // HTML-Entwurf (noch kein Design): boards/seite.html ist die Seite selbst, boards/<x> liegt daneben –
  // so zeigt und bearbeitet die Bearbeitungsfläche ihn wie ein Board mit relativen Bildern und Stilen
  if (art.draft && rel.startsWith('boards/')) rel = rel === `boards/${DRAFT_BOARD_ID}.html` ? '' : rel.slice('boards/'.length)
  const file = rel ? resolve(base, normalize(rel)) : resolve(artifactsRoot, art.path)
  if (file !== base && !file.startsWith(base + sep)) return null
  return file
}

/** Board-Datei der aktuellen Version (boards/<id>.html, ohne @v<n>) – nur dort setzt das Protokoll den Editor ein. */
export function isEditableBoard(pathname: string, file: string): boolean {
  const m = /^\/boards\/([^/]+)\.html$/.exec(pathname)
  return !!m && DESIGN_BOARD_ID_RE.test(m[1]) && file.endsWith('.html')
}

/**
 * Bild eines Designs, das der Abgleich erwartet, aber noch holt: Platzhalter statt „nicht gefunden“ (nur aktuelle
 * Version; null: kein erwartetes Bild).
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

/** Artefakt (aktuelle oder ältere Version) für resolveArtifactFile. */
function lookupArtifact(id: string, version?: number): { path: string; draft?: boolean } | null {
  const a = getRepo().getArtifact(id)
  if (a && (version === undefined || version === a.version)) return { path: a.path, draft: a.kind === 'html' && !designDirOf(a.kind, a.path) }
  if (!a) return null
  const v = getRepo().db.prepare('SELECT kind, path FROM hub_artifact_versions WHERE artifact_id = ? AND version = ?').get(id, version) as
    | { kind: string; path: string }
    | undefined
  // auch ältere Stände eines Entwurfs (vor dem Umwandeln) zeigt die Bearbeitungsfläche als Board
  return v ? { path: v.path, draft: v.kind === 'html' && !designDirOf('html', v.path) } : null
}

/**
 * Hat die Version hinter dieser Adresse ein gültiges Live-Manifest (alraune.json im Versionsordner)? Nur dann setzt das
 * Protokoll das Laufzeit-Skript ein und sperrt Navigation aus der Seite heraus (runtime/page-script.ts).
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
 * Datei eines Artefakts für die Vorschau in der iPhone-App (remote.ts): dieselbe Auflösung und CSP wie das eigene
 * Schema, ohne Editor-, Abspiel- und Druck-Zusätze. rel: Pfad im Artefakt, leer = Hauptdatei; @v<n>/… für ältere Stände.
 */
export async function readArtifactForRemote(artifactId: string, rel: string, runtimeVersion: number | null = null): Promise<{ body: Buffer; contentType: string; csp: string } | null> {
  if (!/^[\w-]{1,80}$/.test(artifactId)) return null
  const url = `${ARTIFACT_SCHEME}://${artifactId}/${rel.split('/').map(encodeURIComponent).join('/')}`
  const root = join(getCtx().dataDir, 'artifacts')
  const file = resolveArtifactFile(url, root, lookupArtifact)
  if (!file) return null
  // Fürs iPhone strenger als das eigene Schema: nur Dateien, die echt (nach Symlinks) im Artefakt-Datenordner liegen,
  // nie ein absoluter Artefakt-Pfad in ein Repo
  const real = await realpath(file).catch(() => null)
  const realRoot = await realpath(root).catch(() => null)
  if (!real || !realRoot || !real.startsWith(realRoot + sep)) return null
  let body = await readFile(real).catch(() => null)
  if (!body) return null
  const md = upgradeLegacyMarkdownPage(real, body)
  if (md) body = Buffer.from(md, 'utf8')
  // Live-Seite in der iPhone-Vorschau: dasselbe Laufzeit-Skript; die App beantwortet es über die Fernsteuerung (nur lesend)
  // nur die Fassung, an die das Token gebunden ist (keine ältere unter @v<n>/, keine inzwischen neuere)
  const runtime = runtimeVersion !== null && getRepo().getArtifact(artifactId)?.version === runtimeVersion
  const live = urlHasRuntimeManifest(url)
  if (runtime && !/^@v\d+(\/|$)/.test(rel) && /\.html?$/i.test(file) && live) body = Buffer.from(withRuntime(body.toString('utf8')), 'utf8')
  return { body, contentType: mimeFor(file), csp: cspFor(file, live) }
}

export function handleArtifactProtocol(): void {
  protocol.handle(ARTIFACT_SCHEME, async (req) => {
    const file = resolveArtifactFile(req.url, join(getCtx().dataDir, 'artifacts'), lookupArtifact)
    if (!file) return new Response('Nicht gefunden', { status: 404 })
    let body: Buffer | string | null = await readFile(file).catch(() => null)
    if (!body) {
      const ph = pendingAssetPlaceholder(req.url, file)
      if (ph) return new Response(ph, { status: 200, headers: { 'Content-Type': 'image/svg+xml', 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } })
      return new Response('Nicht gefunden', { status: 404 })
    }
    // Ältere Markdown-Artefakte: Rohtext-Vorschau gerendert ausliefern
    body = upgradeLegacyMarkdownPage(file, body) ?? body
    // Board-Editor: nur aktuelle Boards eines Designs, nur auf Wunsch der Oberfläche
    const u = new URL(req.url)
    if (u.searchParams.get('ls-edit') === '1' && isEditableBoard(u.pathname, file)) body = withEditor(body.toString('utf8'))
    // Abspielen: Links auf andere Boards springen per Nachricht an die Oberfläche (auch ältere Versionen)
    else if (u.searchParams.get('ls-play') === '1' && isBoardPath(u.pathname) && file.endsWith('.html')) body = withPlayLinks(body.toString('utf8'))
    // PDF-Export: Druckseite aller Boards statt der Übersicht (nur für Design-Ordner)
    else if (u.searchParams.get('ls-print') === '1' && basename(file) === 'index.html' && existsSync(join(dirname(file), 'design.json')))
      body = printPageHtml(parseManifest(readFileSync(join(dirname(file), 'design.json'), 'utf8')))
    // Kommentar-Pins auf einfachen HTML-Seiten (nicht in Design-Ordnern)
    else if (u.searchParams.get('ls-pins') === '1' && /\.html?$/i.test(file) && !isEditableBoard(u.pathname, file) && !existsSync(join(dirname(file), 'design.json'))) body = withPagePins(body.toString('utf8'))
    // Live-Artefakt: Brücke zur Oberfläche (nicht im Board-Editor und nicht auf der Druckseite)
    const editing = u.searchParams.get('ls-edit') === '1' || u.searchParams.get('ls-print') === '1'
    const live = urlHasRuntimeManifest(req.url)
    if (!editing && /\.html?$/i.test(file) && live) body = withRuntime(body.toString('utf8'))
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': mimeFor(file), 'Content-Security-Policy': cspFor(file, live), 'X-Content-Type-Options': 'nosniff' }
    })
  })
}
