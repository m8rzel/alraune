// HTTP-Zugriff auf den Sync-Server (Vertrag: packages/protocol/src/wire.ts). Fehler kommen als Klartext für Menschen.
import { PRODUCT_NAME } from '@shared/brand'
import {
  CLIENT_PROTOCOL_HEADER,
  CLIENT_VERSION_HEADER,
  PROTOCOL_VERSION,
  appOutdatedMessage,
  checkCompatibility,
  type ErrorWire,
  type ServerInfo,
} from '@protocol'
import { skewFromDateHeader, type Clock } from './clock'

/** App-Version für den Server (x.y.z); der Hauptprozess setzt sie beim Start (app.getVersion()) */
let appVersion: string | null = null
export function setSyncAppVersion(v: string | null): void {
  appVersion = v
}

/** Köpfe, mit denen jede Anfrage Protokoll- und App-Version nennt (wire.ts, CLIENT_PROTOCOL_HEADER) */
function versionHeaders(): Record<string, string> {
  const h: Record<string, string> = { [CLIENT_PROTOCOL_HEADER]: String(PROTOCOL_VERSION) }
  if (appVersion) h[CLIENT_VERSION_HEADER] = appVersion
  return h
}

/** 426 = der Server nimmt diese App-Version nicht mehr an: eigene, klare Meldung mit Produktnamen */
function httpError(status: number, e: ErrorWire): SyncHttpError {
  if (status === 426 || e.code === 'upgrade') {
    const detail = /mindestens Version ([0-9][0-9A-Za-z.+-]*)/.exec(e.error ?? '')?.[1]
    return new SyncHttpError(appOutdatedMessage(PRODUCT_NAME, detail ? `der Server verlangt mindestens Version ${detail}` : undefined), status, 'upgrade')
  }
  return new SyncHttpError(e.error || serverErrorText(status), status, e.code)
}

/** Meldung, wenn keine Verbindung zustande kommt – sagt, was zu prüfen ist */
export const SERVER_UNREACHABLE = 'Server nicht erreichbar – Internetverbindung und Adresse prüfen'

/** Fehler ohne eigene Meldung des Servers (z. B. von einem Proxy davor): Klartext statt Statuscode */
export function serverErrorText(status: number): string {
  if (status === 401) return 'Nicht mehr angemeldet – bitte unter Einstellungen → Speicherort & Schlüssel neu anmelden'
  if (status === 403) return 'Dafür fehlt die Berechtigung'
  if (status === 404) return `Unter dieser Adresse antwortet kein ${PRODUCT_NAME}-Server – Adresse prüfen`
  if (status === 413) return 'Zu groß für den Server'
  if (status === 429) return 'Zu viele Anfragen – bitte kurz warten und noch einmal versuchen'
  if (status >= 500) return 'Der Server hat gerade ein Problem – bitte später noch einmal versuchen'
  return 'Der Server hat die Anfrage abgelehnt – bitte später noch einmal versuchen'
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
    throw new Error('Das ist keine gültige Adresse')
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Nur http- oder https-Adressen')
  // Unverschlüsselt nur im eigenen Rechner (Entwicklung); Namen im Heimnetz (.local) lassen sich im fremden WLAN fälschen
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  if (u.protocol === 'http:' && !local) throw new Error('Bitte https verwenden (http nur für localhost)')
  return u.origin + u.pathname.replace(/\/+$/, '')
}

export class SyncClient {
  /** Abweichung der eigenen Uhr zum Server (ms, positiv: Gerät geht vor), aus dem Date-Kopf der letzten Antwort */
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
      throw new SyncHttpError(SERVER_UNREACHABLE, 0)
    }
    const skew = skewFromDateHeader(res.headers.get('date'), sentAt, this.clock())
    if (skew !== null) this.skewMs = skew
    const text = await res.text()
    let data: unknown = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      /* kein JSON */
    }
    if (!res.ok) throw httpError(res.status, (data ?? {}) as ErrorWire)
    return data as T
  }

  /** Rohbytes senden (Teile großer Dateien); signal bricht ab */
  async putBytes(path: string, data: Uint8Array, signal?: AbortSignal): Promise<void> {
    const res = await this.raw('PUT', path, data, signal)
    await res.arrayBuffer().catch(() => undefined)
  }

  /** Rohbytes holen (Teile großer Dateien) */
  async getBytes(path: string, signal?: AbortSignal): Promise<Uint8Array> {
    const res = await this.raw('GET', path, undefined, signal)
    return new Uint8Array(await res.arrayBuffer())
  }

  private async raw(method: string, path: string, body: Uint8Array | undefined, signal?: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = versionHeaders()
    if (body) headers['content-type'] = 'application/octet-stream'
    if (this.token) headers.authorization = `Bearer ${this.token}`
    if (this.deviceId) headers['x-device'] = this.deviceId
    // Teile sind bis zu einige MB groß: großzügigere Zeitgrenze als bei JSON
    const timeout = AbortSignal.timeout(Math.max(this.timeoutMs, 120_000))
    let res: Response
    try {
      res = await fetch(this.base + path, { method, headers, body: body as RequestInit['body'], signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    } catch {
      if (signal?.aborted) throw new SyncHttpError('Abgebrochen', 0)
      throw new SyncHttpError(SERVER_UNREACHABLE, 0)
    }
    if (!res.ok) {
      let e: ErrorWire = { error: '' }
      try {
        e = (await res.json()) as ErrorWire
      } catch {
        /* kein JSON */
      }
      throw httpError(res.status, e)
    }
    return res
  }

  async info(): Promise<ServerInfo> {
    const i = await this.req<ServerInfo>('GET', '/v1/info')
    if (!i || typeof i.protocol !== 'number') throw new Error(`Unter dieser Adresse läuft kein ${PRODUCT_NAME}-Server`)
    // Bereiche [protocolMin, protocol] beider Seiten müssen sich überschneiden; dazu die Mindest-App-Version des Servers
    const c = checkCompatibility(i, { appVersion, product: PRODUCT_NAME })
    if (!c.ok) throw new SyncHttpError(c.message, 426, c.reason === 'app_outdated' ? 'upgrade' : undefined)
    return i
  }
}
