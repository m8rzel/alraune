// Files of designs in the sync: images, fonts and other files that boards use via relative path and that live in the
// version folder. Like message attachments, they go to the server encrypted in parts (FileSync, one key per
// file); the design's Yjs content contains only references (path → blob, key, size, checksum). The checksum is
// the local identifier: equal contents in the same project share a blob (the server sees nothing of this – the
// blob ID is random, not derived from the content). Other devices fetch the files into a cache
// (<dataDir>/design-assets/<project>/<sha256>) and place them at the expected location in the current version folder;
// until then the preview shows a placeholder for images. Rules for paths and limits: src/shared/design-assets.ts.
import { randomBytes } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { b64, newKey } from '@protocol'
import {
  DESIGN_ASSET_MAX_BYTES,
  DESIGN_ASSET_MAX_DEPTH,
  DESIGN_ASSETS_MAX_FILES,
  DESIGN_ASSETS_MAX_TOTAL,
  DESIGN_IMAGE_EXTS,
  assetExt,
  cleanAssetPath,
  type DesignAssetRef
} from '@shared/design-assets'
import { partsOf } from '@shared/synced-files'
import type { Repo } from '../db/repo'
import { PART_PLAIN, sha256File, type FileSync } from './files'
import { t } from '@shared/i18n'

const DESIGN_FILE = 'design.json'
const PROJECT_ID_RE = /^[A-Za-z0-9_-]{1,80}$/
const SHA_RE = /^[0-9a-f]{64}$/

/** Identifier of the transfer rows (sync_files.message_id) for a design's files */
export const assetOwner = (artifactId: string): string => `design:${artifactId}`

/** Version folder of a design (null: not a design) */
export function designVersionDir(dataDir: string, kind: string, path: string): string | null {
  if (kind !== 'html') return null
  const dir = join(dataDir, 'artifacts', dirname(path))
  return existsSync(join(dir, DESIGN_FILE)) ? dir : null
}

/**
 * Version folder of a PDF artifact that goes along as a page (null: not a PDF or not in its own version folder
 * v<n> – there might be other files that must not go along). The PDF file is the only asset.
 */
export function pdfVersionDir(dataDir: string, kind: string, path: string): string | null {
  if (kind !== 'file' || !/\.pdf$/i.test(path)) return null
  const dir = join(dataDir, 'artifacts', dirname(path))
  return /^v\d{1,6}$/.test(basename(dir)) && existsSync(dir) ? dir : null
}

/** Folder whose files go along as assets: version folder of a design or of a PDF */
export const assetDirOf = (dataDir: string, kind: string, path: string): string | null => designVersionDir(dataDir, kind, path) ?? pdfVersionDir(dataDir, kind, path)

export interface ScannedAsset {
  /** Path relative to the version folder (with /) */
  path: string
  abs: string
  size: number
  /** Size:modification time – unchanged → checksum need not be recomputed */
  stat: string
}

const statOf = (size: number, mtimeMs: number): string => `${size}:${Math.round(mtimeMs)}`

/**
 * Files of a version folder that can go along as assets: valid path (shared/design-assets), no
 * symlinks (not on the way either), nothing hidden, no boards. skipped: too large or above the limits per
 * design – stay on this device.
 */
export function scanAssets(dir: string): { assets: ScannedAsset[]; skipped: ScannedAsset[] } {
  const found: ScannedAsset[] = []
  const walk = (abs: string, rel: string, depth: number) => {
    let entries: import('node:fs').Dirent[]
    try {
      entries = readdirSync(abs, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.isSymbolicLink() || e.name.startsWith('.')) continue
      const r = rel ? `${rel}/${e.name}` : e.name
      const p = join(abs, e.name)
      if (e.isDirectory()) {
        if (depth + 1 < DESIGN_ASSET_MAX_DEPTH) walk(p, r, depth + 1)
        continue
      }
      if (!e.isFile() || cleanAssetPath(r) !== r) continue
      try {
        const st = lstatSync(p)
        if (st.isFile()) found.push({ path: r, abs: p, size: st.size, stat: statOf(st.size, st.mtimeMs) })
      } catch {
        /* gone in the meantime */
      }
    }
  }
  walk(dir, '', 0)
  found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const assets: ScannedAsset[] = []
  const skipped: ScannedAsset[] = []
  const lower = new Set<string>()
  let total = 0
  for (const f of found) {
    if (lower.has(f.path.toLowerCase())) continue
    lower.add(f.path.toLowerCase())
    if (f.size > DESIGN_ASSET_MAX_BYTES || assets.length >= DESIGN_ASSETS_MAX_FILES || total + f.size > DESIGN_ASSETS_MAX_TOTAL) {
      skipped.push(f)
      continue
    }
    total += f.size
    assets.push(f)
  }
  return { assets, skipped }
}

/**
 * Target path for an asset in a folder: valid path, stays in the folder, no existing part of the way is a
 * symlink (otherwise one could write out of the folder via a link). null: not allowed.
 */
export function safeAssetTarget(root: string, raw: string): string | null {
  const path = cleanAssetPath(raw)
  if (!path) return null
  const base = resolve(root)
  const target = resolve(base, ...path.split('/'))
  if (!target.startsWith(base + sep)) return null
  let cur = base
  for (const seg of path.split('/')) {
    cur = join(cur, seg)
    try {
      if (lstatSync(cur).isSymbolicLink()) return null
    } catch {
      break // from here on nothing exists yet
    }
  }
  return target
}

export const assetCacheDir = (dataDir: string, projectId: string): string => join(dataDir, 'design-assets', projectId)
export function assetCachePath(dataDir: string, projectId: string, sha: string): string | null {
  return PROJECT_ID_RE.test(projectId) && SHA_RE.test(sha) ? join(assetCacheDir(dataDir, projectId), sha) : null
}

interface AssetRow {
  artifact_id: string
  path: string
  sha256: string
  size: number
  stat: string
  blob_id: string
  file_key: string
  part_size: number
}

const refOf = (r: AssetRow): DesignAssetRef => ({ b: r.blob_id, k: r.file_key, s: r.size, h: r.sha256, p: r.part_size })

function rowsOf(repo: Repo, artifactId: string): Map<string, AssetRow> {
  const rows = repo.db.prepare('SELECT * FROM sync_design_assets WHERE artifact_id = ?').all(artifactId) as AssetRow[]
  return new Map(rows.map((r) => [r.path, r]))
}

/**
 * References of a design's local state (for the Yjs content): existing files with known checksum and
 * expected ones not yet fetched. Files never hashed are missing (the next preparation picks them up); a file
 * that was hashed here and is now missing is deleted. undefined: none.
 */
export function assetRefsFor(repo: Repo, artifactId: string, dir: string): Record<string, DesignAssetRef> | undefined {
  const rows = rowsOf(repo, artifactId)
  if (!rows.size) return undefined
  const out: Record<string, DesignAssetRef> = {}
  const present = new Set<string>()
  for (const f of scanAssets(dir).assets) {
    present.add(f.path)
    const r = rows.get(f.path)
    if (r) out[f.path] = refOf(r)
  }
  for (const r of rows.values()) if (!r.stat && !present.has(r.path) && cleanAssetPath(r.path)) out[r.path] = refOf(r)
  return Object.keys(out).length ? out : undefined
}

/** Part of a design's fingerprint: files in the folder (and whether their checksum is known) plus expected ones */
export function assetStamp(repo: Repo, artifactId: string, dir: string): string {
  const rows = rowsOf(repo, artifactId)
  const files = scanAssets(dir).assets.map((f) => `${f.path}=${f.stat}${rows.get(f.path)?.stat === f.stat ? 'h' : '-'}`)
  const expected = [...rows.values()].filter((r) => !r.stat).map((r) => `${r.path}~${r.sha256.slice(0, 12)}`)
  return [...files, ...expected].sort().join(',')
}

/** Copy a file, timestamps stay (then the fingerprint in the table also stays valid) */
const copyKeep = (from: string, to: string): void => {
  mkdirSync(dirname(to), { recursive: true })
  cpSync(from, to, { preserveTimestamps: true, dereference: false })
}

/**
 * New version from the sync (writeLocal), still in the temp folder: put files in according to the references – from the
 * cache or unchanged from the previous version. What is locally new here (not yet hashed, thus never in the
 * sync) moves along as well; what was in the sync and is missing from the references was deleted elsewhere.
 */
export function stageAssets(
  repo: Repo,
  dataDir: string,
  projectId: string,
  artifactId: string,
  prevDir: string | null,
  staged: string,
  assets: Record<string, DesignAssetRef>
): void {
  const rows = rowsOf(repo, artifactId)
  const lower = new Set(Object.keys(assets).map((p) => p.toLowerCase()))
  for (const [path, ref] of Object.entries(assets)) {
    const target = safeAssetTarget(staged, path)
    if (!target) continue
    const cache = assetCachePath(dataDir, projectId, ref.h)
    let src: string | null = null
    if (cache && existsSync(cache) && statSync(cache).size === ref.s) src = cache
    else if (prevDir) {
      const row = rows.get(path)
      const old = safeAssetTarget(prevDir, path)
      if (row && row.sha256 === ref.h && row.stat && old) {
        try {
          const st = lstatSync(old)
          if (st.isFile() && statOf(st.size, st.mtimeMs) === row.stat) src = old
        } catch {
          /* not there */
        }
      }
    }
    if (src) copyKeep(src, target)
  }
  if (!prevDir) return
  const scan = scanAssets(prevDir)
  for (const f of [...scan.assets, ...scan.skipped]) {
    if (f.path in assets || lower.has(f.path.toLowerCase()) || rows.has(f.path)) continue
    const target = safeAssetTarget(staged, f.path)
    if (target && !existsSync(target)) copyKeep(f.abs, target)
  }
}

/**
 * After writing the version: bring the table in line with the references; whatever is still missing is scheduled for fetching (row in
 * sync_files, visible in the transfers overview).
 */
export function recordAssets(repo: Repo, dataDir: string, projectId: string, artifactId: string, dir: string, assets: Record<string, DesignAssetRef>): void {
  const db = repo.db
  const now = new Date().toISOString()
  const upsert = db.prepare(
    'INSERT INTO sync_design_assets (artifact_id, path, sha256, size, stat, blob_id, file_key, part_size) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(artifact_id, path) DO UPDATE SET sha256 = excluded.sha256, size = excluded.size, stat = excluded.stat, blob_id = excluded.blob_id, file_key = excluded.file_key, part_size = excluded.part_size'
  )
  const fetch = db.prepare(
    "INSERT OR IGNORE INTO sync_files (blob_id, direction, project_id, message_id, path, name, size, sha256, file_key, part_size, parts, done_parts, state, error, updated_at) VALUES (?, 'down', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'pending', NULL, ?)"
  )
  db.transaction(() => {
    for (const r of rowsOf(repo, artifactId).values()) if (!(r.path in assets)) db.prepare('DELETE FROM sync_design_assets WHERE artifact_id = ? AND path = ?').run(artifactId, r.path)
    for (const [path, ref] of Object.entries(assets)) {
      const target = safeAssetTarget(dir, path)
      if (!target) continue
      let st = ''
      try {
        const s = lstatSync(target)
        if (s.isFile()) st = statOf(s.size, s.mtimeMs)
      } catch {
        /* still missing */
      }
      upsert.run(artifactId, path, ref.h, ref.s, st, ref.b, ref.k, ref.p)
      const cache = assetCachePath(dataDir, projectId, ref.h)
      if (!st && cache && !existsSync(cache)) fetch.run(ref.b, projectId, assetOwner(artifactId), cache, basename(path), ref.s, ref.h, ref.k, ref.p, partsOf(ref.s, ref.p), now)
    }
  })()
}

/** Is this file (path relative to the version folder) expected by the sync and not there yet? */
export function expectedAsset(repo: Repo, artifactId: string, rel: string): boolean {
  if (!cleanAssetPath(rel)) return false
  return !!repo.db.prepare("SELECT 1 FROM sync_design_assets WHERE artifact_id = ? AND path = ? AND stat = ''").get(artifactId, rel)
}

/** Placeholder for an image that is still being fetched (the preview delivers it instead of "not found") */
export function assetPlaceholder(rel: string): string | null {
  if (!DESIGN_IMAGE_EXTS.has(assetExt(rel))) return null
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200" preserveAspectRatio="xMidYMid slice"><rect width="320" height="200" fill="#ececef"/><g fill="none" stroke="#a1a1aa" stroke-width="3" stroke-linejoin="round"><rect x="128" y="62" width="64" height="48" rx="6"/><path d="M134 104l16-18 12 12 8-8 16 14"/></g><text x="160" y="140" text-anchor="middle" font-family="-apple-system,system-ui,sans-serif" font-size="13" fill="#71717a">${t('Transferring image …').replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`)}</text></svg>`
}

/** Take over existing files of a version folder into a new one (local editing: changeDesign) */
export function carryAssets(fromDir: string, toDir: string): void {
  const scan = scanAssets(fromDir)
  for (const f of [...scan.assets, ...scan.skipped]) {
    const target = safeAssetTarget(toDir, f.path)
    if (target && !existsSync(target)) copyKeep(f.abs, target)
  }
}

export interface DesignAssetDeps {
  repo: Repo
  dataDir: string
  files: FileSync
  /** A project's files have arrived (reload the UI) */
  emitApplied: (projectId: string) => void
}

interface DesignRow {
  id: string
  kind: string
  path: string
}

export class DesignAssetSync {
  constructor(private deps: DesignAssetDeps) {}

  private get db() {
    return this.deps.repo.db
  }

  private designs(projectId: string): { id: string; dir: string }[] {
    const rows = this.db.prepare("SELECT id, kind, path FROM artifacts WHERE project_id = ? AND kind IN ('html', 'file')").all(projectId) as DesignRow[]
    const out: { id: string; dir: string }[] = []
    for (const r of rows) {
      const dir = assetDirOf(this.deps.dataDir, r.kind, r.path)
      if (dir) out.push({ id: r.id, dir })
    }
    return out
  }

  /** Already known reference for this content in the project (own upload or fetched from elsewhere): do not upload twice */
  private refBySha(projectId: string, sha: string): DesignAssetRef | null {
    const r = this.db
      .prepare('SELECT d.* FROM sync_design_assets d JOIN artifacts a ON a.id = d.artifact_id WHERE a.project_id = ? AND d.sha256 = ? LIMIT 1')
      .get(projectId, sha) as AssetRow | undefined
    if (r) return refOf(r)
    const f = this.db
      .prepare("SELECT blob_id, file_key, size, sha256, part_size FROM sync_files WHERE project_id = ? AND sha256 = ? AND message_id LIKE 'design:%' AND state IN ('pending', 'done') LIMIT 1")
      .get(projectId, sha) as { blob_id: string; file_key: string; size: number; sha256: string; part_size: number } | undefined
    return f ? { b: f.blob_id, k: f.file_key, s: f.size, h: f.sha256, p: f.part_size } : null
  }

  /**
   * Capture the files of a project's designs: hash new or changed ones, copy them into the cache and – if
   * the content has no blob in the project yet – schedule them for upload. Afterwards readLocal knows their references.
   */
  async prepare(projectId: string): Promise<void> {
    if (!PROJECT_ID_RE.test(projectId)) return
    const upsert = this.db.prepare(
      'INSERT INTO sync_design_assets (artifact_id, path, sha256, size, stat, blob_id, file_key, part_size) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(artifact_id, path) DO UPDATE SET sha256 = excluded.sha256, size = excluded.size, stat = excluded.stat, blob_id = excluded.blob_id, file_key = excluded.file_key, part_size = excluded.part_size'
    )
    for (const d of this.designs(projectId)) {
      const rows = rowsOf(this.deps.repo, d.id)
      const scan = scanAssets(d.dir)
      for (const f of scan.assets) {
        const row = rows.get(f.path)
        if (row?.stat === f.stat) continue
        // First copy into the cache and hash the copy: what goes up does not change anymore
        const cacheDir = assetCacheDir(this.deps.dataDir, projectId)
        await mkdir(cacheDir, { recursive: true })
        const tmp = join(cacheDir, `.neu-${randomBytes(6).toString('hex')}`)
        let sha: string
        try {
          await copyFile(f.abs, tmp)
          const st = await stat(tmp)
          if (st.size > DESIGN_ASSET_MAX_BYTES) throw new Error(t('too large'))
          sha = await sha256File(tmp)
          const cache = assetCachePath(this.deps.dataDir, projectId, sha)!
          if (existsSync(cache)) await rm(tmp, { force: true })
          else await rename(tmp, cache)
        } catch {
          await rm(tmp, { force: true })
          continue
        }
        const size = statSync(assetCachePath(this.deps.dataDir, projectId, sha)!).size
        let ref = row && row.sha256 === sha ? refOf(row) : this.refBySha(projectId, sha)
        if (!ref) {
          ref = { b: randomBytes(16).toString('base64url'), k: b64(await newKey()), s: size, h: sha, p: PART_PLAIN }
          this.db
            .prepare(
              "INSERT INTO sync_files (blob_id, direction, project_id, message_id, path, name, size, sha256, file_key, part_size, parts, done_parts, state, error, updated_at) VALUES (?, 'up', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'pending', NULL, ?)"
            )
            .run(ref.b, projectId, assetOwner(d.id), assetCachePath(this.deps.dataDir, projectId, sha), basename(f.path), size, sha, ref.k, ref.p, partsOf(size, ref.p), new Date().toISOString())
        }
        upsert.run(d.id, f.path, sha, size, f.stat, ref.b, ref.k, ref.p)
      }
      // Too large or above the limits: show once in the overview, stays on this device
      for (const f of scan.skipped) {
        this.db
          .prepare(
            "INSERT OR IGNORE INTO sync_files (blob_id, direction, project_id, message_id, path, name, size, sha256, file_key, part_size, parts, done_parts, state, error, updated_at) VALUES (?, 'up', ?, ?, ?, ?, ?, '', '', ?, 1, 0, 'skipped', ?, ?)"
          )
          .run(randomBytes(16).toString('base64url'), projectId, assetOwner(d.id), f.abs, basename(f.path), f.size, PART_PLAIN, f.size > DESIGN_ASSET_MAX_BYTES ? t('Too large to sync') : t('Too large to sync (limit per design)'), new Date().toISOString())
      }
    }
  }

  /** Upload scheduled design files (network errors throw: the next sync continues) */
  async upload(objectId: string, projectId: string): Promise<void> {
    const rows = this.db
      .prepare("SELECT blob_id FROM sync_files WHERE project_id = ? AND direction = 'up' AND state = 'pending' AND message_id LIKE 'design:%' ORDER BY updated_at")
      .all(projectId) as { blob_id: string }[]
    for (const r of rows) await this.deps.files.transfer(r.blob_id, objectId)
  }

  /** Fetch expected files and put them in their place */
  async download(projectId: string): Promise<void> {
    if (!PROJECT_ID_RE.test(projectId)) return
    this.place(projectId)
    const rows = this.db
      .prepare("SELECT blob_id FROM sync_files WHERE project_id = ? AND direction = 'down' AND state = 'pending' AND message_id LIKE 'design:%' ORDER BY updated_at")
      .all(projectId) as { blob_id: string }[]
    let got = false
    for (const r of rows) if ((await this.deps.files.transfer(r.blob_id)) === 'done') got = true
    if (got) this.place(projectId)
  }

  /**
   * Put fetched files into the current version folder of their design (only where they are expected and nothing
   * is there yet). true: something placed.
   */
  place(projectId: string): boolean {
    const rows = this.db
      .prepare("SELECT d.*, a.kind AS kind, a.path AS art_path FROM sync_design_assets d JOIN artifacts a ON a.id = d.artifact_id WHERE a.project_id = ? AND d.stat = ''")
      .all(projectId) as (AssetRow & { kind: string; art_path: string })[]
    let placed = false
    for (const r of rows) {
      const cache = assetCachePath(this.deps.dataDir, projectId, r.sha256)
      const dir = assetDirOf(this.deps.dataDir, r.kind, r.art_path)
      if (!cache || !dir || !existsSync(cache)) continue
      const target = safeAssetTarget(dir, r.path)
      if (!target) continue
      // first next to it, then rename: never a half file at the expected location
      const tmp = `${target}.teil-${randomBytes(4).toString('hex')}`
      try {
        if (!existsSync(target)) {
          mkdirSync(dirname(target), { recursive: true })
          copyFileSync(cache, tmp)
          renameSync(tmp, target)
        }
        const st = lstatSync(target)
        if (!st.isFile()) continue
        this.db.prepare('UPDATE sync_design_assets SET stat = ? WHERE artifact_id = ? AND path = ?').run(statOf(st.size, st.mtimeMs), r.artifact_id, r.path)
        placed = true
      } catch (e) {
        console.warn('[sync] File of a design not stored:', e instanceof Error ? e.message : e)
        rmSync(tmp, { force: true })
      }
    }
    if (placed) this.deps.emitApplied(projectId)
    return placed
  }
}
