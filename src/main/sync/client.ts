// HTTP-Zugriff auf den Sync-Server (Vertrag: packages/protocol/src/wire.ts). Fehler kommen als Klartext für Menschen.
import { PRODUCT_NAME } from '@shared/brand'
import { PROTOCOL_VERSION, type ErrorWire, type ServerInfo } from '@protocol'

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
  constructor(readonly base: string, private token: string | null = null, private deviceId: string | null = null, private timeoutMs = 15_000) {}

  setToken(t: string | null): void {
    this.token = t
  }

  setDevice(id: string | null): void {
    this.deviceId = id
  }

  async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {}
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (this.token) headers.authorization = `Bearer ${this.token}`
    if (this.deviceId) headers['x-device'] = this.deviceId
    let res: Response
    try {
      res = await fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(this.timeoutMs) })
    } catch {
      throw new SyncHttpError('Server nicht erreichbar', 0)
    }
    const text = await res.text()
    let data: unknown = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      /* kein JSON */
    }
    if (!res.ok) {
      const e = (data ?? {}) as ErrorWire
      throw new SyncHttpError(e.error || `Server antwortet mit Fehler ${res.status}`, res.status, e.code)
    }
    return data as T
  }

  async info(): Promise<ServerInfo> {
    const i = await this.req<ServerInfo>('GET', '/v1/info')
    if (!i || typeof i.protocol !== 'number') throw new Error(`Unter dieser Adresse läuft kein ${PRODUCT_NAME}-Server`)
    if (i.protocol !== PROTOCOL_VERSION) throw new Error('Server und App sprechen verschiedene Versionen – bitte beide aktualisieren')
    return i
  }
}
