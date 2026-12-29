// Small App Store Connect client for the store entry of the iPhone app. Everything here is tied to Alraune's app ID;
// check() refuses to work on any other app.
// Key: ASC_KEY_PATH, ASC_KEY_ID, ASC_ISSUER_ID (as for scripts/testflight.sh). Never prints them.
import { sign } from 'node:crypto'
import { readFileSync } from 'node:fs'

export const APP_ID = '6850096023'
const BUNDLE_ID = 'io.spacelane.alraune.ios'

const b64 = (x) => Buffer.from(JSON.stringify(x)).toString('base64url')
function token() {
  const { ASC_KEY_PATH, ASC_KEY_ID, ASC_ISSUER_ID } = process.env
  if (!ASC_KEY_PATH || !ASC_KEY_ID || !ASC_ISSUER_ID) throw new Error('Set ASC_KEY_PATH, ASC_KEY_ID and ASC_ISSUER_ID')
  const now = Math.floor(Date.now() / 1000)
  const head = `${b64({ alg: 'ES256', kid: ASC_KEY_ID, typ: 'JWT' })}.${b64({ iss: ASC_ISSUER_ID, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' })}`
  return `${head}.${sign('sha256', Buffer.from(head), { key: readFileSync(ASC_KEY_PATH), dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
}

/** One call; throws with Apple's own words. `missing: true` returns null for 404. */
export async function api(method, path, body, { missing = false } = {}) {
  const res = await fetch(`https://api.appstoreconnect.apple.com${path}`, {
    method,
    headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(60_000)
  })
  const text = await res.text()
  const json = text ? JSON.parse(text) : null
  if (missing && res.status === 404) return null
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${json?.errors?.map((e) => `${e.title}: ${e.detail} ${JSON.stringify(e.meta?.associatedErrors ?? '')}`).join(' | ')}`)
  return json
}

/** Before every change: is it really Alraune? */
export async function check() {
  const { data } = await api('GET', `/v1/apps/${APP_ID}`)
  if (data.attributes.bundleId !== BUNDLE_ID) throw new Error(`Wrong app: ${data.attributes.name}`)
  return data
}

/** The version that is still being prepared, with its app info; throws if there is none. */
export async function draft() {
  const versions = await api('GET', `/v1/apps/${APP_ID}/appStoreVersions?limit=5`)
  const infos = await api('GET', `/v1/apps/${APP_ID}/appInfos`)
  const open = ['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY']
  const version = versions.data.find((v) => open.includes(v.attributes.appStoreState))
  const info = infos.data.find((i) => open.includes(i.attributes.appStoreState))
  if (!version || !info) throw new Error('No version is being prepared')
  return { version, info }
}
