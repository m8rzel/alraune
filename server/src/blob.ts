// Speicher für große Dateien (Phase 2: Anhänge, Artefakte). Jetzt nur die Schnittstelle und eine Ordner-Umsetzung;
// S3 folgt. Noch nicht an Endpunkte angeschlossen.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface BlobStore {
  put(key: string, data: Uint8Array): Promise<void>
  get(key: string): Promise<Uint8Array | null>
  delete(key: string): Promise<void>
}

const KEY = /^[A-Za-z0-9_-]{1,128}$/

export function dirBlobStore(dir: string): BlobStore {
  const path = (key: string): string => {
    if (!KEY.test(key)) throw new Error('Ungültiger Blob-Schlüssel')
    return join(dir, key.slice(0, 2), key)
  }
  return {
    async put(key, data) {
      const p = path(key)
      await mkdir(join(dir, key.slice(0, 2)), { recursive: true })
      await writeFile(p, data)
    },
    async get(key) {
      try {
        return new Uint8Array(await readFile(path(key)))
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw e
      }
    },
    async delete(key) {
      await rm(path(key), { force: true })
    },
  }
}
