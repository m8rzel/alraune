// Geheimnisse des Sync (Personen-Schlüssel, Geräte-Schlüssel, Anmelde-Token): nur verschlossen in den Einstellungen.
// Im Hauptprozess über safeStorage (Schlüssel im macOS-Schlüsselbund), in Tests und Testinstanzen (LEITSTAND_TEST)
// über eine Klartext-Kodierung, damit dort nie ein Schlüsselbund-Dialog erscheint.
import type { Repo } from '../db/repo'
import { t } from '@shared/i18n'

export interface VaultCipher {
  encrypt(plain: string): string
  decrypt(stored: string): string
}

export const testVaultCipher: VaultCipher = {
  encrypt: (p) => 'plain:' + Buffer.from(p, 'utf8').toString('base64'),
  decrypt: (s) => {
    if (!s.startsWith('plain:')) throw new Error(t('Secured with a different key'))
    return Buffer.from(s.slice(6), 'base64').toString('utf8')
  }
}

/** Ohne ausdrücklich gesetzten Tresor wird nichts gespeichert (nie versehentlich Klartext) */
const noVault: VaultCipher = {
  encrypt() {
    throw new Error(t('Key storage not ready'))
  },
  decrypt() {
    throw new Error(t('Key storage not ready'))
  }
}
let cipher: VaultCipher = noVault

export function setVaultCipher(c: VaultCipher | null): void {
  cipher = c ?? noVault
}

/** spaces: selbst erzeugte oder per gültiger Freigabe angenommene Bereichs-Schlüssel; links: Link-Schlüssel (nur dieses Gerät);
 *  store: „Nur Speicher“ – Geräte-Schlüssel und S3-Zugangsdaten */
export type VaultKey = 'identity' | 'token' | 'device' | 'spaces' | 'links' | 'store'
const keyOf = (k: VaultKey) => `sync.vault.${k}`

export function vaultGet(repo: Repo, k: VaultKey): string | null {
  const stored = repo.getSetting<string | null>(keyOf(k), null)
  if (!stored) return null
  try {
    return cipher.decrypt(stored)
  } catch {
    return null
  }
}

export function vaultSet(repo: Repo, k: VaultKey, plain: string | null): void {
  if (plain === null) repo.deleteSetting(keyOf(k))
  else repo.setSetting(keyOf(k), cipher.encrypt(plain))
}
