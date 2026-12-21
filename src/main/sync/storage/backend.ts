// Speicher-Schnittstelle für „Nur Speicher“: ein Ort, an dem die eigenen Geräte verschlüsselte Dateien ablegen und
// lesen – ohne Server. Ziele: lokaler Ordner (damit auch iCloud Drive, Dropbox, Netzlaufwerke) und S3-kompatibler
// Bucket (s3.ts). Schreiben ist immer atomar: Ordner über Temp-Datei + rename, S3 über ein einzelnes PUT.
// Schlüssel (Pfade) sind relativ, getrennt durch „/“; kein „.“/„..“, keine Steuerzeichen oder „\“ (kein Ausbruch).
// Leerzeichen und Klammern sind erlaubt – nur damit Konfliktkopien („… (1).seg“) aufgeräumt werden können.
import { randomBytes } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { checkTestDiskFull } from '../disk'
import { t } from '@shared/i18n'

export interface StoreEntry {
  /** Datei- oder Ordnername (Ordner enden auf „/“) */
  name: string
  /** Noch nicht heruntergeladen (iCloud-Platzhalter „.<name>.icloud“) – später erneut versuchen */
  pending: boolean
}

export interface StoreBackend {
  readonly kind: 'folder' | 's3'
  /** Einträge direkt unter `dir` (leer, wenn es den Ordner nicht gibt) */
  list(dir: string): Promise<StoreEntry[]>
  /** Inhalt oder null (fehlt, noch nicht heruntergeladen, gerade nicht lesbar) */
  get(key: string): Promise<Uint8Array | null>
  /** Atomar schreiben: Leser sehen entweder den alten oder den ganzen neuen Inhalt */
  put(key: string, data: Uint8Array): Promise<void>
  delete(key: string): Promise<void>
  /** Alles unter `dir` löschen */
  deleteTree(dir: string): Promise<void>
}

// eslint-disable-next-line no-control-regex
const SEGMENT_RE = /^[^/\\\x00-\x1f]{1,200}$/

/** Nur saubere relative Schlüssel: kein Ausbruch aus dem Speicher-Ordner */
export function checkKey(key: string, allowEmpty = false): void {
  if (allowEmpty && key === '') return
  const parts = key.replace(/\/$/, '').split('/')
  if (!parts.length || parts.some((p) => !SEGMENT_RE.test(p) || p === '.' || p === '..')) throw new Error(t('Invalid storage path'))
}

/** Fehler, nach denen eine Datei als „noch nicht da“ gilt (Cloud-Ordner lädt nach, Netzlaufwerk hakt) */
const NOT_YET = new Set(['ENOENT', 'EAGAIN', 'ETIMEDOUT', 'EIO', 'EDEADLK', 'ECANCELED', 'EBUSY', 'ENOTCONN', 'EHOSTDOWN'])

/** iCloud legt für nicht geladene Dateien „.<name>.icloud“ an */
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
        // Temp-Dateien (eigenes Schreiben, andere Werkzeuge) und Systemdateien (.DS_Store) gehören nicht dazu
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
        // Platte voll o. Ä.: keine halbe Temp-Datei im (geteilten) Ordner zurücklassen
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
