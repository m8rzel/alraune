// Sync secrets (personal keys, device keys, sign-in tokens): stored only encrypted in the settings.
// In the main process via safeStorage (key in the macOS keychain), in tests and test instances (LEITSTAND_TEST)
// via a plaintext encoding, so that no keychain dialog ever appears there.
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

/** Without an explicitly set vault nothing is stored (never plaintext by accident) */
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

/** spaces: space keys created by us or accepted via a valid share; links: link keys (this device only);
 *  store: "Storage only" – device keys and S3 credentials */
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
