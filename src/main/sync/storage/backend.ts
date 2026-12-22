// Storage interface for "Storage only": a place where one's own devices store and read encrypted files
// – without a server. Targets: local folder (thus also iCloud Drive, Dropbox, network drives) and S3-compatible
// bucket (s3.ts). Writing is always atomic: folder via temp file + rename, S3 via a single PUT.
// Keys (paths) are relative, separated by "/"; no "."/"..", no control characters or "\" (no escape).
// Spaces and parentheses are allowed – only so that conflict copies ("… (1).seg") can be cleaned up.
import { randomBytes } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { checkTestDiskFull } from '../disk'
import { t } from '@shared/i18n'

export interface StoreEntry {
  /** File or folder name (folders end with "/") */
  name: string
  /** Not downloaded yet (iCloud placeholder ".<name>.icloud") – retry later */
  pending: boolean
}

export interface StoreBackend {
  readonly kind: 'folder' | 's3'
  /** Entries directly under `dir` (empty if the folder does not exist) */
  list(dir: string): Promise<StoreEntry[]>
  /** Content or null (missing, not downloaded yet, currently not readable) */
  get(key: string): Promise<Uint8Array | null>
  /** Write atomically: readers see either the old or the whole new content */
  put(key: string, data: Uint8Array): Promise<void>
  delete(key: string): Promise<void>
  /** Delete everything under `dir` */
  deleteTree(dir: string): Promise<void>
}

// eslint-disable-next-line no-control-regex
const SEGMENT_RE = /^[^/\\\x00-\x1f]{1,200}$/

/** Only clean relative keys: no escape from the storage folder */
export function checkKey(key: string, allowEmpty = false): void {
  if (allowEmpty && key === '') return
  const parts = key.replace(/\/$/, '').split('/')
  if (!parts.length || parts.some((p) => !SEGMENT_RE.test(p) || p === '.' || p === '..')) throw new Error(t('Invalid storage path'))
}

/** Errors after which a file counts as "not there yet" (cloud folder is downloading, network drive is stuck) */
const NOT_YET = new Set(['ENOENT', 'EAGAIN', 'ETIMEDOUT', 'EIO', 'EDEADLK', 'ECANCELED', 'EBUSY', 'ENOTCONN', 'EHOSTDOWN'])

/** iCloud creates ".<name>.icloud" for files not downloaded */
const ICLOUD_RE = /^\.(.+)\.icloud$/

export function folderBackend(root: string): StoreBackend {
  const abs = (key: string): string => {
    checkKey(key, true)
    return key ? join(root, ...key.replace(/\/$/, '').split('/')) : root
  }
  return {
    kind: 'folder',
    async list(dir) {
      let ents
      try {
        ents = await readdir(abs(dir), { withFileTypes: true })
      } catch (e) {
        if (NOT_YET.has((e as NodeJS.ErrnoException).code ?? '') || (e as NodeJS.ErrnoException).code === 'ENOTDIR') return []
        throw e
      }
      const out: StoreEntry[] = []
      for (const d of ents) {
        const ic = ICLOUD_RE.exec(d.name)
        if (ic) {
          out.push({ name: ic[1], pending: true })
          continue
        }
        // Temp files (own writes, other tools) and system files (.DS_Store) do not belong to it
        if (d.name.startsWith('.')) continue
        out.push({ name: d.isDirectory() ? `${d.name}/` : d.name, pending: false })
      }
      return out
    },
    async get(key) {
      try {
        return new Uint8Array(await readFile(abs(key)))
      } catch (e) {
        if (NOT_YET.has((e as NodeJS.ErrnoException).code ?? '') || (e as NodeJS.ErrnoException).code === 'EISDIR') return null
        throw e
      }
    },
    async put(key, data) {
      const target = abs(key)
      await mkdir(dirname(target), { recursive: true })
      const tmp = join(dirname(target), `.tmp-${randomBytes(8).toString('hex')}`)
      const fh = await open(tmp, 'w', 0o600)
      try {
        try {
          checkTestDiskFull(target)
          await fh.writeFile(data)
          await fh.sync()
        } finally {
          await fh.close()
        }
        await rename(tmp, target)
      } catch (e) {
        // Disk full or similar: do not leave a half temp file behind in the (shared) folder
        await rm(tmp, { force: true })
        throw e
      }
    },
    async delete(key) {
      await rm(abs(key), { force: true })
    },
    async deleteTree(dir) {
      checkKey(dir)
      await rm(abs(dir), { recursive: true, force: true })
    }
  }
}
