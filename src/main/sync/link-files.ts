// Dateien einer Seite bzw. eines Designs für einen Lese-Link (SERVER_FEATURE_LINK_FILES): alles aus dem Versionsordner,
// was die Seite in der Vorschau der App nachladen kann – eigene Module, Stylesheets, Bilder, Schriften, Texturen,
// 3D-Modelle, JSON, WebAssembly, Ton und Video. Die Web-Ansicht bindet sie im Rahmen ein (server/web/frame-vfs.js),
// damit die Seite dort genauso läuft wie in der App. Grenzen: je Datei und zusammen (der Link bleibt unter
// LINK_FILES_SNAPSHOT_MAX_BYTES); was nicht passt, zählt filesOmitted. Keine Verknüpfungen, nichts Verstecktes,
// nichts außerhalb des Versionsordners, keine Manifeste.
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import type { LinkFile } from '@protocol'

/** Größte einzelne Datei im Link (Rohbytes) */
export const LINK_FILE_EACH_MAX_BYTES = 24 * 1024 * 1024
/** Alle Dateien eines Links zusammen (Rohbytes; im JSON base64 ×4/3) */
export const LINK_FILES_TOTAL_BYTES = 30 * 1024 * 1024
/** Höchstens so viele Dateien je Link und so tief im Versionsordner */
const MAX_FILES = 500
const MAX_DEPTH = 8

/** Manifeste und Übersichten der App: gehören nicht zur Seite */
const SKIP = new Set(['design.json', 'alraune.json'])

const MIME: Record<string, string> = {
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.cjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.html': 'text/html', '.htm': 'text/html', '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv', '.xml': 'application/xml',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.ico': 'image/x-icon', '.bmp': 'image/bmp',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.wasm': 'application/wasm', '.pdf': 'application/pdf'
}
export const linkFileMime = (name: string): string => MIME[extname(name).toLowerCase()] ?? 'application/octet-stream'

/** Restbudget über den ganzen Link (mehrere Designs teilen es sich) */
export interface FileBudget {
  left: number
  count: number
}
export const newFileBudget = (): FileBudget => ({ left: LINK_FILES_TOTAL_BYTES, count: 0 })

/**
 * Dateien eines Versionsordners (Pfad relativ, „/“ als Trenner). skip: weitere Pfade, die schon im Link stehen (z. B.
 * das HTML der Boards bzw. der Seite selbst). Kleine Dateien zuerst, damit möglichst viele mitkommen.
 */
export function collectLinkFiles(root: string, budget: FileBudget, skip: ReadonlySet<string> = new Set()): { files: Record<string, LinkFile>; omitted: number } {
  const found: { rel: string; abs: string; size: number }[] = []
  const walk = (dir: string, rel: string, depth: number): void => {
    if (depth > MAX_DEPTH) return
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const name of names) {
      if (name.startsWith('.')) continue
      const abs = join(dir, name)
      const r = rel ? `${rel}/${name}` : name
      let st
      try {
        st = lstatSync(abs)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) continue
      // v2/, v3/ … neben der ersten Fassung sind andere Versionen, nicht Dateien dieser Seite
      if (st.isDirectory()) {
        if (!(depth === 0 && /^v\d+$/.test(name))) walk(abs, r, depth + 1)
      }
      else if (st.isFile() && !(depth === 0 && SKIP.has(name)) && !skip.has(r)) found.push({ rel: r, abs, size: st.size })
    }
  }
  walk(root, '', 0)
  found.sort((a, b) => a.size - b.size || a.rel.localeCompare(b.rel))
  const files: Record<string, LinkFile> = {}
  let omitted = 0
  for (const f of found) {
    if (f.size > LINK_FILE_EACH_MAX_BYTES || f.size > budget.left || budget.count >= MAX_FILES) {
      omitted++
      continue
    }
    let data: Buffer
    try {
      data = readFileSync(f.abs)
    } catch {
      omitted++
      continue
    }
    budget.left -= data.length
    budget.count++
    files[f.rel] = { t: linkFileMime(f.rel), d: data.toString('base64') }
  }
  return { files, omitted }
}
