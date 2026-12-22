// Version compatibility app ↔ server (contract see wire.ts, CLIENT_PROTOCOL_HEADER). Pure functions: app and
// server check with the same rules.
import { PROTOCOL_MIN, PROTOCOL_VERSION, type ServerInfo } from './wire'

/** App version x.y.z (optionally with a pre-release tag -…, which is dropped when comparing) */
const SEMVER = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:[-+][0-9A-Za-z.-]{0,64})?$/

export function parseVersion(v: string): [number, number, number] | null {
  const m = SEMVER.exec(v.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** <0: a older than b, 0: equal, >0: a newer. Invalid input → null */
export function compareVersions(a: string, b: string): number | null {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return null
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]
  return 0
}

export type Compatibility =
  | { ok: true }
  | { ok: false; reason: 'app_outdated' | 'server_outdated'; message: string; /** Server's minimum app version, if that is the reason */ minApp?: string }

/** Default detail of appOutdatedMessage (English source text; the desktop app translates it) */
export const APP_UNSUPPORTED_DETAIL = 'this version is no longer supported by the server'
/** Detail when the server requires a newer app version; {version} is the minimum version */
export const APP_MIN_VERSION_DETAIL = 'the server requires at least version {version}'
/** Template of appOutdatedMessage; {product} and {detail} are filled in */
export const APP_OUTDATED_TEMPLATE = 'Please update {product} – {detail}'

/** "Please update <product> – …" (without a product name: "the app") */
export const appOutdatedMessage = (product?: string, detail = APP_UNSUPPORTED_DETAIL): string =>
  APP_OUTDATED_TEMPLATE.replace('{product}', product || 'the app').replace('{detail}', detail)
export const SERVER_OUTDATED_MESSAGE = 'The server is older than this app and does not speak its protocol – please update the server'

/**
 * Does this server fit the app? `client` defaults to the own build (PROTOCOL_MIN…PROTOCOL_VERSION).
 * The ranges [protocolMin, protocol] of both sides must overlap; plus the server's minimum app version.
 */
export function checkCompatibility(
  info: Pick<ServerInfo, 'protocol' | 'protocolMin' | 'minApp'>,
  client: { protocol?: number; protocolMin?: number; appVersion?: string | null; product?: string } = {},
): Compatibility {
  const cMax = client.protocol ?? PROTOCOL_VERSION
  const cMin = client.protocolMin ?? PROTOCOL_MIN
  const sMax = info.protocol
  const sMin = typeof info.protocolMin === 'number' && info.protocolMin <= sMax ? info.protocolMin : sMax
  // Server requires a newer protocol than the app supports → app too old
  if (sMin > cMax) return { ok: false, reason: 'app_outdated', message: appOutdatedMessage(client.product) }
  // Server only supports an older protocol than the app still speaks → server too old
  if (sMax < cMin) return { ok: false, reason: 'server_outdated', message: SERVER_OUTDATED_MESSAGE }
  if (info.minApp && client.appVersion) {
    const c = compareVersions(client.appVersion, info.minApp)
    if (c !== null && c < 0)
      return { ok: false, reason: 'app_outdated', message: appOutdatedMessage(client.product, APP_MIN_VERSION_DETAIL.replace('{version}', info.minApp)), minApp: info.minApp }
  }
  return { ok: true }
}
