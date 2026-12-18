// „Mit Firmenkonto anmelden“ → „Abbrechen“ in der App beendet den Vorgang auch auf dem Server (POST /v1/auth/oidc/cancel):
// Der schon geöffnete Startlink führt danach ins Leere. Echter Server (server/dist/server.js, SQLite im Wegwerf-Ordner)
// mit einem Mini-Anbieter, der nur die Discovery beantwortet. Ohne gebauten Server wird übersprungen.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SyncEngine } from '../src/main/sync/engine'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot } from './handoff-fixture'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const PORT = 51000 + Math.floor(Math.random() * 1000)
const URL_ = `http://127.0.0.1:${PORT}`

let proc: ChildProcess | null = null
let idp: Server | null = null
let log = ''
const root = tempRoot()
const engines: SyncEngine[] = []

describe.skipIf(!existsSync(SERVER))('Firmenkonto-Anmeldung abbrechen (echter Server)', () => {
  beforeAll(async () => {
    setVaultCipher(testVaultCipher)
    idp = createServer((req, res) => {
      const base = `http://127.0.0.1:${(idp!.address() as AddressInfo).port}`
      if (req.url === '/.well-known/openid-configuration')
        return void res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({ issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, jwks_uri: `${base}/jwks` })
        )
      res.writeHead(404).end()
    })
    await new Promise<void>((r) => idp!.listen(0, '127.0.0.1', r))
    const issuer = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`
    proc = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        PORT: String(PORT),
        HOST: '127.0.0.1',
        SQLITE_PATH: join(root, 'server.db'),
        BLOB_DIR: join(root, 'blobs'),
        MAIL_MODE: 'log',
        RATE_LIMITS: 'false',
        PUBLIC_URL: URL_,
        OIDC_ISSUER: issuer,
        OIDC_CLIENT_ID: 'alraune-test',
        OIDC_CLIENT_SECRET: 'nur-fuer-tests'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    proc.stdout!.on('data', (b) => (log += b))
    proc.stderr!.on('data', (b) => (log += b))
    for (let i = 0; i < 100; i++) {
      if (await fetch(`${URL_}/v1/info`).then((r) => r.ok).catch(() => false)) return
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('Server startet nicht:\n' + log)
  })
  afterAll(async () => {
    for (const e of engines) e.stop()
    proc?.kill()
    await new Promise<void>((r) => (idp ? idp.close(() => r()) : r()))
  })

  async function engine(name: string): Promise<{ e: SyncEngine; opened: string[] }> {
    const d = makeDevice(root, name)
    const opened: string[] = []
    const e = new SyncEngine({
      repo: d.repo,
      dataDir: d.dataDir,
      deviceName: `Gerät ${name}`,
      emitStatus: () => undefined,
      emitApplied: () => undefined,
      openExternal: async (url) => void opened.push(url)
    })
    engines.push(e)
    await e.setStorage({ mode: 'server', url: URL_ })
    return { e, opened }
  }

  it('Gegenprobe: ohne Abbrechen führt der Startlink zum Anbieter', async () => {
    const { e, opened } = await engine('ohne')
    const { url } = await e.oidcStart()
    expect(opened).toEqual([url])
    const r = await fetch(url, { redirect: 'manual' })
    expect(r.status).toBe(302)
    expect(r.headers.get('location')).toMatch(/\/authorize\?/)
  })

  it('Abbrechen in der App: Startlink im Browser ist danach ungültig, Abholen ebenso', async () => {
    const { e, opened } = await engine('mit')
    const { url } = await e.oidcStart()
    expect(opened).toEqual([url])
    await e.oidcCancel()
    const r = await fetch(url, { redirect: 'manual' })
    expect(r.status).toBe(400)
    expect(await r.text()).toMatch(/abgelaufen oder unbekannt/)
    await expect(e.oidcPoll()).rejects.toThrow(/Keine Anmeldung/)
    // zweimal abbrechen schadet nicht
    await e.oidcCancel()
  })

  it('Server nicht erreichbar: Abbrechen klappt lokal trotzdem', async () => {
    const { e } = await engine('weg')
    await e.oidcStart()
    // letzter Test: Server beenden
    const gone = new Promise((r) => proc!.once('exit', r))
    proc!.kill()
    await gone
    await expect(e.oidcCancel()).resolves.toBeUndefined()
    await expect(e.oidcPoll()).rejects.toThrow(/Keine Anmeldung/)
  })
})
