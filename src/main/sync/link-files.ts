// Files of a page or design for a read link (SERVER_FEATURE_LINK_FILES): everything from the version folder
// that the page can load in the app's preview – own modules, stylesheets, images, fonts, textures,
// 3D models, JSON, WebAssembly, audio and video. The web view embeds them in the frame (server/web/frame-vfs.js),
// so the page runs there exactly as in the app. Limits: per file and in total (the link stays below
// LINK_FILES_SNAPSHOT_MAX_BYTES); what does not fit is counted by filesOmitted. No symlinks, nothing hidden,
// nothing outside the version folder, no manifests.
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import type { LinkFile } from '@protocol'

/** Largest single file in the link (raw bytes) */
export const LINK_FILE_EACH_MAX_BYTES = 24 * 1024 * 1024
/** All files of a link together (raw bytes; in JSON base64 ×4/3) */
export const LINK_FILES_TOTAL_BYTES = 30 * 1024 * 1024
/** At most this many files per link and this deep in the version folder */
const MAX_FILES = 500
const MAX_DEPTH = 8

/** The app's manifests and overviews: do not belong to the page */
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

/** Remaining budget across the whole link (several designs share it) */
export interface FileBudget {
  left: number
  count: number
}
export const newFileBudget = (): FileBudget => ({ left: LINK_FILES_TOTAL_BYTES, count: 0 })

/**
 * Files of a version folder (path relative, "/" as separator). skip: further paths already in the link (e.g.
 * the HTML of the boards or of the page itself). Small files first so as many as possible make it in.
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
      // v2/, v3/ … next to the first version are other versions, not files of this page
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
