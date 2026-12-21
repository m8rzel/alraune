// Dateien von Designs im Abgleich: Bilder, Schriften und andere Dateien, die Boards per relativem Pfad nutzen und im
// Versionsordner liegen. Sie gehen wie Nachrichten-Anhänge verschlüsselt in Teilen zum Server (FileSync, ein Schlüssel je
// Datei); im Yjs-Inhalt des Designs stehen nur Verweise (Pfad → Blob, Schlüssel, Größe, Prüfsumme). Die Prüfsumme ist
// lokal die Kennung: gleiche Inhalte im selben Projekt teilen sich einen Blob (der Server sieht davon nichts – die
// Blob-Kennung ist zufällig, nicht aus dem Inhalt abgeleitet). Andere Geräte holen die Dateien in einen Zwischenspeicher
// (<dataDir>/design-assets/<projekt>/<sha256>) und legen sie an der erwarteten Stelle im aktuellen Versionsordner ab;
// bis dahin zeigt die Vorschau für Bilder einen Platzhalter. Regeln für Pfade und Grenzen: src/shared/design-assets.ts.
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

/** Kennung der Übertragungszeilen (sync_files.message_id) für Dateien eines Designs */
export const assetOwner = (artifactId: string): string => `design:${artifactId}`

/** Versionsordner eines Designs (null: kein Design) */
export function designVersionDir(dataDir: string, kind: string, path: string): string | null {
  if (kind !== 'html') return null
  const dir = join(dataDir, 'artifacts', dirname(path))
  return existsSync(join(dir, DESIGN_FILE)) ? dir : null
}

/**
 * Versionsordner eines PDF-Artefakts, das als Seite mitgeht (null: kein PDF oder nicht in einem eigenen Versionsordner
 * v<n> – dort lägen womöglich andere Dateien, die nicht mitgehen dürfen). Die PDF-Datei ist das einzige Asset.
 */
export function pdfVersionDir(dataDir: string, kind: string, path: string): string | null {
  if (kind !== 'file' || !/\.pdf$/i.test(path)) return null
  const dir = join(dataDir, 'artifacts', dirname(path))
  return /^v\d{1,6}$/.test(basename(dir)) && existsSync(dir) ? dir : null
}

/** Ordner, dessen Dateien als Assets mitgehen: Versionsordner eines Designs oder eines PDFs */
export const assetDirOf = (dataDir: string, kind: string, path: string): string | null => designVersionDir(dataDir, kind, path) ?? pdfVersionDir(dataDir, kind, path)

export interface ScannedAsset {
  /** Pfad relativ zum Versionsordner (mit /) */
  path: string
  abs: string
  size: number
  /** Größe:Änderungszeit – unverändert → Prüfsumme muss nicht neu gerechnet werden */
  stat: string
}

const statOf = (size: number, mtimeMs: number): string => `${size}:${Math.round(mtimeMs)}`

/**
 * Dateien eines Versionsordners, die als Asset mitgehen können: gültiger Pfad (shared/design-assets), keine
 * Verknüpfungen (auch nicht auf dem Weg), nichts Verstecktes, keine Boards. skipped: zu groß oder über den Grenzen je
 * Design – bleiben auf diesem Gerät.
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
        /* inzwischen weg */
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
 * Zielpfad für ein Asset in einem Ordner: gültiger Pfad, bleibt im Ordner, kein vorhandener Teil des Wegs ist eine
 * Verknüpfung (sonst ließe sich über einen Link aus dem Ordner hinaus schreiben). null: nicht erlaubt.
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
      break // ab hier gibt es noch nichts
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
 * Verweise des lokalen Stands eines Designs (für den Yjs-Inhalt): vorhandene Dateien mit bekannter Prüfsumme und
 * erwartete, noch nicht geholte. Noch nie gehashte Dateien fehlen (die nächste Vorbereitung nimmt sie auf); eine Datei,
 * die hier gehasht war und jetzt fehlt, ist gelöscht. undefined: keine.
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

/** Teil des Fingerabdrucks eines Designs: Dateien im Ordner (und ob ihre Prüfsumme bekannt ist) plus erwartete */
export function assetStamp(repo: Repo, artifactId: string, dir: string): string {
  const rows = rowsOf(repo, artifactId)
  const files = scanAssets(dir).assets.map((f) => `${f.path}=${f.stat}${rows.get(f.path)?.stat === f.stat ? 'h' : '-'}`)
  const expected = [...rows.values()].filter((r) => !r.stat).map((r) => `${r.path}~${r.sha256.slice(0, 12)}`)
  return [...files, ...expected].sort().join(',')
}

/** Datei kopieren, Zeitstempel bleiben (dann bleibt auch der Fingerabdruck in der Tabelle gültig) */
const copyKeep = (from: string, to: string): void => {
  mkdirSync(dirname(to), { recursive: true })
  cpSync(from, to, { preserveTimestamps: true, dereference: false })
}

/**
 * Neue Version aus dem Abgleich (writeLocal), noch im Zwischenordner: Dateien laut Verweisen hineinlegen – aus dem
 * Zwischenspeicher oder unverändert aus der bisherigen Version. Was hier lokal neu ist (noch nicht gehasht, also nie im
 * Abgleich gewesen), wandert ebenfalls mit; was im Abgleich war und in den Verweisen fehlt, ist anderswo gelöscht.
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
          /* nicht da */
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
 * Nach dem Schreiben der Version: Tabelle auf die Verweise bringen; was noch fehlt, wird zum Holen vorgemerkt (Zeile in
 * sync_files, sichtbar in der Übersicht der Übertragungen).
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
        /* fehlt noch */
      }
      upsert.run(artifactId, path, ref.h, ref.s, st, ref.b, ref.k, ref.p)
      const cache = assetCachePath(dataDir, projectId, ref.h)
      if (!st && cache && !existsSync(cache)) fetch.run(ref.b, projectId, assetOwner(artifactId), cache, basename(path), ref.s, ref.h, ref.k, ref.p, partsOf(ref.s, ref.p), now)
    }
  })()
}

/** Wird diese Datei (Pfad relativ zum Versionsordner) vom Abgleich erwartet und ist noch nicht da? */
export function expectedAsset(repo: Repo, artifactId: string, rel: string): boolean {
  if (!cleanAssetPath(rel)) return false
  return !!repo.db.prepare("SELECT 1 FROM sync_design_assets WHERE artifact_id = ? AND path = ? AND stat = ''").get(artifactId, rel)
}

/** Platzhalter für ein Bild, das noch geholt wird (die Vorschau liefert ihn statt „nicht gefunden“) */
export function assetPlaceholder(rel: string): string | null {
  if (!DESIGN_IMAGE_EXTS.has(assetExt(rel))) return null
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200" preserveAspectRatio="xMidYMid slice"><rect width="320" height="200" fill="#ececef"/><g fill="none" stroke="#a1a1aa" stroke-width="3" stroke-linejoin="round"><rect x="128" y="62" width="64" height="48" rx="6"/><path d="M134 104l16-18 12 12 8-8 16 14"/></g><text x="160" y="140" text-anchor="middle" font-family="-apple-system,system-ui,sans-serif" font-size="13" fill="#71717a">${t('Transferring image …').replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`)}</text></svg>`
}

/** Vorhandene Dateien eines Versionsordners in einen neuen übernehmen (lokales Bearbeiten: changeDesign) */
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
  /** Dateien eines Projekts sind angekommen (Oberfläche neu laden) */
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

  /** Schon bekannter Verweis für diesen Inhalt im Projekt (eigener Upload oder von anderswo geholt): nicht doppelt hochladen */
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
   * Dateien der Designs eines Projekts erfassen: neue oder geänderte hashen, in den Zwischenspeicher kopieren und – wenn
   * der Inhalt im Projekt noch keinen Blob hat – zum Hochladen vormerken. Danach kennt readLocal ihre Verweise.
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
        // Erst in den Zwischenspeicher kopieren und die Kopie hashen: was hochgeht, ändert sich nicht mehr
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
      // Zu groß oder über den Grenzen: einmal in der Übersicht zeigen, bleibt auf diesem Gerät
      for (const f of scan.skipped) {
        this.db
          .prepare(
            "INSERT OR IGNORE INTO sync_files (blob_id, direction, project_id, message_id, path, name, size, sha256, file_key, part_size, parts, done_parts, state, error, updated_at) VALUES (?, 'up', ?, ?, ?, ?, ?, '', '', ?, 1, 0, 'skipped', ?, ?)"
          )
          .run(randomBytes(16).toString('base64url'), projectId, assetOwner(d.id), f.abs, basename(f.path), f.size, PART_PLAIN, f.size > DESIGN_ASSET_MAX_BYTES ? t('Too large to sync') : t('Too large to sync (limit per design)'), new Date().toISOString())
      }
    }
  }

  /** Vorgemerkte Dateien der Designs hochladen (Netzfehler werfen: nächster Abgleich macht weiter) */
  async upload(objectId: string, projectId: string): Promise<void> {
    const rows = this.db
      .prepare("SELECT blob_id FROM sync_files WHERE project_id = ? AND direction = 'up' AND state = 'pending' AND message_id LIKE 'design:%' ORDER BY updated_at")
      .all(projectId) as { blob_id: string }[]
    for (const r of rows) await this.deps.files.transfer(r.blob_id, objectId)
  }

  /** Erwartete Dateien holen und an ihre Stelle legen */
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
   * Geholte Dateien in den aktuellen Versionsordner ihres Designs legen (nur, wo sie erwartet werden und noch nichts
   * liegt). true: etwas abgelegt.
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
      // erst daneben, dann umbenennen: nie eine halbe Datei an der erwarteten Stelle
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
