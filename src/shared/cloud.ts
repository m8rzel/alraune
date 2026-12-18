// Adresse der gehosteten PRODUCT_NAME Cloud an einer Stelle.
// Die Cloud ist noch nicht in Betrieb und ihre Domain noch nicht registriert. Solange
// CLOUD_URL_DEFAULT null ist, bleibt „Alraune Cloud“ in den Einstellungen gesperrt („Startet bald“) – es wird keine
// Adresse angesprochen, die es noch nicht gibt. Zum Testen (lokale Cloud aus server/deploy/compose.cloud.yml) und für
// Staging setzt LEITSTAND_CLOUD_URL die Adresse, z. B. LEITSTAND_CLOUD_URL=https://localhost:8443.

/** Adresse im Betrieb; null = noch nicht verfügbar. Erst setzen, wenn Domain und Dienst live sind. */
export const CLOUD_URL_DEFAULT: string | null = null

/** Pfad der Konto-Seiten (Abo, Rechnungen, Organisation, Passkeys, Export, Löschen) beim Server */
export const CLOUD_ACCOUNT_PATH = '/konto'

/** Wirksame Adresse der Cloud: LEITSTAND_CLOUD_URL vor CLOUD_URL_DEFAULT. Nur https (http allein für localhost). */
export function resolveCloudUrl(env: Record<string, string | undefined>, fallback: string | null = CLOUD_URL_DEFAULT): string | null {
  const raw = env.LEITSTAND_CLOUD_URL?.trim() || fallback
  if (!raw) return null
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]'
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null
  if (u.username || u.password || u.search || u.hash) return null
  return u.origin + u.pathname.replace(/\/+$/, '')
}
