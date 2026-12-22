// Address of the hosted PRODUCT_NAME Cloud in one place.
// The cloud runs at cloud.alraune.work (crew, payments still via the Stripe sandbox). If CLOUD_URL_DEFAULT is
// null, "Alraune Cloud" stays disabled in the settings ("Coming soon"). For testing (local cloud from server/deploy/compose.cloud.yml) and for
// staging, LEITSTAND_CLOUD_URL sets the address, e.g. LEITSTAND_CLOUD_URL=https://localhost:8443.

/** Address in production; null = not yet available (disables the option in the settings) */
export const CLOUD_URL_DEFAULT: string | null = 'https://cloud.alraune.work'

/** Path of the account pages (subscription, invoices, organization, passkeys, export, deletion) on the server */
export const CLOUD_ACCOUNT_PATH = '/konto'

/** Effective address of the cloud: LEITSTAND_CLOUD_URL before CLOUD_URL_DEFAULT. Only https (plain http only for localhost). */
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
