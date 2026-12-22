// Version compatibility from the app's view: SyncClient against a stub server that plays older/newer versions.
// Checks the messages "Bitte … aktualisieren" (app too old) and "Server ist älter …" as well as the headers sent along.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { PRODUCT_NAME } from '../src/shared/brand'
import { PROTOCOL_VERSION } from '../packages/protocol/src/wire'
import { SyncClient, SyncHttpError, setSyncAppVersion } from '../src/main/sync/client'

/** Rejection of a promise as SyncHttpError (success would be a test error) */
async function rejection(p: Promise<unknown>): Promise<SyncHttpError> {
  try {
    await p
  } catch (x) {
    return x as SyncHttpError
  }
  throw new Error('Fehler erwartet')
}

let server: Server
let base = ''
let info: Record<string, unknown> = {}
let seen: IncomingHttpHeaders = {}
let meStatus = 200
let meBody: unknown = { id: 'a', email: 'x@example.invalid', identity: null }

beforeAll(async () => {
  server = createServer((req, res) => {
    seen = req.headers
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.url === '/v1/info') return send(200, info)
    if (req.url === '/v1/me') return send(meStatus, meBody)
    send(404, { error: 'Unbekannter Pfad', code: 'not_found' })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  setSyncAppVersion(null)
  await new Promise<void>((r) => server.close(() => r()))
})
beforeEach(() => {
  info = { name: 'Test', protocol: PROTOCOL_VERSION, hosted: false, auth: ['email'] }
  meStatus = 200
  setSyncAppVersion('0.5.0')
})

describe('SyncClient: versions', () => {
  it('sends protocol and app version with every request', async () => {
    await new SyncClient(base).req('GET', '/v1/me')
    expect(seen['x-client-protocol']).toBe(String(PROTOCOL_VERSION))
    expect(seen['x-client-version']).toBe('0.5.0')
  })

  it('same version and older server without protocolMin: compatible', async () => {
    await expect(new SyncClient(base).info()).resolves.toMatchObject({ protocol: PROTOCOL_VERSION })
    info = { ...info, protocolMin: 1, minApp: null }
    await expect(new SyncClient(base).info()).resolves.toMatchObject({ protocol: PROTOCOL_VERSION })
  })

  it('app too old (server requires newer protocol): "Bitte … aktualisieren"', async () => {
    info = { ...info, protocol: PROTOCOL_VERSION + 2, protocolMin: PROTOCOL_VERSION + 1 }
    const e = await rejection(new SyncClient(base).info())
    expect(e).toBeInstanceOf(SyncHttpError)
    expect(e.message).toBe(`Bitte ${PRODUCT_NAME} aktualisieren – diese Version wird vom Server nicht mehr unterstützt`)
    expect(e.code).toBe('upgrade')
  })

  it('app too old (minimum app version): names the required version', async () => {
    info = { ...info, protocolMin: 1, minApp: '0.6.0' }
    const e = await rejection(new SyncClient(base).info())
    expect(e.message).toBe(`Bitte ${PRODUCT_NAME} aktualisieren – der Server verlangt mindestens Version 0.6.0`)
  })

  it('server too old (only speaks a protocol below the app\'s minimum): "Server ist älter …"', async () => {
    info = { ...info, protocol: 0 }
    const e = await rejection(new SyncClient(base).info())
    expect(e.message).toMatch(/^Der Server ist älter als diese App/)
    expect(e.code).toBeUndefined()
  })

  it('426 from the server on an ordinary request becomes a clear message', async () => {
    meStatus = 426
    meBody = { error: 'Bitte die App aktualisieren – der Server verlangt mindestens Version 0.9.0', code: 'upgrade' }
    const e = await rejection(new SyncClient(base).req('GET', '/v1/me'))
    expect(e).toBeInstanceOf(SyncHttpError)
    expect(e.status).toBe(426)
    expect(e.message).toBe(`Bitte ${PRODUCT_NAME} aktualisieren – der Server verlangt mindestens Version 0.9.0`)
  })

  it('426 from a newer server (English message) is recognized as well', async () => {
    meStatus = 426
    meBody = { error: 'Please update the app – the server requires at least version 0.9.1', code: 'upgrade' }
    const e = await rejection(new SyncClient(base).req('GET', '/v1/me'))
    expect(e.message).toBe(`Bitte ${PRODUCT_NAME} aktualisieren – der Server verlangt mindestens Version 0.9.1`)
  })

  it('English messages from newer servers appear in German, German ones from older servers stay', async () => {
    meStatus = 403
    meBody = { error: 'Read-only access in this space', code: 'forbidden' }
    expect((await rejection(new SyncClient(base).req('GET', '/v1/me'))).message).toBe('Nur Lesezugriff in diesem Bereich')
    meStatus = 402
    meBody = { error: 'Free allows 3 devices – upgrade under Billing', code: 'limit' }
    expect((await rejection(new SyncClient(base).req('GET', '/v1/me'))).message).toBe('Free erlaubt 3 Geräte – Upgrade unter Abo')
    meBody = { error: 'Self-hosted allows files up to 1.5 GB – upgrade under Billing', code: 'limit' }
    expect((await rejection(new SyncClient(base).req('GET', '/v1/me'))).message).toBe('Selbst gehostet erlaubt Dateien bis 1.5 GB – Upgrade unter Abo')
    meStatus = 404
    meBody = { error: 'Link nicht gefunden', code: 'not_found' }
    expect((await rejection(new SyncClient(base).req('GET', '/v1/me'))).message).toBe('Link nicht gefunden')
    meBody = { error: 'Something new from a future server', code: 'not_found' }
    expect((await rejection(new SyncClient(base).req('GET', '/v1/me'))).message).toBe('Something new from a future server')
  })

  it('answer without protocol: not a server of this product', async () => {
    info = { name: 'irgendwas' }
    await expect(new SyncClient(base).info()).rejects.toThrow(`Unter dieser Adresse läuft kein ${PRODUCT_NAME}-Server`)
  })
})
