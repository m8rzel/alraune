// Dateisystem-Helfer: Bäume einlesen, Prüfsummen (mit Cache nach Größe+Änderungszeit).
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, lstatSync, readdirSync, readlinkSync, statfsSync, statSync, type Stats } from 'node:fs'
import { dirname, join } from 'node:path'
import { DEFAULT_EXCLUDE_FILES, type ManifestEntry } from './types'

const hashCache = new Map<string, string>()

export function sha256Buffer(b: Buffer | string): string {
  return createHash('sha256').update(b).digest('hex')
}

export async function sha256File(abs: string, st?: Stats): Promise<string> {
  const s = st ?? lstatSync(abs)
  const key = `${abs}|${s.size}|${s.mtimeMs}|${s.ino}`
  const hit = hashCache.get(key)
  if (hit) return hit
  const h = createHash('sha256')
  await new Promise<void>((res, rej) => {
    createReadStream(abs)
      .on('data', (c) => h.update(c))
      .on('end', () => res())
      .on('error', rej)
  })
  const digest = h.digest('hex')
  if (hashCache.size > 200_000) hashCache.clear()
  hashCache.set(key, digest)
  return digest
}

export interface WalkOptions {
  excludeDirs: string[]
  excludeFiles?: string[]
  /** Nur diese Einträge der obersten Ebene (für Teilbäume wie Claude-Transkripte). */
  only?: string[]
}

export interface WalkedEntry {
  rel: string
  abs: string
  type: ManifestEntry['type']
  stat: Stats
}

/** Liest einen Baum rekursiv ein (ohne Symlinks zu folgen). Ordner werden mitgeliefert (auch leere). */
export function walkTree(root: string, opts: WalkOptions): WalkedEntry[] {
  const out: WalkedEntry[] = []
  if (!existsSync(root)) return out
  const exDirs = new Set(opts.excludeDirs)
  const exFiles = new Set(opts.excludeFiles ?? DEFAULT_EXCLUDE_FILES)
  const visit = (dirAbs: string, dirRel: string, top: boolean): void => {
    let names: string[]
    try {
      names = readdirSync(dirAbs)
    } catch {
      return
    }
    names.sort()
    for (const name of names) {
      if (top && opts.only && !opts.only.includes(name)) continue
      const abs = join(dirAbs, name)
      const rel = dirRel ? `${dirRel}/${name}` : name
      let st: Stats
      try {
        st = lstatSync(abs)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) out.push({ rel, abs, type: 'symlink', stat: st })
      else if (st.isDirectory()) {
        if (exDirs.has(name)) continue
        out.push({ rel, abs, type: 'dir', stat: st })
        visit(abs, rel, false)
      } else if (st.isFile()) {
        if (exFiles.has(name)) continue
        out.push({ rel, abs, type: 'file', stat: st })
      }
      // Sockets, FIFOs usw. werden übersprungen.
    }
  }
  visit(root, '', true)
  return out
}

export async function toManifestEntry(rootKey: string, w: WalkedEntry): Promise<ManifestEntry> {
  const path = w.rel ? `${rootKey}/${w.rel}` : rootKey
  const mode = w.stat.mode & 0o7777
  if (w.type === 'dir') return { path, type: 'dir', size: 0, sha256: '', mode }
  if (w.type === 'symlink') {
    const target = readlinkSync(w.abs)
    return { path, type: 'symlink', size: 0, sha256: sha256Buffer(target), mode, linkTarget: target }
  }
  return { path, type: 'file', size: w.stat.size, sha256: await sha256File(w.abs, w.stat), mode }
}

/** Hat die Datei am Ziel schon genau diesen Inhalt? */
export async function fileMatches(abs: string, size: number, sha: string): Promise<boolean> {
  try {
    const st = lstatSync(abs)
    if (!st.isFile() || st.size !== size) return false
    return (await sha256File(abs, st)) === sha
  } catch {
    return false
  }
}

/** Nächster existierender Ordner auf dem Weg nach oben (Zielordner gibt es vor dem Import oft noch nicht). */
function existingAncestor(p: string): string {
  let cur = p
  while (!existsSync(cur)) {
    const up = dirname(cur)
    if (up === cur) break
    cur = up
  }
  return cur
}

export interface VolumeSpace {
  /** Gerätenummer des Dateisystems (gleiches Volume = gleiche Nummer). */
  dev: number
  free: number
}

/**
 * Freier Platz auf dem Volume, auf dem `p` liegt (bzw. liegen wird).
 * LEITSTAND_HANDOFF_FREE_BYTES ersetzt den gemessenen Wert – nur zum Simulieren einer vollen Platte.
 */
export function volumeSpace(p: string, env: NodeJS.ProcessEnv = process.env): VolumeSpace {
  const dir = existingAncestor(p)
  const dev = statSync(dir).dev
  const fake = Number(env.LEITSTAND_HANDOFF_FREE_BYTES)
  if (env.LEITSTAND_HANDOFF_FREE_BYTES && Number.isFinite(fake) && fake >= 0) return { dev, free: fake }
  const fs = statfsSync(dir)
  return { dev, free: Number(fs.bavail) * Number(fs.bsize) }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}
