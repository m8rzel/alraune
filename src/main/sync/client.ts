// HTTP access to the sync server (contract: packages/protocol/src/wire.ts). Errors come as plain text for humans.
import { PRODUCT_NAME } from '@shared/brand'
import {
  CLIENT_PROTOCOL_HEADER,
  CLIENT_VERSION_HEADER,
  PROTOCOL_VERSION,
  APP_MIN_VERSION_DETAIL,
  APP_OUTDATED_TEMPLATE,
  APP_UNSUPPORTED_DETAIL,
  SERVER_OUTDATED_MESSAGE,
  checkCompatibility,
  type Compatibility,
  type ErrorWire,
  type ServerInfo,
} from '@protocol'
import { skewFromDateHeader, type Clock } from './clock'
import { localeTag, t } from '@shared/i18n'

/** App version for the server (x.y.z); the main process sets it at startup (app.getVersion()) */
let appVersion: string | null = null
export function setSyncAppVersion(v: string | null): void {
  appVersion = v
}

/** Headers with which every request states protocol and app version (wire.ts, CLIENT_PROTOCOL_HEADER) */
function versionHeaders(): Record<string, string> {
  const h: Record<string, string> = { [CLIENT_PROTOCOL_HEADER]: String(PROTOCOL_VERSION) }
  if (appVersion) h[CLIENT_VERSION_HEADER] = appVersion
  return h
}

/** "Please update <product> – …" in the app language; minApp: minimum version the server requires */
function appOutdated(minApp?: string): string {
  const detail = minApp ? t(APP_MIN_VERSION_DETAIL, { version: minApp }) : t(APP_UNSUPPORTED_DETAIL)
  return t(APP_OUTDATED_TEMPLATE, { product: PRODUCT_NAME, detail })
}

/** Message about an incompatible server (checkCompatibility) in the app language */
export function compatibilityMessage(c: Exclude<Compatibility, { ok: true }>): string {
  return c.reason === 'server_outdated' ? t(SERVER_OUTDATED_MESSAGE) : appOutdated(c.minApp)
}

/** Minimum version from the server's 426 message (new servers: English, older ones: German) */
export function minVersionFrom(text: string | undefined): string | undefined {
  return /(?:mindestens Version|at least version) ([0-9][0-9A-Za-z.+-]*)/.exec(text ?? '')?.[1]
}

/**
 * Server messages with values (limits, billing): English template of newer servers. {count}, {max} and {mb} stand for
 * numbers, {plan} for the name of a tier, everything else for any text. More specific templates come first.
 */
const SERVER_TEMPLATES = [
  '{plan} allows no devices – upgrade under Billing',
  '{plan} allows 1 device – upgrade under Billing',
  '{plan} allows {count} devices – upgrade under Billing',
  '{plan} allows no sharing per space – upgrade under Billing',
  '{plan} allows sharing with 1 person per space – upgrade under Billing',
  '{plan} allows sharing with {count} people per space – upgrade under Billing',
  '{plan} allows no links – upgrade under Billing',
  '{plan} allows 1 link – upgrade under Billing',
  '{plan} allows {count} links – upgrade under Billing',
  '{plan} does not include organizations – upgrade under Billing',
  '{plan} allows 1 seat per organization – upgrade under Billing',
  '{plan} allows {count} seats per organization – upgrade under Billing',
  '{plan} allows files up to {size} – upgrade under Billing',
  '{plan} allows {size} of storage – upgrade under Billing',
  'Your plan includes 1 seat and all are taken – add more seats under Billing',
  'Your plan includes {count} seats and all are taken – add more seats under Billing',
  'Read-only: {used} used, {plan} allows {limit} – reading and export still work. Free up space or upgrade under Billing',
  'File is too large (at most {mb} MB)',
  'Seats must be between 1 and {max}',
  '{plan} allows at most {count} seats',
  '{plan} is not billed per seat',
  '{plan} is already active',
  '{plan} is only available on request',
  'Your organization has {count} people – remove members first, then reduce seats',
  'A subscription is already active ({plan}) – change the plan via "Manage payment" or cancel first'
]
const NUMERIC = new Set(['count', 'max', 'mb'])
let templateMatchers: { source: string; re: RegExp; names: string[] }[] | null = null

function matchTemplate(text: string): { source: string; vars: Record<string, string> } | null {
  templateMatchers ??= SERVER_TEMPLATES.map((source) => {
    const names: string[] = []
    const body = source
      .split(/(\{\w+\})/)
      .map((part) => {
        const name = /^\{(\w+)\}$/.exec(part)?.[1]
        if (!name) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        names.push(name)
        return NUMERIC.has(name) ? '(\\d+)' : '(.+?)'
      })
      .join('')
    return { source, re: new RegExp(`^${body}$`), names }
  })
  for (const m of templateMatchers) {
    const hit = m.re.exec(text)
    if (hit) return { source: m.source, vars: Object.fromEntries(m.names.map((n, i) => [n, hit[i + 1]])) }
  }
  return null
}

/**
 * Server message for humans: newer servers write English, the app translates known messages
 * (catalog de/server.ts, including those with values via SERVER_TEMPLATES); older servers write German, which stays.
 */
export function serverMessage(text: string): string {
  const m = matchTemplate(text)
  if (!m) return t(text)
  // Tier names come from the server's configuration and stay; only the built-in name was translated
  if (m.vars.plan === 'Self-hosted') m.vars.plan = t('Self-hosted')
  return t(m.source, m.vars)
}

/** Account scheduled for deletion: message in the app language if the server sends the date (newer servers) */
function deletionPendingMessage(e: ErrorWire): string | null {
  const at = e.deleteAt ? new Date(e.deleteAt) : null
  if (!at || Number.isNaN(at.getTime())) return null
  const date = at.toLocaleDateString(localeTag(), { day: 'numeric', month: 'long', year: 'numeric' })
  const time = at.toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' })
  return t('Account scheduled for deletion until {when}. To undo: sign in on the account pages{url} and choose “Cancel deletion”.', {
    when: t('{date} at {time}', { date, time }, 'deadline'),
    url: e.undoUrl ? ` (${e.undoUrl})` : ''
  })
}

/** 426 = the server no longer accepts this app version: own, clear message with product name */
function httpError(status: number, e: ErrorWire): SyncHttpError {
  if (status === 426 || e.code === 'upgrade') return new SyncHttpError(appOutdated(minVersionFrom(e.error)), status, 'upgrade')
  if (e.code === 'deletion_pending') {
    const m = deletionPendingMessage(e)
    if (m) return new SyncHttpError(m, status, e.code)
  }
  return new SyncHttpError(e.error ? serverMessage(e.error) : serverErrorText(status), status, e.code)
}

/** Message when no connection can be established – says what to check */
export function serverUnreachable(): string {
  return t('Server not reachable – check your internet connection and the address')
}

/** Error without the server's own message (e.g. from a proxy in front): plain text instead of status code */
export function serverErrorText(status: number): string {
  if (status === 401) return t('No longer signed in – please sign in again under Settings → Storage & key')
  if (status === 403) return t('You don\'t have permission to do that')
  if (status === 404) return t('No {product} server responds at this address – check the address', { product: PRODUCT_NAME })
  if (status === 413) return t('Too large for the server')
  if (status === 429) return t('Too many requests – please wait a moment and try again')
  if (status >= 500) return t('The server is having a problem right now – please try again later')
  return t('The server rejected the request – please try again later')
}

export class SyncHttpError extends Error {
  constructor(message: string, readonly status: number, readonly code?: ErrorWire['code']) {
    super(message)
  }
}

export function normalizeServerUrl(raw: string): string {
  let u: URL
  try {
    u = new URL(raw.trim().includes('://') ? raw.trim() : `https://${raw.trim()}`)
  } catch {
    throw new Error(t('This is not a valid address'))
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(t('Only http or https addresses'))
  // Unencrypted only on the own machine (development); names in the home network (.local) can be spoofed on foreign Wi-Fi
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  if (u.protocol === 'http:' && !local) throw new Error(t('Please use https (http only for localhost)'))
  return u.origin + u.pathname.replace(/\/+$/, '')
}

export class SyncClient {
  /** Deviation of the own clock from the server (ms, positive: device runs fast), from the Date header of the last response */
  skewMs: number | null = null
  private clock: Clock = Date.now

  constructor(readonly base: string, private token: string | null = null, private deviceId: string | null = null, private timeoutMs = 15_000) {}

  setClock(c: Clock): void {
    this.clock = c
  }

  setToken(t: string | null): void {
    this.token = t
  }

  setDevice(id: string | null): void {
    this.deviceId = id
  }

  async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = versionHeaders()
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (this.token) headers.authorization = `Bearer ${this.token}`
    if (this.deviceId) headers['x-device'] = this.deviceId
    let res: Response
    const sentAt = this.clock()
    try {
      res = await fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(this.timeoutMs) })
    } catch {
      throw new SyncHttpError(serverUnreachable(), 0)
    }
    const skew = skewFromDateHeader(res.headers.get('date'), sentAt, this.clock())
    if (skew !== null) this.skewMs = skew
    const text = await res.text()
    let data: unknown = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      /* not JSON */
    }
    if (!res.ok) throw httpError(res.status, (data ?? {}) as ErrorWire)
    return data as T
  }

  /** Send raw bytes (parts of large files); signal aborts */
  async putBytes(path: string, data: Uint8Array, signal?: AbortSignal): Promise<void> {
    const res = await this.raw('PUT', path, data, signal)
    await res.arrayBuffer().catch(() => undefined)
  }

  /** Fetch raw bytes (parts of large files) */
  async getBytes(path: string, signal?: AbortSignal): Promise<Uint8Array> {
    const res = await this.raw('GET', path, undefined, signal)
    return new Uint8Array(await res.arrayBuffer())
  }

  private async raw(method: string, path: string, body: Uint8Array | undefined, signal?: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = versionHeaders()
    if (body) headers['content-type'] = 'application/octet-stream'
    if (this.token) headers.authorization = `Bearer ${this.token}`
    if (this.deviceId) headers['x-device'] = this.deviceId
    // Parts are up to a few MB in size: more generous time limit than for JSON
    const timeout = AbortSignal.timeout(Math.max(this.timeoutMs, 120_000))
    let res: Response
    try {
      res = await fetch(this.base + path, { method, headers, body: body as RequestInit['body'], signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    } catch {
      if (signal?.aborted) throw new SyncHttpError(t('Cancelled'), 0)
      throw new SyncHttpError(serverUnreachable(), 0)
    }
    if (!res.ok) {
      let e: ErrorWire = { error: '' }
      try {
        e = (await res.json()) as ErrorWire
      } catch {
        /* not JSON */
      }
      throw httpError(res.status, e)
    }
    return res
  }

  async info(): Promise<ServerInfo> {
    const i = await this.req<ServerInfo>('GET', '/v1/info')
    if (!i || typeof i.protocol !== 'number') throw new Error(t('No {product} server is running at this address', { product: PRODUCT_NAME }))
    // Ranges [protocolMin, protocol] of both sides must overlap; plus the server's minimum app version
    const c = checkCompatibility(i, { appVersion, product: PRODUCT_NAME })
    if (!c.ok) throw new SyncHttpError(compatibilityMessage(c), 426, c.reason === 'app_outdated' ? 'upgrade' : undefined)
    return i
  }
}
