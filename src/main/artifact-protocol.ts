// Abgeschottete Artefakt-Vorschau: eigenes Schema leitstand-artifact://<artifactId>/<pfad>.
// Liefert nur Dateien aus <dataDir>/artifacts/<projektordner des Artefakts>, mit strenger CSP und ohne Zugriff auf die App.
import { protocol } from 'electron'
import { readFile } from 'node:fs/promises'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { getCtx, getRepo } from './context'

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

/** Löst eine Anfrage-URL auf einen Dateipfad auf oder null, wenn sie aus dem Artefakt-Ordner ausbrechen würde. */
export function resolveArtifactFile(url: string, artifactsRoot: string, lookup: (id: string) => { path: string } | null): string | null {
  const u = new URL(url)
  const art = lookup(u.hostname)
  if (!art) return null
  const base = resolve(artifactsRoot, dirname(art.path))
  let rel: string
  try {
    rel = decodeURIComponent(u.pathname).replace(/^\/+/, '')
  } catch {
    return null // kaputte Prozentkodierung → 404
  }
  const file = rel ? resolve(base, normalize(rel)) : resolve(artifactsRoot, art.path)
  if (file !== base && !file.startsWith(base + sep)) return null
  return file
}

export function handleArtifactProtocol(): void {
  protocol.handle(ARTIFACT_SCHEME, async (req) => {
    const file = resolveArtifactFile(req.url, join(getCtx().dataDir, 'artifacts'), (id) => getRepo().getArtifact(id))
    if (!file) return new Response('Nicht gefunden', { status: 404 })
    const body = await readFile(file).catch(() => null)
    if (!body) return new Response('Nicht gefunden', { status: 404 })
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': mimeFor(file), 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' }
    })
  })
}
