// Abgeschottete Artefakt-Vorschau: eigenes Schema leitstand-artifact://<artifactId>/<pfad>.
// Liefert nur Dateien aus <dataDir>/artifacts/<projektordner des Artefakts>, mit strenger CSP und ohne Zugriff auf die App.
import { protocol } from 'electron'
import { readFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { getCtx, getRepo } from './context'
import { withEditor } from './hub/design-editor'
import { withPagePins } from './hub/page-pins'
import { isBoardPath, withPlayLinks } from './hub/design-play'
import { printPageHtml } from './hub/design-print'
import { parseManifest } from './hub/design'
import { DESIGN_BOARD_ID_RE } from '@shared/api/hub'

export const ARTIFACT_SCHEME = 'leitstand-artifact'

/** Muss vor app.whenReady() laufen. */
export function registerArtifactScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: ARTIFACT_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false, stream: true } },
    // PDF-Vorschau von Anhängen (Chromiums eigener PDF-Betrachter im iframe); liefert nur bekannte Anhänge
    { scheme: 'leitstand-attachment', privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false, stream: true } }
  ])
}

const CSP = "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' data: blob:; style-src 'self' 'unsafe-inline' data:; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'"

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.pdf': 'application/pdf'
}
const mimeFor = (f: string) => MIME[extname(f).toLowerCase()] ?? 'application/octet-stream'

/**
 * Löst eine Anfrage-URL auf einen Dateipfad auf oder null, wenn sie aus dem Artefakt-Ordner ausbrechen würde.
 * Ältere Versionen über ein erstes Segment @v<n> (z. B. leitstand-artifact://art_x/@v2/boards/login.html).
 */
export function resolveArtifactFile(url: string, artifactsRoot: string, lookup: (id: string, version?: number) => { path: string } | null): string | null {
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
  const file = rel ? resolve(base, normalize(rel)) : resolve(artifactsRoot, art.path)
  if (file !== base && !file.startsWith(base + sep)) return null
  return file
}

/** Board-Datei der aktuellen Version (boards/<id>.html, ohne @v<n>) – nur dort setzt das Protokoll den Editor ein. */
export function isEditableBoard(pathname: string, file: string): boolean {
  const m = /^\/boards\/([^/]+)\.html$/.exec(pathname)
  return !!m && DESIGN_BOARD_ID_RE.test(m[1]) && file.endsWith('.html')
}

export function handleArtifactProtocol(): void {
  protocol.handle(ARTIFACT_SCHEME, async (req) => {
    const file = resolveArtifactFile(req.url, join(getCtx().dataDir, 'artifacts'), (id, version) => {
      const a = getRepo().getArtifact(id)
      if (!a || version === undefined || version === a.version) return a
      const v = getRepo().db.prepare('SELECT path FROM hub_artifact_versions WHERE artifact_id = ? AND version = ?').get(id, version) as { path: string } | undefined
      return v ?? null
    })
    if (!file) return new Response('Nicht gefunden', { status: 404 })
    let body: Buffer | string | null = await readFile(file).catch(() => null)
    if (!body) return new Response('Nicht gefunden', { status: 404 })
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
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': mimeFor(file), 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' }
    })
  })
}
