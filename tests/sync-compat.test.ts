// Versionsverträglichkeit aus Sicht der App: SyncClient gegen einen Attrappen-Server, der ältere/neuere Stände spielt.
// Prüft die Meldungen „Bitte … aktualisieren“ (App zu alt) und „Server ist älter …“ sowie die mitgeschickten Köpfe.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { PRODUCT_NAME } from '../src/shared/brand'
import { PROTOCOL_VERSION } from '../packages/protocol/src/wire'
import { SyncClient, SyncHttpError, setSyncAppVersion } from '../src/main/sync/client'

/** Ablehnung eines Versprechens als SyncHttpError (Erfolg wäre ein Testfehler) */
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

describe('SyncClient: Versionen', () => {
  it('schickt Protokoll- und App-Version bei jeder Anfrage mit', async () => {
    await new SyncClient(base).req('GET', '/v1/me')
    expect(seen['x-client-protocol']).toBe(String(PROTOCOL_VERSION))
    expect(seen['x-client-version']).toBe('0.5.0')
  })

  it('gleicher Stand und älterer Server ohne protocolMin: verträglich', async () => {
    await expect(new SyncClient(base).info()).resolves.toMatchObject({ protocol: PROTOCOL_VERSION })
    info = { ...info, protocolMin: 1, minApp: null }
    await expect(new SyncClient(base).info()).resolves.toMatchObject({ protocol: PROTOCOL_VERSION })
  })

  it('App zu alt (Server verlangt neueres Protokoll): „Bitte … aktualisieren“', async () => {
    info = { ...info, protocol: PROTOCOL_VERSION + 2, protocolMin: PROTOCOL_VERSION + 1 }
    const e = await rejection(new SyncClient(base).info())
    expect(e).toBeInstanceOf(SyncHttpError)
    expect(e.message).toBe(`Bitte ${PRODUCT_NAME} aktualisieren – diese Version wird vom Server nicht mehr unterstützt`)
    expect(e.code).toBe('upgrade')
  })

  it('App zu alt (Mindest-App-Version): nennt die verlangte Version', async () => {
    info = { ...info, protocolMin: 1, minApp: '0.6.0' }
    const e = await rejection(new SyncClient(base).info())
    expect(e.message).toBe(`Bitte ${PRODUCT_NAME} aktualisieren – der Server verlangt mindestens Version 0.6.0`)
  })

  it('Server zu alt (spricht nur ein Protokoll unter dem Minimum der App): „Server ist älter …“', async () => {
    info = { ...info, protocol: 0 }
    const e = await rejection(new SyncClient(base).info())
    expect(e.message).toMatch(/^Der Server ist älter als diese App/)
    expect(e.code).toBeUndefined()
  })

  it('426 vom Server bei einer gewöhnlichen Anfrage wird zur klaren Meldung', async () => {
    meStatus = 426
    meBody = { error: 'Bitte die App aktualisieren – der Server verlangt mindestens Version 0.9.0', code: 'upgrade' }
    const e = await rejection(new SyncClient(base).req('GET', '/v1/me'))
    expect(e).toBeInstanceOf(SyncHttpError)
    expect(e.status).toBe(426)
    expect(e.message).toBe(`Bitte ${PRODUCT_NAME} aktualisieren – der Server verlangt mindestens Version 0.9.0`)
  })

  it('Antwort ohne Protokoll: kein Server dieses Produkts', async () => {
    info = { name: 'irgendwas' }
    await expect(new SyncClient(base).info()).rejects.toThrow(`Unter dieser Adresse läuft kein ${PRODUCT_NAME}-Server`)
  })
})
