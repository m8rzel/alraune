// Volle Platte beim Abgleich: erkennen, klar melden, nichts Halbes liegen lassen und später weitermachen.
//
// Testschalter (nur Test-Instanzen, LEITSTAND_TEST=1): zeigt LEITSTAND_TEST_DISK_FULL auf eine Datei und gibt es sie,
// scheitern Schreibzugriffe des Abgleichs mit ENOSPC – steht in der Datei ein Pfad, nur darunter. So lässt sich „Platte
// fast voll“ nachstellen, ohne eine Platte zu füllen; Datei löschen = Platz wieder frei.
import { existsSync, readFileSync } from 'node:fs'
import { t } from '@shared/i18n'

export function noSpaceMessage(): string {
  return t('There is no space left on this device – please free up storage; syncing will then continue on its own')
}

/** Fehler „kein Platz“: Dateisystem (ENOSPC, EDQUOT) oder SQLite (Datenbank bzw. Platte voll) */
export function isNoSpace(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false
  const code = (e as { code?: unknown }).code
  if (code === 'ENOSPC' || code === 'EDQUOT' || code === 'SQLITE_FULL') return true
  const msg = e instanceof Error ? e.message : ''
  return /\bENOSPC\b|no space left on device|database or disk is full/i.test(msg)
}

/** Fehler für eine (nachgestellte) volle Platte, wie ihn Node liefert */
export function noSpaceError(path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`ENOSPC: no space left on device, write '${path}'`), { code: 'ENOSPC', errno: -28, syscall: 'write', path })
}

/** Testschalter prüfen (siehe oben); außerhalb von Test-Instanzen nie */
export function checkTestDiskFull(path: string, env: NodeJS.ProcessEnv = process.env): void {
  if (env.LEITSTAND_TEST !== '1' || !env.LEITSTAND_TEST_DISK_FULL) return
  const flag = env.LEITSTAND_TEST_DISK_FULL
  if (!existsSync(flag)) return
  let prefix = ''
  try {
    prefix = readFileSync(flag, 'utf8').trim()
  } catch {
    /* leer: überall */
  }
  if (!prefix || path.startsWith(prefix)) throw noSpaceError(path)
}
